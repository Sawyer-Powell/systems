/* Pi Voice UI: browser audio transport + live call state. */

const app = document.getElementById("app");
const statusLabel = document.getElementById("statusLabel");
const statusDetail = document.getElementById("statusDetail");
const connectionPill = document.getElementById("connectionPill");
const recognitionLabel = document.getElementById("recognitionLabel");
const transcriptEl = document.getElementById("transcript");
const emptyState = document.getElementById("emptyState");
const errorBanner = document.getElementById("errorBanner");
const errorText = document.getElementById("errorText");
const sessionRow = document.getElementById("sessionRow");
const sessionIdEl = document.getElementById("sessionId");
const sessionLink = document.getElementById("sessionLink");
const muteBtn = document.getElementById("muteBtn");
const muteLabel = document.getElementById("muteLabel");
const endBtn = document.getElementById("endBtn");
const endLabel = document.getElementById("endLabel");
const meterBars = [...document.querySelectorAll("#meter span")];
const BAR_BOOST = [0.45, 0.7, 1.0, 1.0, 0.85, 0.65, 0.42];

const PHASE_LABELS = {
	connecting: "Connecting…",
	listening: "Listening",
	hearing: "Hearing you…",
	working: "Working on it",
	speaking: "Speaking",
	ended: "Call ended",
	error: "Something went wrong",
};

const PHASE_DETAILS = {
	connecting: "Starting a new voice session",
	listening: "Say something — I'm here",
	hearing: "Recognizing your speech",
	working: "Pi is working on your request",
	speaking: "Pi Voice is responding",
	ended: "Start a new call when you're ready",
	error: "The voice call stopped",
};

let ws = null;
let audioCtx = null;
let mediaStream = null;
let sourceNode = null;
let processorNode = null;
let playbackGain = null;
let muted = false;
let ended = false;
let phase = "connecting";
let level = 0;
let targetLevel = 0;
let localVoiceDetected = false;
let nextPlayTime = 0;
const activeSources = new Set();

/* ── Rendering helpers ─────────────────────────────── */

function setPhase(nextPhase, detail) {
	phase = nextPhase;
	app.dataset.phase = nextPhase;
	statusLabel.textContent = PHASE_LABELS[nextPhase] || nextPhase;
	statusDetail.textContent = detail || PHASE_DETAILS[nextPhase] || "";
	if (nextPhase === "connecting") connectionPill.textContent = "connecting";
	else if (["listening", "hearing", "working", "speaking"].includes(nextPhase)) connectionPill.textContent = "live";
	else connectionPill.textContent = nextPhase;
	if (nextPhase === "error") {
		errorBanner.hidden = false;
		if (detail && !errorText.textContent) errorText.textContent = detail;
	}
	if ((nextPhase === "error" || nextPhase === "ended") && !transcriptEl.querySelector(".msg")) {
		emptyState.hidden = true;
	}
	updateRecognitionLabel();
}

function updateRecognitionLabel() {
	if (muted) {
		recognitionLabel.textContent = "Microphone muted";
		return;
	}
	if (phase === "hearing") {
		recognitionLabel.textContent = "Speech recognized";
		return;
	}
	if (phase === "ended" || phase === "error") {
		recognitionLabel.textContent = "Microphone off";
		return;
	}
	if (phase === "connecting") {
		recognitionLabel.textContent = "Waiting for microphone";
		return;
	}
	if (localVoiceDetected) {
		recognitionLabel.textContent = "Voice detected";
		return;
	}
	recognitionLabel.textContent = "Listening for speech";
}

function setLevel(next) {
	targetLevel = Math.max(0, Math.min(1, next));
}

function showError(message, fatal = false) {
	errorBanner.hidden = false;
	errorText.textContent = message;
	if (fatal) setPhase("error", message);
}

function hideError() {
	errorBanner.hidden = true;
	errorText.textContent = "";
}

function showSession(id, title) {
	if (!id) return;
	sessionRow.hidden = false;
	sessionIdEl.textContent = id;
	sessionLink.href = `/?session=${encodeURIComponent(id)}`;
	if (title) sessionIdEl.title = title;
}

function createMessage(role) {
	emptyState.hidden = true;
	const msg = document.createElement("div");
	msg.className = `msg ${role} streaming`;
	const roleEl = document.createElement("span");
	roleEl.className = "msg-role";
	roleEl.textContent = role === "user" ? "You" : "Pi";
	const textEl = document.createElement("div");
	textEl.className = "msg-text";
	msg.append(roleEl, textEl);
	transcriptEl.append(msg);
	transcriptEl.scrollTop = transcriptEl.scrollHeight;
	return msg;
}

function latestMessage(role) {
	const msgs = transcriptEl.querySelectorAll(`.msg.${role}`);
	return msgs.length ? msgs[msgs.length - 1] : null;
}

function appendTranscript(role, text, { final = false, forceNew = false } = {}) {
	if (!text) return;
	let msg = forceNew ? null : latestMessage(role);
	if (!msg || !msg.classList.contains("streaming")) msg = createMessage(role);
	msg.querySelector(".msg-text").textContent += text;
	if (final) msg.classList.remove("streaming");
	transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function startTranscriptTurn(role) {
	const msg = latestMessage(role);
	if (msg) msg.classList.remove("streaming");
}

function endTranscriptTurn(role) {
	const msg = latestMessage(role);
	if (msg) msg.classList.remove("streaming");
}

/* ── Audio transport ───────────────────────────────── */

function downsampleToPcm16(input, inRate, outRate) {
	const ratio = inRate / outRate;
	const outLength = Math.max(1, Math.floor(input.length / ratio));
	const out = new Int16Array(outLength);
	for (let i = 0; i < outLength; i++) {
		const start = Math.floor(i * ratio);
		const end = Math.min(input.length, Math.floor((i + 1) * ratio));
		let sum = 0;
		for (let j = start; j < end; j++) sum += input[j];
		const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
		out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
	}
	return out;
}

function pcm16ToFloat(int16, inRate, outRate) {
	const inFloat = new Float32Array(int16.length);
	for (let i = 0; i < int16.length; i++) {
		const s = int16[i] / 32768;
		inFloat[i] = Math.max(-1, Math.min(1, s));
	}
	if (inRate === outRate) return inFloat;
	const ratio = inRate / outRate;
	const outLength = Math.max(1, Math.floor(inFloat.length / ratio));
	const out = new Float32Array(outLength);
	for (let i = 0; i < outLength; i++) {
		const start = Math.floor(i * ratio);
		const end = Math.min(inFloat.length, Math.floor((i + 1) * ratio));
		let sum = 0;
		for (let j = start; j < end; j++) sum += inFloat[j];
		out[i] = sum / Math.max(1, end - start);
	}
	return out;
}

async function startAudio() {
	if (audioCtx || ended) return;
	const AudioCtor = window.AudioContext || window.webkitAudioContext;
	if (!AudioCtor) throw new Error("This browser cannot capture audio.");
	try {
		audioCtx = new AudioCtor({ sampleRate: 24000, latencyHint: "interactive" });
	} catch {
		audioCtx = new AudioCtor({ latencyHint: "interactive" });
	}
	if (audioCtx.state === "suspended") {
		try {
			await audioCtx.resume();
		} catch {
			// resumed on first user gesture below
		}
	}
	if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone access needs HTTPS or localhost.");
	mediaStream = await navigator.mediaDevices.getUserMedia({
		audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
	});
	sourceNode = audioCtx.createMediaStreamSource(mediaStream);
	processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
	const sink = audioCtx.createGain();
	sink.gain.value = 0;
	processorNode.onaudioprocess = (event) => {
		if (ended || !ws || ws.readyState !== 1) return;
		const input = event.inputBuffer.getChannelData(0);
		let sumSq = 0;
		for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
		const rms = Math.sqrt(sumSq / input.length);
		setLevel(Math.min(1, rms * 4.2));
		localVoiceDetected = rms > 0.045;
		if (muted) return;
		const pcm = downsampleToPcm16(input, audioCtx.sampleRate, 24000);
		try {
			ws.send(pcm.buffer);
		} catch {
			// socket closed
		}
	};
	sourceNode.connect(processorNode);
	processorNode.connect(sink);
	sink.connect(audioCtx.destination);
	playbackGain = audioCtx.createGain();
	playbackGain.gain.value = 1;
	playbackGain.connect(audioCtx.destination);
}

function stopAudio() {
	if (processorNode) {
		processorNode.onaudioprocess = null;
		try {
			processorNode.disconnect();
		} catch {
			// ignore
		}
	}
	for (const node of [sourceNode, processorNode, playbackGain]) {
		try {
			node?.disconnect();
		} catch {
			// ignore
		}
	}
	sourceNode = null;
	processorNode = null;
	playbackGain = null;
	if (mediaStream) {
		for (const track of mediaStream.getTracks()) track.stop();
		mediaStream = null;
	}
	if (audioCtx) {
		audioCtx.close().catch(() => {});
		audioCtx = null;
	}
	setLevel(0);
	localVoiceDetected = false;
}

function playPcm(buffer) {
	if (ended || !audioCtx || !playbackGain) return;
	const int16 = new Int16Array(buffer);
	if (!int16.length) return;
	const floatData = pcm16ToFloat(int16, 24000, audioCtx.sampleRate);
	const audioBuffer = audioCtx.createBuffer(1, floatData.length, audioCtx.sampleRate);
	audioBuffer.getChannelData(0).set(floatData);
	const src = audioCtx.createBufferSource();
	src.buffer = audioBuffer;
	src.connect(playbackGain);
	const now = audioCtx.currentTime;
	if (nextPlayTime < now + 0.02) nextPlayTime = now + 0.04;
	const startAt = nextPlayTime;
	nextPlayTime += audioBuffer.duration;
	activeSources.add(src);
	src.onended = () => {
		activeSources.delete(src);
		try {
			src.disconnect();
		} catch {
			// ignore
		}
	};
	try {
		src.start(startAt);
	} catch {
		activeSources.delete(src);
	}
	if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}

function flushPlayback() {
	for (const src of [...activeSources]) {
		try {
			src.stop();
		} catch {
			// already stopped
		}
		try {
			src.disconnect();
		} catch {
			// ignore
		}
	}
	activeSources.clear();
	nextPlayTime = 0;
}

/* ── Call lifecycle ────────────────────────────────── */

function sendControl(message) {
	if (ws && ws.readyState === 1) {
		try {
			ws.send(JSON.stringify(message));
		} catch {
			// ignore
		}
	}
}

function setMuted(next) {
	if (ended) return;
	muted = next;
	app.dataset.muted = muted ? "true" : "false";
	muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
	muteLabel.textContent = muted ? "Unmute" : "Mute";
	sendControl({ type: "mute", muted });
	updateRecognitionLabel();
}

function endCall(reason = "Call ended.") {
	if (ended) return;
	ended = true;
	sendControl({ type: "end" });
	flushPlayback();
	stopAudio();
	setPhase("ended", reason);
	endLabel.textContent = "New call";
	muteBtn.disabled = true;
	try {
		ws?.close(1000, "ended");
	} catch {
		// ignore
	}
}

function connect() {
	const protocol = location.protocol === "https:" ? "wss:" : "ws:";
	ws = new WebSocket(`${protocol}//${location.host}/api/voice/ws`);
	ws.binaryType = "arraybuffer";

	ws.onopen = () => {
		hideError();
		setPhase("connecting", "Preparing your voice session");
	};

	ws.onmessage = (event) => {
		if (event.data instanceof ArrayBuffer) {
			playPcm(event.data);
			return;
		}
		let message;
		try {
			message = JSON.parse(String(event.data));
		} catch {
			return;
		}
		switch (message.type) {
			case "ready":
				showSession(message.sessionId, message.sessionTitle);
				setPhase("connecting", "Authorizing the voice call");
				startAudio().catch((err) => {
					showError(err instanceof Error ? err.message : String(err), true);
					stopAudio();
				});
				break;
			case "state":
				if (message.sessionId) showSession(message.sessionId, message.sessionTitle);
				if (message.phase === "error") {
					ended = true;
					stopAudio();
					errorBanner.hidden = false;
					errorText.textContent = message.detail || "Voice call failed";
					setPhase("error", "The voice call could not continue.");
					endLabel.textContent = "New call";
					muteBtn.disabled = true;
				} else if (message.phase === "ended") {
					if (!ended) {
						ended = true;
						stopAudio();
					}
					setPhase("ended", message.detail);
					endLabel.textContent = "New call";
					muteBtn.disabled = true;
				} else {
					setPhase(message.phase, message.detail);
				}
				break;
			case "transcript":
				appendTranscript(message.role, message.text, { final: message.final === true });
				break;
			case "transcript_turn":
				startTranscriptTurn(message.role);
				break;
			case "transcript_end":
				endTranscriptTurn(message.role);
				break;
			case "flush":
				flushPlayback();
				break;
			case "notice":
				showError(message.text || "Pi reported a problem", false);
				break;
			case "muted":
				break;
			default:
				break;
		}
	};

	ws.onerror = () => {
		if (!ended) showError("Could not reach the Pi Web voice gateway.", false);
	};

	ws.onclose = () => {
		if (!ended) {
			ended = true;
			stopAudio();
			setPhase("ended", "The voice connection closed.");
			endLabel.textContent = "New call";
			muteBtn.disabled = true;
		}
	};
}

/* ── Controls & animation ──────────────────────────── */

muteBtn.addEventListener("click", () => setMuted(!muted));
endBtn.addEventListener("click", () => {
	if (ended || phase === "error") {
		location.reload();
		return;
	}
	endCall();
});

window.addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		if (ended || phase === "error") location.reload();
		else endCall();
	}
	if (event.key === "m" || event.key === "M") setMuted(!muted);
});

window.addEventListener("pointerdown", () => {
	if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});
});

window.addEventListener("beforeunload", () => {
	if (!ended) {
		sendControl({ type: "end" });
		try {
			ws?.close(1000, "closing");
		} catch {
			// ignore
		}
	}
	stopAudio();
});

function paintLevel() {
	level += (targetLevel - level) * 0.28;
	app.style.setProperty("--level", level.toFixed(3));
	for (let i = 0; i < meterBars.length; i++) {
		const height = 3 + level * 17 * (BAR_BOOST[i] ?? 1);
		meterBars[i].style.height = `${height.toFixed(1)}px`;
	}
	recognitionTick++;
	if (!muted && (phase === "listening" || phase === "hearing" || phase === "connecting") && !demoMode && recognitionTick % 12 === 0) {
		updateRecognitionLabel();
	}
	requestAnimationFrame(paintLevel);
}

/* ── Visual-check demo mode (?demo=<phase>) ────────── */

let demoMode = false;
let recognitionTick = 0;

function runDemo(state) {
	demoMode = true;
	document.documentElement.classList.add("demo");
	const known = ["connecting", "listening", "hearing", "working", "speaking", "ended", "error"];
	const current = known.includes(state) ? state : "listening";
	ended = ["ended", "error"].includes(current);
	if (current !== "connecting") showSession("ses_9f3a2c1b", "Voice chat");
	const demos = {
		connecting: { transcript: [], detail: "Authorizing the voice call", energy: 0.05 },
		listening: { transcript: [], detail: "Say something — I'm here", energy: 0.12 },
		hearing: {
			transcript: [["user", "What's on my calendar tomorrow?"]],
			detail: "Recognizing your speech",
			energy: 0.62,
			recognition: "Speech recognized",
		},
		working: {
			transcript: [
				["user", "Move my three o'clock to four."],
				["assistant", "Moving it now."],
			],
			detail: "Pi is using mcp__calendar__update_event",
			energy: 0.06,
		},
		speaking: {
			transcript: [
				["user", "What's on my calendar tomorrow?"],
				["assistant", "You have two meetings tomorrow: design review at ten, and lunch with Sam at noon."],
			],
			detail: "Pi Voice is responding",
			energy: 0.32,
		},
		error: {
			transcript: [],
			detail: "The voice call could not continue.",
			energy: 0,
			error: "Could not read the OpenAI Codex login. Run /login openai-codex in Pi.",
		},
		ended: {
			transcript: [
				["user", "Thanks, that's all."],
				["assistant", "You're all set."],
			],
			detail: "Start a new call when you're ready",
			energy: 0,
		},
	};
	const demo = demos[current];
	for (const [role, text] of demo.transcript) {
		const msg = createMessage(role);
		msg.classList.remove("streaming");
		msg.querySelector(".msg-text").textContent = text;
	}
	if (demo.error) {
		errorBanner.hidden = false;
		errorText.textContent = demo.error;
	}
	setPhase(current, demo.detail);
	if (demo.recognition) recognitionLabel.textContent = demo.recognition;
	endLabel.textContent = ended ? "New call" : "End call";
	muteBtn.disabled = ended;
	level = demo.energy;
	targetLevel = demo.energy;
	app.style.setProperty("--level", level.toFixed(3));
	let t = 0;
	setInterval(() => {
		t += 0.1;
		let e = demo.energy;
		if (current === "hearing") e = 0.36 + Math.abs(Math.sin(t * 4.2)) * 0.45;
		else if (current === "speaking") e = 0.28 + Math.abs(Math.sin(t * 3.1)) * 0.32;
		else if (current === "working") e = 0.06 + Math.abs(Math.sin(t * 0.8)) * 0.05;
		else if (current === "listening") e = 0.08 + Math.abs(Math.sin(t * 1.4)) * 0.08;
		setLevel(e);
	}, 90);
}

const params = new URLSearchParams(location.search);
if (params.has("demo")) {
	runDemo(params.get("demo") || "listening");
} else {
	setPhase("connecting", "Starting a new voice session");
	connect();
}
requestAnimationFrame(paintLevel);
