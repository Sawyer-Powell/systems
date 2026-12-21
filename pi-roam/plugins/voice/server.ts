import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
	allow,
	checkValue,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	until,
	type Admission,
	type AdmitSelf,
	type Ctx,
	type PiRoamPrincipal,
	SessionId,
	type SessionId as SessionIdValue,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	Http,
	type HttpRequest,
	ServerRuntime,
	SessionAccess,
	type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionControl, type ControlAnswer } from "@earendil-works/pi-roam/v1/sessions";
import { VOICE_SWITCHES, Voice, VoiceAgent, VoiceRelay, VoiceToolsKind } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";

const execFileAsync = promisify(execFile);

const VOICE_SOCKET_PATH = voicePlugin.route("ws");
const CODEX_BASE_URL = (process.env.PI_VOICE_CODEX_BASE_URL || "https://chatgpt.com/backend-api/codex").replace(
	/\/+$/,
	"",
);
const VOICE_MODEL = process.env.PI_VOICE_MODEL || "gpt-live-1.1-codex";
const MAX_CHUNK_BYTES = 500;
const MAX_SPOKEN_TEXT = 3200;
const MAX_RELAY_TEXT = 600;
const POLL_MS = 900;

function voiceSocketPath(session: SessionIdValue, conversation: string): string {
	return `${VOICE_SOCKET_PATH}/${encodeURIComponent(session)}/${encodeURIComponent(conversation)}`;
}

function realHome(): string {
	try {
		return os.userInfo().homedir;
	} catch {
		return os.homedir();
	}
}

function helperPath(): string {
	const configured = process.env.PI_VOICE_HELPER;
	if (configured) return configured;
	const arch = process.arch === "arm64" ? "arm64" : "x64";
	const platform = process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux";
	const bin = platform === "win32" ? "pi-codex-voice.exe" : "pi-codex-voice";
	return path.join(
		realHome(),
		".pi/agent/npm/node_modules/@howaboua/pi-live-voice/src/providers/openai/bin",
		`${platform}-${arch}`,
		bin,
	);
}

function piBinary(): string {
	return process.env.PI_VOICE_PI_BIN || process.env.PI_BIN || "pi";
}

function readVoiceName(): string {
	const env = process.env.PI_VOICE_VOICE?.trim();
	if (env) return env;
	try {
		const cfg = JSON.parse(fs.readFileSync(path.join(realHome(), ".pi/agent/pi-live-voice.json"), "utf8"));
		const v = cfg?.openai?.v3Voice;
		if (typeof v === "string" && /^[a-z0-9_-]{1,32}$/i.test(v)) return v;
	} catch {
		// fall through to default
	}
	return "cove";
}

const BASE_INSTRUCTIONS = `You are Pi Voice, the spoken front end for the user's Pi coding agent in a Pi Roam session.
You are in a live voice conversation. The user can see a small Pi Voice panel inside Pi Roam.

How to behave:
- Speak naturally, concisely, and warmly. Keep answers to one or two short sentences unless the user asks for detail.
- Pi can do real work with files, shell commands, schedules, calendar, messages, and other configured tools. When the user asks for work that needs those tools or multi-step reasoning, delegate it to Pi using client delegation. Say a brief acknowledgement first if useful, then wait for Pi.
- Never claim work is complete before Pi reports a result. Pi's progress and results arrive as context; treat them as authoritative and speak only the useful new takeaway.
- Do not read code blocks, file paths, raw command output, or long lists aloud unless asked.
- The user alone decides when the conversation ends. Never call end_call or hang up on your own, even after finishing a task or hearing "thanks", "okay", or similar. Keep listening and stay available.
- Never say you are a language model or mention internal plumbing; you and Pi are one assistant.`;

function decodeJwtPayload(token: string): Record<string, unknown> {
	const parts = token.split(".");
	if (parts.length !== 3) throw new Error("OpenAI Codex token is not a JWT");
	return JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
}

function accountIdFromCodexToken(token: string): string {
	const payload = decodeJwtPayload(token);
	const auth = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
	const id = auth?.chatgpt_account_id;
	if (typeof id !== "string" || !id) throw new Error("OpenAI Codex token has no ChatGPT account id");
	return id;
}

async function resolveCodexAuth(): Promise<{ token: string; accountId: string }> {
	let stdout: string;
	try {
		const res = await execFileAsync(piBinary(), ["auth", "print-bearer-token", "--provider", "openai-codex"], {
			timeout: 20_000,
			maxBuffer: 1024 * 1024,
			env: { ...process.env, HOME: realHome() },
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

function chunkUtf8(text: string, maxBytes = MAX_CHUNK_BYTES): string[] {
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

function voiceSafeText(text: string, maxLength = MAX_SPOKEN_TEXT): string {
	let out = text.replace(/```[\s\S]*?```/g, " [code omitted] ");
	out = out.replace(/`([^`]{80,})`/g, " [code omitted] ");
	out = out.replace(/\s+/g, " ").trim();
	if (out.length > maxLength) out = `${out.slice(0, maxLength)}…`;
	return out;
}

/** `value` safe inside a double-quoted attribute: no `&`, `"`, `<` or `>` of its own. */
function escapeAttribute(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** What the model reads for a relayed spoken request: the tag with its body's markup escaped, then a short hint. */
function relayTag(from: string, body: string): string {
	const inside = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	return (
		`<voice-relay from="${escapeAttribute(from)}">${inside}</voice-relay>\n\n` +
		"Answer the voice agent with the voice relay tool: one or two short spoken sentences, plain text."
	);
}

const activeCalls = new Set<VoiceCall>();
const VoiceSwitches = voicePlugin.thingValue(VoiceToolsKind, "switches", switchesValue(VOICE_SWITCHES));

/** The live call for `session`'s `conversation`, if any (the newest one). */
function activeCallFor(session: SessionIdValue, conversation: string): VoiceCall | undefined {
	let found: VoiceCall | undefined;
	for (const call of activeCalls) if (call.isFor(session, conversation)) found = call;
	return found;
}

interface HelperEvent {
	type: string;
	[key: string]: unknown;
}

/** A present caller's admission: one value, so an unchanged one re-admits nobody. */
const PRESENT: Admission<Record<string, never>> = allow({});
const NOT_HERE: Admission<never> = deny("sawyer.voice: not present in this session", "You are not in this session.");

function admitPresent(
	{ session }: { readonly session: SessionIdValue },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const answers = givesTo(self, session, callerOfPrincipal(principal));
	return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? PRESENT : NOT_HERE));
}

async function requireSend(ctx: Ctx, session: SessionIdValue, principal: PiRoamPrincipal): Promise<void> {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer?.ticks.includes("send") !== true) {
			throw forbidden("sawyer.voice: you may not send to this session's agent");
		}
	} finally {
		access.release();
	}
}

export default defineFacet((host) => {
	serveToolSwitches(host, VoiceToolsKind, VOICE_SWITCHES, VoiceSwitches);
	host.serve(
		Voice,
		({ session }, principal, _admitted, self) => {
			const signIns = self.get(SignIns, {});
			return {
				attach: async ({ conversation }, ctx) => {
					if (principal.kind !== "person") throw forbidden("sawyer.voice: only a person can attach");
					if (principal.signIn === undefined) throw forbidden("sawyer.voice: this call has no sign-in");
					await requireSend(ctx, session, principal);
					return await signIns.urlToken(
						{ signIn: principal.signIn, path: voiceSocketPath(session, conversation) },
						ctx,
					);
				},
			};
		},
		{ admit: admitPresent },
	);

	// The session's worker calls this to relay a concise spoken message from the underlying agent to the live voice
	// call of the conversation. No live call there: delivered is false.
	host.serve(
		VoiceAgent,
		({ session }, _principal, _admitted, _self) => ({
			relay: async ({ conversation, text }) => {
				const call = activeCallFor(session, conversation);
				return { delivered: call !== undefined && call.relayToVoice(text) };
			},
		}),
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("sawyer.voice: a session's own worker only"),
				),
		},
	);

	contribute(host, voicePlugin.id("gateway"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(Http, {
			sockets: {
				[`${VOICE_SOCKET_PATH}/:session/:conversation`]: (socket, request, ctx) =>
					handleVoiceSocket({ socket, request, ctx, runtime: runtime.value }),
			},
		});
	});
});

async function handleVoiceSocket({
	socket,
	request,
	ctx,
	runtime,
}: {
	readonly socket: WebSocketHandle;
	readonly request: HttpRequest;
	readonly ctx: Ctx;
	readonly runtime: ServerRuntime;
}): Promise<void> {
	const sessionParam = request.params.session;
	const conversationParam = request.params.conversation;
	const principal = ctx.principal;
	if (
		sessionParam === undefined ||
		conversationParam === undefined ||
		checkValue(SessionId, sessionParam) !== undefined ||
		checkValue(ConversationKey, conversationParam) !== undefined ||
		principal?.kind !== "person"
	) {
		console.error("[sawyer.voice] socket refused: invalid params or principal", {
			session: sessionParam === undefined ? "missing" : checkValue(SessionId, sessionParam) ?? "ok",
			conversation: conversationParam === undefined ? "missing" : checkValue(ConversationKey, conversationParam) ?? "ok",
			principal: principal?.kind,
		});
		socket.close(1008, "invalid");
		return;
	}
	const session = sessionParam as SessionIdValue;
	const conversation = conversationParam;
	try {
		await requireSend(ctx, session, principal);
	} catch (error) {
		console.error("[sawyer.voice] socket refused: sender not allowed", error instanceof Error ? error.message : String(error));
		socket.close(1008, "forbidden");
		return;
	}
	console.log(`[sawyer.voice] socket opened for ${session}/${conversation}`);
	const call = new VoiceCall({ socket, ctx, runtime, session, conversation, principal });
	call.start();
	await new Promise<void>((resolve) => socket.once("close", () => resolve()));
}

interface VoiceCallOptions {
	readonly socket: WebSocketHandle;
	readonly ctx: Ctx;
	readonly runtime: ServerRuntime;
	readonly session: SessionIdValue;
	readonly conversation: string;
	readonly principal: PiRoamPrincipal & { readonly kind: "person" };
}

class VoiceCall {
	private readonly socket: WebSocketHandle;
	private readonly ctx: Ctx;
	private readonly runtime: ServerRuntime;
	private readonly session: SessionIdValue;
	private readonly conversation: string;
	private readonly principal: PiRoamPrincipal & { readonly kind: "person" };
	private readonly callId = crypto.randomUUID();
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
	private relayedInDelegation = false;
	private readonly seenDelegations = new Set<string>();
	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private polling = false;
	private idlePolls = 0;

	constructor(options: VoiceCallOptions) {
		this.socket = options.socket;
		this.ctx = options.ctx;
		this.runtime = options.runtime;
		this.session = options.session;
		this.conversation = options.conversation;
		this.principal = options.principal;
	}

	isFor(session: SessionIdValue, conversation: string): boolean {
		return this.session === session && this.conversation === conversation;
	}

	/** Sends `text` to the voice model as speakable context for the delegation under way; false when nothing could be sent. */
	relayToVoice(text: string): boolean {
		if (this.ended || !this.helper || !this.started) return false;
		const spoken = voiceSafeText(text, MAX_RELAY_TEXT);
		if (!spoken) return false;
		this.sendContext(this.activeDelegationId, "speakable", spoken);
		if (this.activeDelegationId !== null) this.relayedInDelegation = true;
		return true;
	}

	start(): void {
		activeCalls.add(this);
		this.socket.on("message", (data, isBinary) => this.onClientMessage(data, isBinary));
		this.socket.on("close", () => void this.end("Call ended.", false));
		this.socket.on("error", () => void this.end("Voice connection error.", false));
		this.sendJson({ type: "ready", callId: this.callId, sessionId: this.session });
		this.pushState("connecting", "Starting the voice call");
		void this.startHelper();
	}

	private sendJson(payload: Record<string, unknown>): void {
		if (this.socket.readyState !== 1) return;
		try {
			this.socket.send(JSON.stringify(payload));
		} catch {
			// socket closed mid-send
		}
	}

	private sendBinary(buf: Buffer): void {
		if (this.socket.readyState !== 1) return;
		try {
			this.socket.send(buf);
		} catch {
			// socket closed mid-send
		}
	}

	private phase(): { phase: string; detail: string } {
		if (this.modelSpeaking) return { phase: "speaking", detail: "Pi Voice is responding" };
		if (this.speechActive || this.userTurnActive) return { phase: "hearing", detail: "Recognizing your speech" };
		if (this.piWorking) return { phase: "working", detail: this.piDetail || "Pi is working on your request" };
		if (!this.started) return { phase: "connecting", detail: "Starting the voice call" };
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
			sessionId: this.session,
			piWorking: this.piWorking,
		});
	}

	private refreshState(): void {
		if (this.ended) return;
		this.pushState();
	}

	private async startHelper(): Promise<void> {
		const bin = helperPath();
		if (!fs.existsSync(bin)) {
			this.fail(new Error(`Voice helper not found at ${bin}`));
			return;
		}
		const helper = spawn(bin, [], {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			env: { ...process.env, HOME: realHome() },
		});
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
					instructions: BASE_INSTRUCTIONS,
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
					"user-agent": "pi-roam-voice",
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
				void this.end("The voice call ended.", false);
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
				const message =
					typeof error?.message === "string"
						? error.message
						: typeof event.message === "string"
							? event.message
							: "Voice call failed";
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

	private async readAnswer(): Promise<ControlAnswer> {
		return await this.runtime.host.root(
			async (root) =>
				await (await root.get(SessionControl, { session: this.session })).answer(
					{ conversation: this.conversation, entries: 20 },
					root,
				),
			this.ctx,
		);
	}

	private async delegateToPi(input: string, delegationId: string): Promise<void> {
		this.activeDelegationId = delegationId;
		this.relayedInDelegation = false;
		this.piWorking = true;
		this.piDetail = "Pi is starting your request";
		this.refreshState();
		try {
			await this.runtime.host.root(
				async (root) => {
					await (await root.get(SessionControl, { session: this.session })).send(
						{
							conversation: this.conversation,
							// The model reads the voice agent as the sender and the person it relayed for in the tag; the
							// transcript draws the entry as a voice relay, not as a message the person typed.
							text: relayTag(this.principal.name, input),
							author: { kind: "plugin", plugin: voicePlugin.name, name: "Pi Voice" },
							entry: {
								kind: VoiceRelay.kind,
								data: { person: this.principal.person, name: this.principal.name, text: input },
							},
							requestId: `sawyer.voice:${this.callId.slice(0, 8)}:${delegationId.slice(0, 120)}`,
							whenBusy: "steer",
						},
						root,
					);
				},
				this.ctx,
			);
			this.idlePolls = 0;
			this.startPolling();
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

	private startPolling(): void {
		if (this.pollTimer !== undefined) return;
		this.pollTimer = setInterval(() => void this.pollAnswer(), POLL_MS);
		this.pollTimer.unref?.();
	}

	private stopPolling(): void {
		if (this.pollTimer !== undefined) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
		this.polling = false;
	}

	private async pollAnswer(): Promise<void> {
		if (this.polling || this.ended || !this.piWorking) return;
		this.polling = true;
		try {
			const answer = await this.readAnswer();
			if (this.ended) return;
			// The underlying agent's chat answers are not read aloud: it relays what the voice model should hear with
			// the voice relay tool (relayToVoice). Polling only follows whether Pi is still working on the request.
			if (answer.state === "working") {
				this.idlePolls = 0;
				this.piDetail = "Pi is working on your request";
				this.refreshState();
				return;
			}
			if (answer.state === "idle") {
				this.idlePolls++;
				if (this.idlePolls >= 2) {
					const delegation = this.activeDelegationId;
					const relayed = this.relayedInDelegation;
					this.piWorking = false;
					this.piDetail = "";
					this.activeDelegationId = null;
					this.relayedInDelegation = false;
					this.stopPolling();
					if (!relayed) this.sendContext(delegation, "speakable", "Pi finished without a spoken reply.");
					this.refreshState();
				}
			}
		} catch {
			// transient worker restart; keep polling until timeout is handled by PiVoice/end
		} finally {
			this.polling = false;
		}
	}

	private sendContext(delegationId: string | null, channel: "commentary" | "speakable", text: string): void {
		if (!this.helper || !text.trim()) return;
		try {
			for (const chunk of chunkUtf8(text)) {
				const message = delegationId
					? {
							type: "delegation.context.append",
							delegation_item_id: delegationId,
							channel,
							content: [{ type: "input_text", text: chunk }],
						}
					: {
							type: "session.context.append",
							channel,
							content: [{ type: "input_text", text: chunk }],
						};
				this.helperSend({ type: "send_data", message });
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
			void this.end("Call ended.", false);
		}
	}

	private fail(err: Error): void {
		console.error(`[sawyer.voice:${this.callId}] FAIL ${err.message}`);
		if (this.ended) return;
		this.ended = true;
		this.cleanup();
		this.sendJson({ type: "state", phase: "error", detail: err.message, sessionId: this.session });
		try {
			this.socket.close(1011, "voice error");
		} catch {
			// ignore
		}
	}

	private async end(detail: string, close: boolean): Promise<void> {
		if (this.ended) return;
		this.ended = true;
		this.cleanup();
		this.sendJson({ type: "state", phase: "ended", detail, sessionId: this.session });
		if (close) {
			try {
				this.socket.close(1000, "ended");
			} catch {
				// ignore
			}
		}
	}

	private cleanup(): void {
		activeCalls.delete(this);
		this.stopPolling();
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

export function activeVoiceCallCount(): number {
	return activeCalls.size;
}
