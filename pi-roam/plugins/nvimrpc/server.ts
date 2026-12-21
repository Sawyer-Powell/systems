import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
	allow,
	constant,
	type Ctx,
	contribute,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http, ServerRuntime, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { NVIM_SWITCHES, NvimPrompt, type NvimPromptData, NvimrpcToolsKind } from "./contract.ts";
import {
	type AttachResult,
	type DetachResult,
	type EditResult,
	type InfoResult,
	type LockResult,
	type LocksResult,
	NvimTools,
	type ReadResult,
	type SaveResult,
	type UnlockResult,
	type WriteResult,
} from "./own.ts";
import { nvimrpcPlugin } from "./plugin.ts";

const NvimrpcSwitches = nvimrpcPlugin.thingValue(NvimrpcToolsKind, "switches", {
	...switchesValue(NVIM_SWITCHES),
	version: 2,
	migrate: (old) => (Array.isArray(old) ? old : []),
});

type Pending = {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
};

type Connection = {
	readonly id: number;
	readonly socket: WebSocketHandle;
	readonly pending: Map<number, Pending>;
	readonly ctx: Ctx<PiRoamPrincipal>;
	instance?: string;
	closed: boolean;
};

type ActivePrompt = {
	readonly session: SessionId;
	readonly connId: number;
	readonly bufferPath: string;
	readonly lockId: number;
	readonly sentAt: number;
	readonly ctx: Ctx<PiRoamPrincipal>;
	seenWorking: boolean;
	timer?: ReturnType<typeof setInterval>;
};

const connections = new Map<number, Connection>();
/** The Pi session bound to each Neovim connection for visual prompts. */
const bindings = new Map<number, SessionId>();
const activePrompts = new Map<SessionId, ActivePrompt>();
const promptingSessions = new Set<SessionId>();
const promptingConns = new Set<number>();
let nextConnId = 1;
let nextRequestId = 1;

const TARGET_HOSTS = ["couchtop.elver-ray.ts.net:9443"];
const REQUEST_TIMEOUT_MS = 20_000;
const PROMPT_TIMEOUT_MS = 10 * 60 * 1000;
const PROMPT_POLL_MS = 1000;

/** The static Bearer token, read from `~/.config/pi/nvimrpc.json` on each connect. */
function readToken(): string | undefined {
	try {
		const parsed = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/pi/nvimrpc.json"), "utf8")) as {
			token?: unknown;
		};
		return typeof parsed.token === "string" && parsed.token.length > 0 ? parsed.token : undefined;
	} catch {
		return undefined;
	}
}

function authorized(request: { headers: { get(name: string): string | null } }): boolean {
	const token = readToken();
	return token !== undefined && request.headers.get("authorization") === `Bearer ${token}`;
}

function openConnections(): Connection[] {
	return [...connections.values()].filter((conn) => !conn.closed && conn.instance !== undefined);
}

function describeInstances(): string {
	const names = openConnections().map((conn) => conn.instance ?? "?");
	return names.length === 0 ? "no Neovim instances are attached" : `attached instances: ${names.join(", ")}`;
}

function findConnection(instance: string | undefined, session: SessionId): Connection {
	if (instance !== undefined) {
		const found = openConnections().find((conn) => conn.instance === instance);
		if (found === undefined) throw invalid("args", `nvimrpc: unknown instance ${instance}; ${describeInstances()}`);
		return found;
	}
	const active = activePrompts.get(session);
	const promptConn = active === undefined ? undefined : connections.get(active.connId);
	if (promptConn !== undefined && !promptConn.closed) return promptConn;
	const bound = openConnections().find((conn) => bindings.get(conn.id) === session);
	if (bound !== undefined) return bound;
	const open = openConnections();
	if (open.length === 1) return open[0]!;
	if (open.length === 0) throw invalid("args", `nvimrpc: ${describeInstances()}`);
	throw invalid("args", `nvimrpc: choose an instance (${open.map((conn) => conn.instance).join(", ")})`);
}

function sendJson(conn: Connection, message: unknown): void {
	if (conn.closed) return;
	try {
		conn.socket.send(JSON.stringify(message));
	} catch {
		// A failed send means the socket is going away; the close handler cleans up.
	}
}

function sendBinding(conn: Connection): void {
	const binding = bindings.get(conn.id);
	sendJson(conn, { type: "event", event: "binding", binding });
}

function bindSession(session: SessionId, conn: Connection): void {
	for (const [other, active] of [...activePrompts]) {
		if (active.connId === conn.id && other !== session) void finishPrompt(active);
	}
	bindings.set(conn.id, session);
	sendBinding(conn);
}

function autoBind(session: SessionId, conn: Connection): void {
	if (!bindings.has(conn.id)) bindSession(session, conn);
}

function sendRequest<T = unknown>(
	conn: Connection,
	method: string,
	params: unknown,
	timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
	if (conn.closed) return Promise.reject(new Error("nvimrpc: Neovim connection is closed"));
	const id = nextRequestId++;
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			conn.pending.delete(id);
			reject(new Error(`nvimrpc: ${method} timed out`));
		}, timeoutMs);
		conn.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
		sendJson(conn, { type: "request", id, method, params });
	});
}

function replyTo(conn: Connection, id: number, ok: boolean, result?: unknown, error?: string): void {
	sendJson(conn, ok ? { type: "reply", id, ok: true, result } : { type: "reply", id, ok: false, error });
}

function handleReply(conn: Connection, message: Record<string, unknown>): void {
	const id = typeof message.id === "number" ? message.id : undefined;
	const pending = id === undefined ? undefined : conn.pending.get(id);
	if (id === undefined || pending === undefined) return;
	conn.pending.delete(id);
	clearTimeout(pending.timer);
	if (message.ok === true) pending.resolve(message.result);
	else pending.reject(new Error(typeof message.error === "string" ? message.error : "nvimrpc: Neovim request failed"));
}

/** The structured half of a visual prompt, for the transcript's entry renderer. */
function promptData(params: { file?: unknown; start?: unknown; end?: unknown; text?: unknown; prompt?: unknown }): NvimPromptData {
	const file = typeof params.file === "string" ? params.file : "(unknown buffer)";
	const point = (value: unknown): { readonly line: number; readonly col: number } => {
		const at = value as { line?: unknown; col?: unknown } | undefined;
		return {
			line: typeof at?.line === "number" ? at.line : 0,
			col: typeof at?.col === "number" ? at.col : 0,
		};
	};
	return {
		file,
		start: point(params.start),
		end: point(params.end),
		selection: typeof params.text === "string" ? params.text : "",
		prompt: typeof params.prompt === "string" ? params.prompt : "",
	};
}

function promptText(params: { file?: unknown; start?: unknown; end?: unknown; text?: unknown; prompt?: unknown }): string {
	const file = typeof params.file === "string" ? params.file : "(unknown buffer)";
	const start = params.start as { line?: number; col?: number } | undefined;
	const end = params.end as { line?: number; col?: number } | undefined;
	const range =
		start !== undefined && end !== undefined
			? `${String(start.line)}:${String(start.col)}-${String(end.line)}:${String(end.col)}`
			: "?";
	const selected = typeof params.text === "string" ? params.text : "";
	const prompt = typeof params.prompt === "string" ? params.prompt : "";
	return (
		"[From Sawyer in Neovim] " + file + " (selection " + range + ")." +
		" Modify ONLY the selected range; edits outside it are rejected.\n" +
		"Selected text:\n```\n" + selected + "\n```\n" +
		"Prompt: " + prompt
	);
}

function clearPrompt(session: SessionId): void {
	const active = activePrompts.get(session);
	if (active === undefined) return;
	if (active.timer !== undefined) clearInterval(active.timer);
	activePrompts.delete(session);
}

function clearPromptsFor(conn: Connection, lockId: number | undefined, all: boolean): void {
	for (const [session, active] of [...activePrompts]) {
		if (active.connId !== conn.id) continue;
		if (all || active.lockId === lockId) clearPrompt(session);
	}
}

async function finishPrompt(active: ActivePrompt): Promise<void> {
	if (activePrompts.get(active.session) !== active) return;
	clearPrompt(active.session);
	const conn = connections.get(active.connId);
	if (conn !== undefined && !conn.closed) {
		try {
			await sendRequest(conn, "unlock", { lockId: active.lockId }, 5000);
		} catch {
			// Neovim may already be gone or cleared its locks.
		}
	}
}

async function answerFor(
	session: SessionId,
	runtime: { readonly value: ServerRuntime },
	ctx: Ctx<PiRoamPrincipal>,
	entries: number,
): Promise<{ state: "working" | "idle"; answers: { at: number }[] }> {
	return runtime.value.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		return (await control.answer({ entries }, root)) as { state: "working" | "idle"; answers: { at: number }[] };
	}, ctx);
}

async function pollPrompt(active: ActivePrompt, runtime: { readonly value: ServerRuntime }): Promise<void> {
	if (activePrompts.get(active.session) !== active) return;
	try {
		const answer = await answerFor(active.session, runtime, active.ctx, 10);
		if (answer.state === "working") active.seenWorking = true;
		const finished =
			answer.state === "idle" &&
			(active.seenWorking || answer.answers.some((one) => typeof one.at === "number" && one.at >= active.sentAt));
		if (finished || Date.now() - active.sentAt > PROMPT_TIMEOUT_MS) await finishPrompt(active);
	} catch {
		await finishPrompt(active);
	}
}

async function handlePrompt(
	conn: Connection,
	sessionId: SessionId,
	params: { file?: unknown; start?: unknown; end?: unknown; text?: unknown; prompt?: unknown },
	runtime: { readonly value: ServerRuntime },
): Promise<{ lockId: number }> {
	if (conn.instance === undefined) throw new Error("nvimrpc: Neovim has not said hello yet");
	if (typeof params.file !== "string" || params.file.length === 0) throw new Error("nvimrpc: prompt needs a file");
	if (params.start === undefined || params.end === undefined) throw new Error("nvimrpc: prompt needs a selection range");
	for (const active of activePrompts.values()) {
		if (active.connId === conn.id) {
			throw new Error("nvimrpc: this Neovim already has an active prompt; wait for it to finish or unlock first");
		}
	}
	if (activePrompts.has(sessionId) || promptingSessions.has(sessionId) || promptingConns.has(conn.id)) {
		throw new Error("nvimrpc: this Neovim or session already has an active Neovim prompt");
	}

	promptingSessions.add(sessionId);
	promptingConns.add(conn.id);
	let lockedId: number | undefined;
	try {
		const busy = await answerFor(sessionId, runtime, conn.ctx, 1);
		if (busy.state === "working") throw new Error("nvimrpc: this session is busy; wait for it to finish");
		const locked = await sendRequest<{ lockId: number }>(conn, "lock", {
			file: params.file,
			start: params.start,
			end: params.end,
			label: "selection prompt",
			owner: `prompt:${sessionId}`,
			constraint: true,
			ttl: Math.floor(PROMPT_TIMEOUT_MS / 1000),
		});
		lockedId = locked.lockId;
		await runtime.value.host.root(async (root) => {
			const control = await root.get(SessionControl, { session: sessionId });
			await control.send(
				{
					text: promptText(params),
					author: { kind: "plugin", plugin: nvimrpcPlugin.name, name: "Neovim" },
					entry: { kind: NvimPrompt.kind, data: promptData(params) },
					requestId: `nvimrpc:${randomUUID()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, conn.ctx);
		const active: ActivePrompt = {
			session: sessionId,
			connId: conn.id,
			bufferPath: params.file,
			lockId: lockedId,
			sentAt: Date.now(),
			ctx: conn.ctx,
			seenWorking: false,
		};
		activePrompts.set(sessionId, active);
		active.timer = setInterval(() => void pollPrompt(active, runtime), PROMPT_POLL_MS);
		return { lockId: lockedId };
	} catch (error) {
		if (lockedId !== undefined) {
			try {
				await sendRequest(conn, "unlock", { lockId: lockedId }, 5000);
			} catch {
				// ignore cleanup failure
			}
		}
		throw error;
	} finally {
		promptingSessions.delete(sessionId);
		promptingConns.delete(conn.id);
	}
}

async function handleClientRequest(
	conn: Connection,
	message: Record<string, unknown>,
	runtime: { readonly value: ServerRuntime },
): Promise<void> {
	const id = typeof message.id === "number" ? message.id : -1;
	const method = typeof message.method === "string" ? message.method : "";
	const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<
		string,
		unknown
	>;
	try {
		if (method === "prompt") {
			const session = bindings.get(conn.id);
			if (session === undefined) {
				throw new Error("nvimrpc: no Pi session is attached to this Neovim; ask an agent to attach first");
			}
			replyTo(conn, id, true, await handlePrompt(conn, session, params, runtime));
		} else if (method === "unlock") {
			const lockId = typeof params.lockId === "number" ? params.lockId : undefined;
			const all = params.all === true;
			if (lockId === undefined && !all) throw new Error("nvimrpc: unlock needs lockId or all");
			clearPromptsFor(conn, lockId, all);
			const result = await sendRequest<UnlockResult>(conn, "unlock", { lockId, all });
			replyTo(conn, id, true, result);
		} else {
			replyTo(conn, id, false, undefined, `nvimrpc: unknown method ${method}`);
		}
	} catch (error) {
		replyTo(conn, id, false, undefined, error instanceof Error ? error.message : String(error));
	}
}

function handleClientMessage(conn: Connection, raw: string, runtime: { readonly value: ServerRuntime }): void {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
	const message = parsed as Record<string, unknown>;
	if (message.type === "hello") {
		if (typeof message.instance === "string" && message.instance.length > 0) conn.instance = message.instance;
		sendBinding(conn);
	} else if (message.type === "reply") {
		handleReply(conn, message);
	} else if (message.type === "request") {
		void handleClientRequest(conn, message, runtime);
	}
}

function closeConnection(conn: Connection): void {
	if (conn.closed) return;
	conn.closed = true;
	connections.delete(conn.id);
	bindings.delete(conn.id);
	for (const pending of conn.pending.values()) {
		clearTimeout(pending.timer);
		pending.reject(new Error("nvimrpc: Neovim connection closed"));
	}
	conn.pending.clear();
	for (const [session, active] of [...activePrompts]) {
		if (active.connId === conn.id) clearPrompt(session);
	}
}

/** The target buffer for a call: explicit file/buf, or the session's active prompt buffer. */
function targetArgs(
	session: SessionId,
	conn: Connection,
	args: { file?: string; buf?: number },
): { file?: string; buf?: number } {
	const active = activePrompts.get(session);
	if (args.file === undefined && args.buf === undefined && active !== undefined && active.connId === conn.id) {
		return { file: active.bufferPath };
	}
	return { file: args.file, buf: args.buf };
}

/** The session's prompt lock when it belongs to this Neovim connection; Lua checks the target buffer. */
function constraintFor(session: SessionId, conn: Connection): number | undefined {
	const active = activePrompts.get(session);
	return active !== undefined && active.connId === conn.id ? active.lockId : undefined;
}

function admitOwnWorker({ session }: { readonly session: SessionId }, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker" && principal.session === session ? allow({}) : deny("nvimrpc: a session's own worker only"),
	);
}

export default defineFacet((host) => {
	serveToolSwitches(host, NvimrpcToolsKind, NVIM_SWITCHES, NvimrpcSwitches);

	contribute(host, nvimrpcPlugin.id("attach"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(Http, {
			hosts: TARGET_HOSTS,
			sockets: {
				[nvimrpcPlugin.route("attach")]: {
					public: true as const,
					handler: (socket, request, ctx) => {
						if (!authorized(request)) {
							socket.close(1008, "unauthorized");
							return;
						}
						const conn: Connection = { id: nextConnId++, socket, pending: new Map(), ctx, closed: false };
						connections.set(conn.id, conn);
						socket.on("message", (data, isBinary) => {
							if (isBinary === true) return;
							handleClientMessage(conn, typeof data === "string" ? data : String(data), runtime);
						});
						socket.once("close", () => closeConnection(conn));
						socket.on("error", () => closeConnection(conn));
					},
				},
			},
		});
	});

	host.serve(
		NvimTools,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				read: async (args): Promise<ReadResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					const target = targetArgs(session, conn, args);
					const result = await sendRequest<Omit<ReadResult, "instance">>(conn, "read", {
						...target,
						start: args.start,
						end: args.end,
					});
					return { ...result, instance: conn.instance ?? "?" };
				},
				write: async (args): Promise<WriteResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					const target = targetArgs(session, conn, args);
					const result = await sendRequest<Omit<WriteResult, "instance">>(conn, "write", {
						...target,
						content: args.content,
						constraint: constraintFor(session, conn),
					});
					return { ...result, instance: conn.instance ?? "?" };
				},
				edit: async (args): Promise<EditResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					const target = targetArgs(session, conn, args);
					const result = await sendRequest<Omit<EditResult, "instance">>(conn, "edit", {
						...target,
						edits: args.edits,
						constraint: constraintFor(session, conn),
					});
					return { ...result, instance: conn.instance ?? "?" };
				},
				save: async (args): Promise<SaveResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					const result = await sendRequest<Omit<SaveResult, "instance">>(
						conn,
						"save",
						targetArgs(session, conn, args),
					);
					return { ...result, instance: conn.instance ?? "?" };
				},
				info: async (args): Promise<InfoResult> => {
					const conns = args.instance === undefined ? openConnections() : [findConnection(args.instance, session)];
					const instances: InfoResult["instances"] = [];
					for (const conn of conns) {
						const result = await sendRequest<{ buffers: InfoResult["instances"][number]["buffers"] }>(
							conn,
							"info",
							{},
						);
						instances.push({ instance: conn.instance ?? "?", buffers: result.buffers });
					}
					return { instances };
				},
				lock: async (args): Promise<LockResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					const target = targetArgs(session, conn, args);
					const result = await sendRequest<{ lockId: number }>(conn, "lock", {
						...target,
						start: args.start,
						end: args.end,
						label: args.label,
						owner: `agent:${session}`,
						constraint: false,
						ttl: args.ttl,
					});
					return { lockId: result.lockId, instance: conn.instance ?? "?" };
				},
				unlock: async (args): Promise<UnlockResult> => {
					if (args.lockId === undefined && args.all !== true) {
						throw invalid("args", "nvimrpc: unlock needs lockId or all");
					}
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					clearPromptsFor(conn, args.lockId, args.all === true);
					return sendRequest<UnlockResult>(conn, "unlock", { lockId: args.lockId, all: args.all });
				},
				locks: async (args): Promise<LocksResult> => {
					const conn = findConnection(args.instance, session);
					autoBind(session, conn);
					return sendRequest<LocksResult>(conn, "locks", {});
				},
				attach: async (args): Promise<AttachResult> => {
					const conn = findConnection(args.instance, session);
					bindSession(session, conn);
					return { instance: conn.instance ?? "?", session };
				},
				detach: async (args): Promise<DetachResult> => {
					const conn = findConnection(args.instance, session);
					if (bindings.get(conn.id) !== session) {
						return { instance: conn.instance ?? "?", detached: false };
					}
					const active = activePrompts.get(session);
					if (active !== undefined && active.connId === conn.id) void finishPrompt(active);
					bindings.delete(conn.id);
					sendBinding(conn);
					return { instance: conn.instance ?? "?", detached: true };
				},
			};
		},
		{ admit: admitOwnWorker },
	);
});
