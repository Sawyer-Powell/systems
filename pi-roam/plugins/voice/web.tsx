import { defineFacet, mayMake, sessionOf, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	useAction,
	useHeld,
	useLinks,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { firstOffered, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	composerPart,
	type ComposerButtonProps,
	type EntryRendererProps,
	entryRenderer,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Voice, VoiceRelay, type VoiceRelayData } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";
import styles from "./voice.module.css";

export default defineFacet((_host, self) => {
	composerPart(self, {
		slot: "controls",
		part: voicePlugin.id("live"),
		component: VoiceControl,
	});
	entryRenderer(self, VoiceRelay, VoiceRelayBody);
});

/** A person's spoken request relayed by the voice agent: whose speech it was, and what the voice agent transcribed. */
function VoiceRelayBody({ entry }: EntryRendererProps<VoiceRelayData>) {
	const { name, text } = entry.data;
	return (
		<div className={styles.relay}>
			<span className={styles.relayFrom}>Voice relay from {name}</span>
			<span className={styles.relayText}>{text}</span>
		</div>
	);
}

function VoiceControl({ where }: ComposerButtonProps) {
	if (where.session === undefined) return <StartVoice workspace={where.workspace} />;
	if (where.conversation === undefined) return null;
	return <SessionVoice key={`${where.session}/${where.conversation}`} session={where.session} conversation={where.conversation} />;
}

// ---------------------------------------------------------------------------
// The call manager: one live call for the page, owned outside React so that
// it survives moving from the start screen to the new session's composer.
// ---------------------------------------------------------------------------

type Phase =
	| "idle"
	| "starting"
	| "attaching"
	| "connecting"
	| "listening"
	| "hearing"
	| "working"
	| "speaking"
	| "error";

const SERVER_PHASES: ReadonlySet<string> = new Set(["connecting", "listening", "hearing", "working", "speaking"]);

const PHASE_TEXT: Partial<Record<Phase, string>> = {
	starting: "Starting",
	attaching: "Connecting",
	connecting: "Connecting",
	listening: "Listening",
	hearing: "Hearing you",
	working: "Working",
	speaking: "Speaking",
};

type CallSnapshot = {
	readonly phase: Phase;
	readonly session: SessionId | undefined;
	readonly conversation: ConversationKey | undefined;
	readonly detail: string | undefined;
	readonly error: string | undefined;
};

const IDLE: CallSnapshot = {
	phase: "idle",
	session: undefined,
	conversation: undefined,
	detail: undefined,
	error: undefined,
};

let snapshot: CallSnapshot = IDLE;
const listeners = new Set<() => void>();

function emit(next: CallSnapshot): void {
	snapshot = next;
	for (const listener of [...listeners]) listener();
}

function patch(next: Partial<CallSnapshot>): void {
	emit({ ...snapshot, ...next });
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function getSnapshot(): CallSnapshot {
	return snapshot;
}

function isActive(state: CallSnapshot = snapshot): boolean {
	return state.phase !== "idle" && state.phase !== "error";
}

let generation = 0;
let attachClaim: { key: string; token: number } | undefined;
let audioPromise: Promise<void> | undefined;
let connectTimer: ReturnType<typeof setTimeout> | undefined;
let ws: WebSocket | null = null;
let audioCtx: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let playbackGain: GainNode | null = null;
const activeSources = new Set<AudioBufferSourceNode>();
let nextPlayTime = 0;

function logClient(event: string, fields?: Record<string, unknown>): void {
	const suffix = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
	console.info(`[sawyer.voice:web] ${event}${suffix}`);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const CONNECT_TIMEOUT_MS = 30_000;

function clearConnectTimer(): void {
	if (connectTimer !== undefined) {
		clearTimeout(connectTimer);
		connectTimer = undefined;
	}
}

function armConnectTimer(token: number, phase: string): void {
	clearConnectTimer();
	connectTimer = setTimeout(() => {
		connectTimer = undefined;
		if (token === generation && snapshot.phase === phase) {
			logClient("connect timed out", { phase });
			failCall(token, "The voice call did not connect in time.");
		}
	}, CONNECT_TIMEOUT_MS);
}

function flushPlayback(): void {
	for (const source of [...activeSources]) {
		try {
			source.stop();
		} catch {
			// already stopped
		}
		try {
			source.disconnect();
		} catch {
			// ignore
		}
	}
	activeSources.clear();
	nextPlayTime = 0;
}

function stopAudio(): void {
	const processor = processorNode;
	processorNode = null;
	if (processor) {
		processor.onaudioprocess = null;
		try {
			processor.disconnect();
		} catch {
			// ignore
		}
	}
	const source = sourceNode;
	sourceNode = null;
	try {
		source?.disconnect();
	} catch {
		// ignore
	}
	const gain = playbackGain;
	playbackGain = null;
	try {
		gain?.disconnect();
	} catch {
		// ignore
	}
	const stream = mediaStream;
	mediaStream = null;
	if (stream) for (const track of stream.getTracks()) track.stop();
	const ctx = audioCtx;
	audioCtx = null;
	if (ctx) ctx.close().catch(() => {});
}

function playPcm(buffer: ArrayBuffer): void {
	const ctx = audioCtx;
	const gain = playbackGain;
	if (!ctx || !gain) return;
	if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 2 || buffer.byteLength % 2 !== 0) return;
	const int16 = new Int16Array(buffer);
	if (!int16.length) return;
	const floatData = new Float32Array(int16.length);
	for (let i = 0; i < int16.length; i++) {
		floatData[i] = Math.max(-1, Math.min(1, int16[i]! / 32768));
	}
	const audioBuffer = ctx.createBuffer(1, floatData.length, 24000);
	audioBuffer.getChannelData(0).set(floatData);
	const source = ctx.createBufferSource();
	source.buffer = audioBuffer;
	source.connect(gain);
	const now = ctx.currentTime;
	if (nextPlayTime > now + 0.25) {
		logClient("playback overrun; resetting queue", { aheadSeconds: Number((nextPlayTime - now).toFixed(2)) });
		nextPlayTime = now + 0.04;
	}
	if (nextPlayTime < now + 0.02) nextPlayTime = now + 0.04;
	const startAt = nextPlayTime;
	nextPlayTime += audioBuffer.duration;
	activeSources.add(source);
	source.onended = () => {
		activeSources.delete(source);
		try {
			source.disconnect();
		} catch {
			// ignore
		}
	};
	try {
		source.start(startAt);
	} catch {
		activeSources.delete(source);
	}
	if (ctx.state === "suspended") ctx.resume().catch(() => {});
}

/**
 * Starts the microphone and audio graph immediately from the click handler.
 * Browsers require the AudioContext (and often getUserMedia) to start inside
 * the user gesture, before any network round-trip.
 */
async function startAudio(token: number): Promise<void> {
	if (audioCtx) return;
	if (!navigator.mediaDevices?.getUserMedia) {
		throw new Error("Microphone access needs HTTPS or localhost.");
	}
	const AudioCtor =
		window.AudioContext ||
		(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!AudioCtor) throw new Error("This browser cannot capture audio.");
	let ctx: AudioContext;
	try {
		ctx = new AudioCtor({ sampleRate: 24000, latencyHint: "interactive" });
	} catch {
		ctx = new AudioCtor({ latencyHint: "interactive" });
	}
	audioCtx = ctx;
	logClient("audio context ready", { sampleRate: ctx.sampleRate });
	if (ctx.state === "suspended") ctx.resume().catch(() => {});
	let stream: MediaStream;
	try {
		stream = await navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
		});
	} catch (error) {
		if (audioCtx === ctx) {
			audioCtx = null;
			ctx.close().catch(() => {});
		}
		throw error;
	}
	if (token !== generation) {
		for (const track of stream.getTracks()) track.stop();
		if (audioCtx === ctx) {
			audioCtx = null;
			ctx.close().catch(() => {});
		}
		return;
	}
	mediaStream = stream;
	const source = ctx.createMediaStreamSource(stream);
	sourceNode = source;
	const processor = ctx.createScriptProcessor(2048, 1, 1);
	processorNode = processor;
	const sink = ctx.createGain();
	sink.gain.value = 0;
	processor.onaudioprocess = (event) => {
		const socket = ws;
		if (!socket || socket.readyState !== WebSocket.OPEN) return;
		const input = event.inputBuffer.getChannelData(0);
		const ratio = ctx.sampleRate / 24000;
		const outLength = Math.max(1, Math.floor(input.length / ratio));
		const out = new Int16Array(outLength);
		for (let i = 0; i < outLength; i++) {
			const start = Math.floor(i * ratio);
			const end = Math.min(input.length, Math.floor((i + 1) * ratio));
			let sum = 0;
			for (let j = start; j < end; j++) sum += input[j]!;
			const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
			out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
		}
		try {
			socket.send(out.buffer);
		} catch {
			// socket closed
		}
	};
	source.connect(processor);
	processor.connect(sink);
	sink.connect(ctx.destination);
	const gain = ctx.createGain();
	gain.gain.value = 1;
	gain.connect(ctx.destination);
	playbackGain = gain;
	if (ctx.state === "suspended") ctx.resume().catch(() => {});
}

function closeSocket(sendEnd: boolean): void {
	const socket = ws;
	ws = null;
	if (!socket) return;
	if (sendEnd && socket.readyState === WebSocket.OPEN) {
		try {
			socket.send(JSON.stringify({ type: "end" }));
		} catch {
			// ignore
		}
	}
	try {
		socket.close(1000, sendEnd ? "ended" : "closed");
	} catch {
		// ignore
	}
}

function reset(token: number, next: CallSnapshot): void {
	if (token !== generation) return;
	generation += 1;
	attachClaim = undefined;
	audioPromise = undefined;
	clearConnectTimer();
	closeSocket(false);
	flushPlayback();
	stopAudio();
	emit(next);
}

function failCall(token: number, message: string): void {
	if (token !== generation) return;
	const next: CallSnapshot = {
		phase: "error",
		session: snapshot.session,
		conversation: snapshot.conversation,
		detail: message,
		error: message,
	};
	reset(token, next);
}

function finishCall(token: number): void {
	reset(token, IDLE);
}

function endCall(): void {
	generation += 1;
	attachClaim = undefined;
	audioPromise = undefined;
	clearConnectTimer();
	closeSocket(true);
	flushPlayback();
	stopAudio();
	emit(IDLE);
}

/** Starts a new call: state goes live at once and the audio graph starts in the click's gesture. */
function begin(session?: SessionId, conversation?: ConversationKey): number {
	generation += 1;
	const token = generation;
	attachClaim = undefined;
	clearConnectTimer();
	closeSocket(false);
	flushPlayback();
	stopAudio();
	logClient("starting call", { session, conversation });
	emit({
		phase: "starting",
		session,
		conversation,
		detail: "Requesting microphone…",
		error: undefined,
	});
	audioPromise = startAudio(token);
	audioPromise.catch(() => {});
	return token;
}

async function audioReady(): Promise<void> {
	const pending = audioPromise;
	if (pending !== undefined) await pending;
}

function isCurrent(token: number): boolean {
	return token === generation;
}

function setDetail(token: number, detail: string): void {
	if (token !== generation) return;
	patch({ detail });
}

/** Moves a call to the attach step for `session`/`conversation`: the mounted control for it runs `attach`. */
function markAttaching(token: number, session: SessionId, conversation: ConversationKey): void {
	if (token !== generation) return;
	attachClaim = undefined;
	armConnectTimer(token, "attaching");
	logClient("attaching call", { session, conversation });
	patch({
		phase: "attaching",
		session,
		conversation,
		detail: "Opening the voice gateway",
		error: undefined,
	});
}

/** Claims the one attach for the attaching call; the token to open the socket with, or undefined. */
function claimAttach(session: SessionId, conversation: ConversationKey): number | undefined {
	if (snapshot.phase !== "attaching" || snapshot.session !== session || snapshot.conversation !== conversation) {
		return undefined;
	}
	const key = `${session}/${conversation}`;
	if (attachClaim?.key === key && attachClaim.token === generation) return undefined;
	attachClaim = { key, token: generation };
	return generation;
}

function openSocket(token: number, url: string): void {
	if (token !== generation) return;
	if (ws !== null) {
		logClient("replacing existing socket before reconnect");
		closeSocket(false);
	}
	const protocol = location.protocol === "https:" ? "wss:" : "ws:";
	const target = /^wss?:\/\//i.test(url) ? url : `${protocol}//${location.host}${url}`;
	let socket: WebSocket;
	try {
		socket = new WebSocket(target);
	} catch {
		failCall(token, "Could not open the voice connection.");
		return;
	}
	socket.binaryType = "arraybuffer";
	ws = socket;
	armConnectTimer(token, "connecting");
	logClient("opening voice socket", { target });
	socket.onopen = () => {
		if (token !== generation) return;
		logClient("voice socket open");
		patch({ detail: "Authorizing the voice call" });
	};
	socket.onmessage = (event) => {
		if (token !== generation) return;
		if (event.data instanceof ArrayBuffer) {
			playPcm(event.data);
			return;
		}
		let message: Record<string, unknown>;
		try {
			message = JSON.parse(String(event.data)) as Record<string, unknown>;
		} catch {
			return;
		}
		switch (message.type) {
			case "state": {
				const nextPhase = typeof message.phase === "string" ? message.phase : "listening";
				const nextDetail = typeof message.detail === "string" ? message.detail : undefined;
				logClient("state", { phase: nextPhase, detail: nextDetail });
				if (nextPhase === "error") {
					failCall(token, nextDetail || "Voice call failed");
				} else if (nextPhase === "ended") {
					finishCall(token);
				} else {
					if (nextPhase !== "connecting") clearConnectTimer();
					patch({
						phase: SERVER_PHASES.has(nextPhase) ? (nextPhase as Phase) : snapshot.phase,
						detail: nextDetail,
					});
				}
				break;
			}
			case "flush":
				flushPlayback();
				break;
			case "notice":
				if (typeof message.text === "string") patch({ detail: message.text });
				break;
			default:
				break;
		}
	};
	socket.onerror = () => {
		if (token !== generation) return;
		logClient("voice socket error");
		failCall(token, "Could not reach the Pi voice gateway.");
	};
	socket.onclose = (event) => {
		if (token !== generation) return;
		logClient("voice socket closed", { code: event.code, reason: event.reason });
		failCall(
			token,
			`The voice connection closed${event.code ? ` (${event.code}${event.reason ? `: ${event.reason}` : ""})` : ""}.`,
		);
	};
}

type VoicePageHandle = { dispose(): void };
const VOICE_PAGE_KEY = "__sawyerVoiceClient";
if (typeof window !== "undefined") {
	const holder = globalThis as unknown as Record<string, VoicePageHandle | undefined>;
	// A plugin reload replaces this module: tear down the previous module's call so its mic and socket do not linger.
	holder[VOICE_PAGE_KEY]?.dispose();
	const onPageHide = () => {
		if (isActive(snapshot)) endCall();
	};
	window.addEventListener("pagehide", onPageHide);
	holder[VOICE_PAGE_KEY] = {
		dispose: () => {
			window.removeEventListener("pagehide", onPageHide);
			if (snapshot.phase !== "idle") endCall();
		},
	};
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function StartVoice({ workspace }: { readonly workspace: WorkspaceId }) {
	const hold = useWorkspace(workspace, []);
	const makes = useWatch(hold.kind === "ready" ? hold.held.can.present?.makes : undefined);
	const offered = useSessionModels(workspace, "new");
	const nearest = useNearestDefaults(workspace);
	const links = useLinks();
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const state = useSyncExternalStore(subscribe, getSnapshot);
	const live = isActive(state);
	// Only this start screen's own call (before a session exists, or while attaching to the new one) is shown live.
	const active = live && (state.session === undefined || state.phase === "starting" || state.phase === "attaching");
	const error = state.session === undefined ? state.error : undefined;
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const models = offered.kind === "ready" ? offered.rows : undefined;
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const model = defaults?.model ?? firstOffered(models);
	const make = hold.kind === "ready" ? hold.held.can.make : undefined;
	const present = hold.kind === "ready" ? hold.held.can.present : undefined;

	let blocked: string | undefined;
	if (active) {
		blocked = undefined;
	} else if (hold.kind === "loading" || nearest.kind === "loading" || offered.kind === "loading") {
		blocked = "Loading…";
	} else if (hold.kind === "unavailable") {
		blocked = hold.why ?? "You can't start a session here.";
	} else if (hold.kind === "failed") {
		blocked = hold.error;
	} else if (nearest.kind === "failed") {
		blocked = nearest.error;
	} else if (offered.kind === "failed") {
		blocked = offered.error;
	} else if (offered.kind === "unavailable") {
		blocked = offered.why;
	} else if (make === undefined || present === undefined) {
		blocked = "You can't start a session here.";
	} else if (makes === undefined) {
		blocked = "Loading…";
	} else if (!mayMake(makes, SessionWorkspace)) {
		blocked = "You can't start a session here.";
	} else if (model === null) {
		blocked = "Choose a model first.";
	}

	const start = async () => {
		if (active) {
			endCall();
			return;
		}
		if (blocked !== undefined || make === undefined || model === null || model === undefined) return;
		const token = begin();
		try {
			await audioReady();
		} catch (error) {
			if (isCurrent(token)) failCall(token, errorText(error));
			return;
		}
		if (!isCurrent(token)) return;
		if (!mounted.current) {
			endCall();
			return;
		}
		setDetail(token, "Creating a new session…");
		const result = await action.run(async (ctx) => {
			const made = await make.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name: "Voice call",
					input: {
						model,
						...(defaults?.shared === false ? { shared: false } : {}),
						nameFromFirstMessage: true,
					},
				},
				ctx,
			);
			return made.workspace;
		});
		if (!isCurrent(token)) return;
		if (result.kind === "failed") {
			failCall(token, result.error);
			return;
		}
		if (result.kind === "busy") {
			failCall(token, "Couldn't start the voice call.");
			return;
		}
		if (!mounted.current) {
			endCall();
			return;
		}
		const session = sessionOf(result.value);
		markAttaching(token, session, ROOT_MAIN);
		links.open({ kind: "workspace", workspace: session });
	};

	return (
		<VoiceButton
			active={active}
			blocked={blocked}
			error={error}
			detail={state.detail}
			phase={state.phase}
			onClick={() => void start()}
		/>
	);
}

function SessionVoice({ session, conversation }: { readonly session: SessionId; readonly conversation: ConversationKey }) {
	const hold = useHeld(Voice, { session }, []);
	const voice = hold.kind === "ready" ? hold.held.plain : undefined;
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const state = useSyncExternalStore(subscribe, getSnapshot);
	const active = isActive(state);
	const mine = active && state.session === session && state.conversation === conversation;
	const myError =
		state.phase === "error" && state.session === session && state.conversation === conversation
			? state.error
			: undefined;

	useEffect(() => {
		if (state.phase !== "attaching" || state.session !== session || state.conversation !== conversation) return;
		if (voice === undefined) return;
		const token = claimAttach(session, conversation);
		if (token === undefined) return;
		void action.run((ctx) => voice.attach({ conversation }, ctx)).then((result) => {
			if (!isCurrent(token)) return;
			if (result.kind === "busy") {
				failCall(token, "Couldn't start the voice call.");
				return;
			}
			if (result.kind === "failed") {
				failCall(token, result.error);
				return;
			}
			openSocket(token, result.value.url);
		});
	}, [state.phase, state.session, state.conversation, voice, action, session, conversation]);

	let blocked: string | undefined;
	if (!active) {
		if (hold.kind === "loading") blocked = "Loading…";
		else if (hold.kind === "unavailable") blocked = hold.why ?? "Voice isn't available in this session.";
		else if (hold.kind === "failed") blocked = hold.error;
	}

	const start = async () => {
		if (mine) {
			endCall();
			return;
		}
		if (voice === undefined) return;
		const token = begin(session, conversation);
		try {
			await audioReady();
		} catch (error) {
			if (isCurrent(token)) failCall(token, errorText(error));
			return;
		}
		if (!isCurrent(token)) return;
		markAttaching(token, session, conversation);
	};

	return (
		<VoiceButton
			active={mine}
			blocked={blocked}
			error={myError}
			detail={mine ? state.detail : undefined}
			phase={state.phase}
			onClick={() => void start()}
		/>
	);
}

function VoiceButton({
	active,
	blocked,
	error,
	detail,
	phase,
	onClick,
}: {
	readonly active: boolean;
	readonly blocked: string | undefined;
	readonly error: string | undefined;
	readonly detail: string | undefined;
	readonly phase: Phase;
	readonly onClick: () => void;
}) {
	const phaseText = active ? PHASE_TEXT[phase] : undefined;
	const ariaLabel = active
		? `End voice call${phaseText === undefined ? "" : ` (${phaseText})`}`
		: blocked !== undefined
			? `Go live with Pi Voice (${blocked})`
			: error !== undefined
				? `Go live with Pi Voice (last call failed: ${error})`
				: "Go live with Pi Voice";
	const title = active
		? (detail ?? phaseText ?? "End voice call")
		: (blocked ?? error ?? "Go live with Pi Voice");
	const className = [styles.button, active ? styles.live : "", !active && error !== undefined ? styles.error : ""]
		.filter(Boolean)
		.join(" ");
	return (
		<button
			type="button"
			className={className}
			disabled={!active && blocked !== undefined}
			aria-label={ariaLabel}
			aria-pressed={active}
			title={title}
			onClick={onClick}
		>
			{active ? <span className={styles.dot} aria-hidden="true" /> : <MicIcon />}
		</button>
	);
}

function MicIcon() {
	return (
		<svg
			width="15"
			height="15"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 19v3M8 22h8" />
			<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
			<rect x="9" y="2" width="6" height="13" rx="3" />
		</svg>
	);
}
