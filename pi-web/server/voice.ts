/**
 * Pi Web voice gateway.
 *
 * One browser/desktop WebSocket connection owns one Codex Live voice call and
 * one freshly-created Pi Web session. The local `pi-codex-voice` helper (from
 * @howaboua/pi-live-voice) runs the WebRTC call; this module brokers the SDP
 * offer/answer with the ChatGPT Codex backend, relays PCM audio to/from the
 * browser, and bridges the voice model's `delegation.created` requests into
 * the existing pi-web SessionManager so Pi executes them with the user's normal
 * tools, model, and session persistence.
 */
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { WebSocket } from "ws";
import { createSessionRecord } from "./db.ts";
import type { SessionManager } from "./rpc.ts";

const execFileAsync = promisify(execFile);

const PI_BIN = process.env.PI_WEB_PI_BIN || "pi";
const CODEX_BASE_URL = (process.env.PI_WEB_VOICE_CODEX_BASE_URL || "https://chatgpt.com/backend-api/codex").replace(/\/+$/, "");
const DEFAULT_HELPER = path.join(
	os.homedir(),
	".pi/agent/npm/node_modules/@howaboua/pi-live-voice/src/providers/openai/bin/linux-x64/pi-codex-voice",
);
const HELPER_BIN = process.env.PI_WEB_VOICE_HELPER || DEFAULT_HELPER;
const VOICE_MODEL = "gpt-live-1.1-codex";
const MAX_CHUNK_BYTES = 500;
const MAX_SPOKEN_TEXT = 3200;

const BASE_INSTRUCTIONS = `You are Pi Voice, the spoken front end for the user's Pi coding agent on their NixOS desktop.
You are in a live voice conversation. The user can see a small Pi Voice window on their desktop.

How to behave:
- Speak naturally, concisely, and warmly. Keep answers to one or two short sentences unless the user asks for detail.
- Pi can do real work with files, shell commands, schedules, calendar, messages, and other configured tools. When the user asks for work that needs those tools or multi-step reasoning, delegate it to Pi using client delegation. Say a brief acknowledgement first if useful, then wait for Pi.
- Never claim work is complete before Pi reports a result. Pi's progress and results arrive as context; treat them as authoritative and speak only the useful new takeaway.
- Do not read code blocks, file paths, raw command output, or long lists aloud unless asked.
- The user alone decides when the conversation ends. Never call end_call or hang up on your own, even after finishing a task or hearing "thanks", "okay", or similar. Keep listening and stay available.
- Never say you are a language model or mention internal plumbing; you and Pi are one assistant.`;

const activeCalls = new Set<VoiceCall>();

export interface VoiceDeps {
	db: DatabaseSync;
	sessions: SessionManager;
	defaultCwd: string;
}

interface HelperEvent {
	type: string;
	[key: string]: unknown;
}

function readVoiceName(): string {
	const env = process.env.PI_WEB_VOICE_VOICE?.trim();
	if (env) return env;
	try {
		const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".pi/agent/pi-live-voice.json"), "utf8"));
		const v = cfg?.openai?.v3Voice;
		if (typeof v === "string" && /^[a-z0-9_-]{1,32}$/i.test(v)) return v;
	} catch {
		// fall through to default
	}
	return "cove";
}

function buildInstructions(): string {
	const extra = process.env.PI_WEB_VOICE_INSTRUCTIONS_FILE;
	if (!extra) return BASE_INSTRUCTIONS;
	try {
		const text = fs.readFileSync(extra, "utf8").trim();
		if (text) return `${BASE_INSTRUCTIONS}\n\nAdditional user preferences:\n${text.slice(0, 8000)}`;
	} catch {
		// ignore missing custom instructions
	}
	return BASE_INSTRUCTIONS;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
	const parts = token.split(".");
	if (parts.length !== 3) throw new Error("OpenAI Codex token is not a JWT");
	return JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
}

export function accountIdFromCodexToken(token: string): string {
	const payload = decodeJwtPayload(token);
	const auth = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
	const id = auth?.chatgpt_account_id;
	if (typeof id !== "string" || !id) throw new Error("OpenAI Codex token has no ChatGPT account id");
	return id;
}

async function resolveCodexAuth(): Promise<{ token: string; accountId: string }> {
	let stdout: string;
	try {
		const res = await execFileAsync(PI_BIN, ["auth", "print-bearer-token", "--provider", "openai-codex"], {
			timeout: 20_000,
			maxBuffer: 1024 * 1024,
			env: process.env,
		});
		stdout = res.stdout;
	} catch (err) {
		const e = err as { stderr?: string; message?: string };
		throw new Error(
			`Could not read the OpenAI Codex login (${(e.stderr || e.message || "failed").trim().slice(0, 200)}). Run /login openai-codex in Pi.`,
		);
	}
	const token = stdout
		.trim()
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.at(-1);
	if (!token) throw new Error("OpenAI Codex bearer token is empty. Run /login openai-codex in Pi.");
	return { token, accountId: accountIdFromCodexToken(token) };
}

/** Split text into UTF-8 byte-bounded chunks without cutting code points. */
export function chunkUtf8(text: string, maxBytes = MAX_CHUNK_BYTES): string[] {
	const chunks: string[] = [];
	let current = "";
	for (const char of text) {
		if (current && Buffer.byteLength(current + char) > maxBytes) {
			chunks.push(current);
			current = char;
		} else {
			current += char;
		}
	}
	if (current) chunks.push(current);
	return chunks;
}

function extractMessageText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((block) => {
			if (!block || typeof block !== "object") return [];
			const b = block as { type?: string; text?: string };
			return b.type === "text" && typeof b.text === "string" ? [b.text] : [];
		})
		.join("\n")
		.trim();
}

/** Make a Pi result safe and useful to speak: drop fenced code, cap size. */
export function voiceSafeText(text: string): string {
	let out = text.replace(/```[\s\S]*?```/g, " [code omitted] ");
	out = out.replace(/`([^`]{80,})`/g, " [code omitted] ");
	out = out.replace(/\s+/g, " ").trim();
	if (out.length > MAX_SPOKEN_TEXT) out = `${out.slice(0, MAX_SPOKEN_TEXT)}…`;
	return out;
}

export class VoiceCall {
	private ws: WebSocket;
	private deps: VoiceDeps;
	private callId = crypto.randomUUID();
	private sessionId: string;
	private sessionTitle = "New chat";
	private helper: ChildProcessWithoutNullStreams | null = null;
	private helperBuf = Buffer.alloc(0);
	private helperStderr = "";
	private ended = false;
	private muted = false;
	private started = false;
	private piWorking = false;
	private piDetail = "";
	private speechActive = false;
	private userTurnActive = false;
	private inputTranscriptSeen = false;
	private modelSpeaking = false;
	private lastPhase = "";
	private lastDetail = "";
	private activeDelegationId: string | null = null;
	private seenDelegations = new Set<string>();
	private piUnsub: (() => void) | null = null;
	private piRuntime: ReturnType<SessionManager["getOrCreate"]> | null = null;

	constructor(ws: WebSocket, deps: VoiceDeps) {
		this.ws = ws;
		this.deps = deps;
		const record = createSessionRecord(deps.db, { title: this.sessionTitle, cwd: deps.defaultCwd });
		this.sessionId = record.id;
		this.sessionTitle = record.title;
	}

	start(): void {
		activeCalls.add(this);
		this.ws.on("message", (data, isBinary) => this.onClientMessage(data, isBinary));
		this.ws.on("close", () => void this.end("Call ended."));
		this.ws.on("error", () => void this.end("Voice connection error."));
		this.send({ type: "ready", callId: this.callId, sessionId: this.sessionId, sessionTitle: this.sessionTitle });
		this.pushState("connecting", "Starting a new voice session");
		void this.startHelper();
	}

	private sendJson(payload: Record<string, unknown>): void {
		if (this.ws.readyState !== 1) return;
		try {
			this.ws.send(JSON.stringify(payload));
		} catch {
			// socket closed mid-send
		}
	}

	private send(data: unknown): void {
		this.sendJson(data as Record<string, unknown>);
	}

	private sendBinary(buf: Buffer): void {
		if (this.ws.readyState !== 1) return;
		try {
			this.ws.send(buf);
		} catch {
			// socket closed mid-send
		}
	}

	private phase(): { phase: string; detail: string } {
		if (this.modelSpeaking) return { phase: "speaking", detail: "Pi Voice is responding" };
		if (this.speechActive || this.userTurnActive) return { phase: "hearing", detail: "Recognizing your speech" };
		if (this.piWorking) return { phase: "working", detail: this.piDetail || "Pi is working on your request" };
		if (!this.started) return { phase: "connecting", detail: "Starting a new voice session" };
		return { phase: "listening", detail: "Say something — I'm here" };
	}

	private pushState(phase?: string, detail?: string): void {
		const p = phase ?? this.phase().phase;
		const d = detail ?? this.phase().detail;
		if (p === this.lastPhase && d === this.lastDetail) return;
		this.lastPhase = p;
		this.lastDetail = d;
		this.sendJson({
			type: "state",
			phase: p,
			detail: d,
			sessionId: this.sessionId,
			sessionTitle: this.sessionTitle,
			piWorking: this.piWorking,
		});
	}

	private refreshState(): void {
		if (this.ended) return;
		this.pushState();
	}

	private async startHelper(): Promise<void> {
		if (!fs.existsSync(HELPER_BIN)) {
			this.fail(new Error(`Voice helper not found at ${HELPER_BIN}`));
			return;
		}
		const helper = spawn(HELPER_BIN, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
		this.helper = helper;
		helper.stdout.on("data", (chunk: Buffer) => {
			this.helperBuf = Buffer.concat([this.helperBuf, chunk]);
			let idx = this.helperBuf.indexOf(0x0a);
			while (idx !== -1) {
				const line = this.helperBuf.subarray(0, idx).toString("utf8").trim();
				this.helperBuf = this.helperBuf.subarray(idx + 1);
				if (line) this.handleHelperLine(line);
				idx = this.helperBuf.indexOf(0x0a);
			}
		});
		helper.stderr.on("data", (chunk: Buffer) => {
			this.helperStderr = `${this.helperStderr}${chunk.toString("utf8")}`.slice(-4096);
		});
		helper.on("error", (err) => {
			if (!this.ended) this.fail(new Error(`Could not start voice helper: ${err.message}`));
		});
		helper.on("exit", (code, signal) => {
			if (this.helper === helper) this.helper = null;
			if (this.ended) return;
			const detail = this.helperStderr.trim().slice(0, 400);
			this.fail(new Error(`Voice helper exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`));
		});
	}

	private helperSend(command: Record<string, unknown>): void {
		if (!this.helper || !this.helper.stdin.writable) throw new Error("Voice helper is not running");
		this.helper.stdin.write(`${JSON.stringify(command)}\n`);
	}

	private handleHelperLine(line: string): void {
		let event: HelperEvent;
		try {
			event = JSON.parse(line) as HelperEvent;
		} catch {
			return;
		}
		if (event.type === "ready") {
			try {
				this.helperSend({ type: "start_v3_bridge" });
			} catch (err) {
				this.fail(err instanceof Error ? err : new Error(String(err)));
			}
		} else if (event.type === "offer" && typeof event.sdp === "string") {
			void this.negotiateCall(event.sdp);
		} else if (event.type === "data") {
			this.handleVoiceData(event.message);
		} else if (event.type === "pcm" && typeof event.audio === "string") {
			try {
				this.sendBinary(Buffer.from(event.audio, "base64"));
			} catch {
				// ignore malformed audio chunk
			}
		} else if (event.type === "error") {
			this.fail(new Error(typeof event.message === "string" ? event.message : "Voice helper error"));
		}
	}

	private async negotiateCall(offerSdp: string): Promise<void> {
		try {
			const { token, accountId } = await resolveCodexAuth();
			const body = JSON.stringify({
				sdp: offerSdp,
				session: {
					model: VOICE_MODEL,
					instructions: buildInstructions(),
					audio: { output: { voice: readVoiceName() } },
					delegation: { type: "client", ack_filler: true },
				},
			});
			const res = await fetch(`${CODEX_BASE_URL}/realtime/calls?intent=quicksilver&architecture=avas`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"chatgpt-account-id": accountId,
					originator: "pi",
					"x-session-id": this.callId,
					"user-agent": "pi-web-voice",
					"openai-alpha": "quicksilver=v2",
					"content-type": "application/json",
				},
				body,
				signal: AbortSignal.timeout(20_000),
			});
			const answer = await res.text();
			if (this.ended) return;
			if (res.status !== 201) {
				throw new Error(`Codex voice call failed (HTTP ${res.status}): ${answer.slice(0, 400)}`);
			}
			if (!answer.trim()) throw new Error("Codex voice call returned an empty answer");
			this.helperSend({ type: "apply_answer", sdp: answer });
			this.started = true;
			this.refreshState();
		} catch (err) {
			if (!this.ended) this.fail(err instanceof Error ? err : new Error(String(err)));
		}
	}

	private handleVoiceData(raw: unknown): void {
		if (!raw || typeof raw !== "object" || this.ended) return;
		const event = raw as Record<string, unknown>;
		const type = typeof event.type === "string" ? event.type : "";
		switch (type) {
			case "session.started":
				this.started = true;
				this.refreshState();
				break;
			case "session.closed":
				void this.end("The voice call ended.");
				break;
			case "input_audio_buffer.speech_started":
				this.speechActive = true;
				this.modelSpeaking = false;
				this.inputTranscriptSeen = false;
				this.sendJson({ type: "flush" });
				this.refreshState();
				break;
			case "input_audio_buffer.speech_stopped":
				this.speechActive = false;
				this.refreshState();
				break;
			case "conversation.item.input_audio_transcription.completed": {
				const text = typeof event.transcript === "string" ? event.transcript.trim() : "";
				if (text && !this.inputTranscriptSeen) this.sendJson({ type: "transcript", role: "user", text, final: true });
				break;
			}
			case "input_transcript.added": {
				const text = this.itemText(event.item);
				if (text) {
					this.inputTranscriptSeen = true;
					this.sendJson({ type: "transcript", role: "user", text });
				}
				break;
			}
			case "output_transcript.added": {
				const text = this.itemText(event.item);
				if (text) this.sendJson({ type: "transcript", role: "assistant", text });
				this.modelSpeaking = true;
				this.refreshState();
				break;
			}
			case "turn.created": {
				const turn = event.turn as Record<string, unknown> | undefined;
				const role = turn?.role;
				if (role === "user") {
					this.userTurnActive = true;
					this.sendJson({ type: "transcript_turn", role: "user" });
				} else if (role === "assistant") {
					this.modelSpeaking = true;
					this.sendJson({ type: "transcript_turn", role: "assistant" });
				}
				this.refreshState();
				break;
			}
			case "turn.done": {
				const turn = event.turn as Record<string, unknown> | undefined;
				const role = turn?.role;
				if (role === "user") this.userTurnActive = false;
				if (role === "assistant") this.modelSpeaking = false;
				this.sendJson({ type: "transcript_end", role });
				this.refreshState();
				break;
			}
			case "delegation.created": {
				const item = event.item as Record<string, unknown> | undefined;
				if (!item || item.type !== "delegation" || item.target !== "client") break;
				const id = typeof item.id === "string" ? item.id : "";
				const text = this.delegationText(item);
				if (!id || !text || this.seenDelegations.has(id)) break;
				this.seenDelegations.add(id);
				this.sendJson({ type: "transcript", role: "user", text, final: true });
				void this.delegateToPi(text, id);
				break;
			}
			case "error": {
				const error = event.error as Record<string, unknown> | undefined;
				const code = typeof error?.code === "string" ? error.code : "";
				if (code === "conversation_already_has_active_response") {
					this.modelSpeaking = true;
					this.refreshState();
					break;
				}
				const message = typeof error?.message === "string" ? error.message : typeof event.message === "string" ? event.message : "Voice call failed";
				this.fail(new Error(message));
				break;
			}
			default:
				break;
		}
	}

	private itemText(item: unknown): string {
		if (!item || typeof item !== "object") return "";
		const i = item as Record<string, unknown>;
		if (typeof i.text === "string") return i.text;
		if (typeof i.transcript === "string") return i.transcript;
		return "";
	}

	private delegationText(item: Record<string, unknown>): string {
		const content = item.content;
		if (!Array.isArray(content)) return "";
		return content
			.flatMap((part) => {
				if (!part || typeof part !== "object") return [];
				const p = part as { type?: string; text?: string };
				return p.type === "input_text" && typeof p.text === "string" ? [p.text] : [];
			})
			.join("")
			.trim();
	}

	private async delegateToPi(input: string, delegationId: string): Promise<void> {
		this.activeDelegationId = delegationId;
		this.piWorking = true;
		this.piDetail = "Pi is starting your request";
		this.refreshState();

		try {
			const rpc = this.deps.sessions.getOrCreate(this.sessionId);
			this.piRuntime = rpc;
			if (!this.piUnsub) {
				this.piUnsub = rpc.subscribe((event) => this.handlePiEvent(event));
			}
			await rpc.prompt(input, { streamingBehavior: "steer" });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.piWorking = false;
			this.piDetail = "";
			this.activeDelegationId = null;
			this.sendContext(null, "speakable", `Pi could not accept the request: ${message}`);
			this.sendJson({ type: "notice", text: `Pi error: ${message}` });
			this.refreshState();
		}
	}

	private handlePiEvent(event: Record<string, unknown>): void {
		if (this.ended) return;
		const type = typeof event.type === "string" ? event.type : "";
		if (type === "agent_start") {
			this.piWorking = true;
			this.piDetail = "Pi is working on your request";
			this.refreshState();
			return;
		}
		if (type === "tool_execution_start") {
			const tool =
				(typeof event.toolName === "string" && event.toolName) ||
				(typeof (event as { tool?: unknown }).tool === "string" && (event as { tool: string }).tool) ||
				"a tool";
			this.piDetail = `Pi is using ${tool}`;
			this.refreshState();
			return;
		}
		if (type === "message_end") {
			const message = event.message as Record<string, unknown> | undefined;
			if (!message || message.role !== "assistant") return;
			const text = extractMessageText(message);
			if (!text) return;
			const stopReason = typeof message.stopReason === "string" ? message.stopReason : "stop";
			if (stopReason === "toolUse") {
				this.sendContext(this.activeDelegationId, "commentary", `Pi progress: ${voiceSafeText(text)}`);
			} else if (stopReason === "stop" || stopReason === "end_turn") {
				this.sendContext(this.activeDelegationId, "speakable", voiceSafeText(text));
			}
			return;
		}
		if (type === "agent_settled") {
			this.piWorking = false;
			this.piDetail = "";
			this.activeDelegationId = null;
			const aborted = event.aborted === true;
			if (aborted) this.sendContext(null, "commentary", "Pi stopped the task before finishing.");
			this.refreshState();
			return;
		}
	}

	private sendContext(delegationId: string | null, channel: "commentary" | "speakable", text: string): void {
		if (!this.helper || !text.trim()) return;
		try {
			const payload = delegationId
				? (chunk: string) => ({
						type: "delegation.context.append",
						delegation_item_id: delegationId,
						channel,
						content: [{ type: "input_text", text: chunk }],
					})
				: (chunk: string) => ({
						type: "session.context.append",
						channel,
						content: [{ type: "input_text", text: chunk }],
					});
			for (const chunk of chunkUtf8(text)) {
				this.helperSend({ type: "send_data", message: payload(chunk) });
			}
		} catch (err) {
			this.fail(err instanceof Error ? err : new Error(String(err)));
		}
	}

	private onClientMessage(data: unknown, isBinary: boolean): void {
		if (this.ended) return;
		if (isBinary) {
			if (!this.muted && this.started && this.helper) {
				const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
				try {
					this.helperSend({
						type: "send_pcm",
						audio: buf.toString("base64"),
						sample_rate: 24000,
						num_channels: 1,
					});
				} catch {
					// ignore audio sent before helper is ready
				}
			}
			return;
		}
		const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
		let message: Record<string, unknown>;
		try {
			message = JSON.parse(text) as Record<string, unknown>;
		} catch {
			return;
		}
		if (message.type === "mute") {
			this.muted = message.muted === true;
			try {
				this.helperSend({ type: "set_input_muted", muted: this.muted });
			} catch {
				// ignore
			}
			this.sendJson({ type: "muted", muted: this.muted });
		} else if (message.type === "end") {
			void this.end("Call ended.");
		}
	}

	private fail(err: Error): void {
		console.error(`[voice:${this.callId}] ${err.message}`);
		if (this.ended) return;
		this.ended = true;
		this.cleanup();
		this.sendJson({ type: "state", phase: "error", detail: err.message, sessionId: this.sessionId });
		try {
			this.ws.close(1011, "voice error");
		} catch {
			// ignore
		}
	}

	private async end(detail: string): Promise<void> {
		if (this.ended) return;
		this.ended = true;
		this.cleanup();
		this.sendJson({ type: "state", phase: "ended", detail, sessionId: this.sessionId });
		try {
			this.ws.close(1000, "ended");
		} catch {
			// ignore
		}
	}

	private cleanup(): void {
		activeCalls.delete(this);
		this.piUnsub?.();
		this.piUnsub = null;
		const helper = this.helper;
		this.helper = null;
		if (helper) {
			try {
				helper.stdin.write(`${JSON.stringify({ type: "stop" })}\n`);
				helper.stdin.write(`${JSON.stringify({ type: "shutdown" })}\n`);
			} catch {
				// ignore
			}
			const timer = setTimeout(() => {
				if (!helper.killed) helper.kill("SIGTERM");
			}, 1500);
			timer.unref?.();
		}
	}
}

export function handleVoiceConnection(ws: WebSocket, deps: VoiceDeps): void {
	const call = new VoiceCall(ws, deps);
	call.start();
}

export function activeVoiceCallCount(): number {
	return activeCalls.size;
}

export function shutdownVoiceCalls(): void {
	for (const call of [...activeCalls]) {
		void (call as unknown as { end: (detail: string) => Promise<void> }).end("Server restarting.");
	}
}
