import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getSession, getStateDir, updateSession, type SessionRecord } from "./db.ts";
import type { PushService } from "./push.ts";

export type EventListener = (event: Record<string, unknown>) => void;

export interface ImageContent {
	type: "image";
	data: string;
	mimeType: string;
}

interface PendingRequest {
	resolve: (data: unknown) => void;
	reject: (err: Error) => void;
	timer: NodeJS.Timeout;
}

const IDLE_PARK_MS = Number(process.env.PI_WEB_IDLE_PARK_MS || 15 * 60 * 1000);
const PI_BIN = process.env.PI_WEB_PI_BIN || "pi";

function extractTextPreview(msg: unknown): string {
	if (!msg || typeof msg !== "object") return "";
	const m = msg as { content?: unknown };
	if (typeof m.content === "string") return m.content.trim().slice(0, 140);
	if (Array.isArray(m.content)) {
		const parts: string[] = [];
		for (const block of m.content) {
			if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
				const t = (block as { text?: string }).text;
				if (t) parts.push(t);
			}
		}
		return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 140);
	}
	return "";
}

export class PiRpcSession {
	public readonly id: string;
	private db: DatabaseSync;
	private push: PushService;
	private proc: ChildProcessWithoutNullStreams | null = null;
	private stdoutBuf = Buffer.alloc(0);
	private pending = new Map<string, PendingRequest>();
	private listeners = new Set<EventListener>();
	private idleTimer: NodeJS.Timeout | null = null;
	private isStreaming = false;
	private notifyOnSettle = false;
	private lastAssistantPreview = "";
	private lastActivityAt = Date.now();

	constructor(id: string, db: DatabaseSync, push: PushService) {
		this.id = id;
		this.db = db;
		this.push = push;
	}

	subscribe(listener: EventListener): () => void {
		this.listeners.add(listener);
		this.touch();
		return () => {
			this.listeners.delete(listener);
		};
	}

	hasActiveClients(): boolean {
		return this.listeners.size > 0;
	}

	/** True while the agent is mid-turn. */
	get busy(): boolean {
		return this.isStreaming;
	}

	isLive(): boolean {
		return this.proc !== null && !this.proc.killed;
	}

	private emit(event: Record<string, unknown>): void {
		for (const fn of this.listeners) {
			try {
				fn(event);
			} catch {
				// ignore broken SSE writer
			}
		}
	}

	private touch(): void {
		this.lastActivityAt = Date.now();
		if (this.idleTimer) clearTimeout(this.idleTimer);
		if (!this.isStreaming && this.proc) {
			this.idleTimer = setTimeout(() => {
				if (!this.isStreaming && this.listeners.size === 0) {
					this.park();
				}
			}, IDLE_PARK_MS);
		}
	}

	async ensureStarted(): Promise<void> {
		if (this.proc && !this.proc.killed) return;
		const rec = getSession(this.db, this.id);
		if (!rec) throw new Error(`Session ${this.id} not found`);

		const args = ["--mode", "rpc", "--session", rec.session_file];
		const child = spawn(PI_BIN, args, {
			cwd: rec.cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				PI_WEB_SESSION_ID: this.id,
				PI_WEB_STATE_DIR: getStateDir(),
			},
		});

		this.proc = child;
		this.stdoutBuf = Buffer.alloc(0);

		child.stdout.on("data", (chunk: Buffer) => {
			this.stdoutBuf = Buffer.concat([this.stdoutBuf, chunk]);
			let nlIdx = this.stdoutBuf.indexOf(0x0a);
			while (nlIdx !== -1) {
				let lineBuf = this.stdoutBuf.subarray(0, nlIdx);
				this.stdoutBuf = this.stdoutBuf.subarray(nlIdx + 1);
				if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
					lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
				}
				const line = lineBuf.toString("utf8").trim();
				if (line) this.handleLine(line);
				nlIdx = this.stdoutBuf.indexOf(0x0a);
			}
		});

		child.stderr.on("data", (chunk: Buffer) => {
			const msg = chunk.toString("utf8").trim();
			if (msg) console.error(`[pi:${this.id}] ${msg}`);
		});

		child.on("exit", (code, signal) => {
			this.proc = null;
			this.isStreaming = false;
			for (const [reqId, req] of this.pending) {
				clearTimeout(req.timer);
				req.reject(new Error(`Pi process exited (${code ?? signal})`));
				this.pending.delete(reqId);
			}
			const status = code === 0 || signal === "SIGTERM" ? "idle" : "error";
			updateSession(this.db, this.id, { status, updated_at: Date.now() });
			this.emit({ type: "session_status", status, live: false });
		});

		// Sync initial state from Pi
		try {
			const state = (await this.sendCommand({ type: "get_state" })) as {
				model?: { provider?: string; id?: string };
				thinkingLevel?: string;
			};
			const modelStr = state?.model?.provider && state?.model?.id ? `${state.model.provider}/${state.model.id}` : undefined;
			updateSession(this.db, this.id, {
				model: modelStr ?? rec.model,
				thinking_level: state?.thinkingLevel ?? rec.thinking_level,
			});
		} catch (err) {
			console.error(`[pi:${this.id}] initial get_state failed:`, err);
		}

		this.touch();
	}

	private handleLine(line: string): void {
		let record: Record<string, unknown>;
		try {
			record = JSON.parse(line);
		} catch {
			return;
		}

		if (record.type === "response") {
			const id = record.id as string | undefined;
			if (id && this.pending.has(id)) {
				const req = this.pending.get(id)!;
				this.pending.delete(id);
				clearTimeout(req.timer);
				if (record.success) {
					req.resolve(record.data);
				} else {
					req.reject(new Error(String(record.error || "Pi RPC command failed")));
				}
			}
			return;
		}

		// Handle extension UI requests gracefully in headless web mode
		if (record.type === "extension_ui_request") {
			const reqId = record.id as string | undefined;
			const method = record.method as string | undefined;
			if (reqId && method && ["select", "confirm", "input", "editor"].includes(method)) {
				this.writeRaw({ type: "extension_ui_response", id: reqId, cancelled: true });
			}
			this.emit(record);
			return;
		}

		// Track lifecycle & update DB
		if (record.type === "agent_start") {
			this.isStreaming = true;
			updateSession(this.db, this.id, { status: "working", updated_at: Date.now() });
			this.emit({ type: "session_status", status: "working", live: true });
		} else if (record.type === "message_end") {
			const msg = record.message as { role?: string } | undefined;
			if (msg?.role === "assistant") {
				const preview = extractTextPreview(msg);
				if (preview) {
					this.lastAssistantPreview = preview;
					updateSession(this.db, this.id, { last_preview: preview, updated_at: Date.now() });
				}
			}
		} else if (record.type === "agent_settled") {
			this.isStreaming = false;
			updateSession(this.db, this.id, { status: "idle", updated_at: Date.now() });
			this.emit({ type: "session_status", status: "idle", live: true });

			const shouldNotify = this.notifyOnSettle || !this.hasActiveClients();
			this.notifyOnSettle = false;
			if (shouldNotify && !record.aborted) {
				const rec = getSession(this.db, this.id);
				console.log(`[push] notifying settled session ${this.id} (clients=${this.listeners.size})`);
				void this.push.sendToAll({
					title: rec?.title || "Pi Agent",
					body: this.lastAssistantPreview || "Finished responding.",
					sessionId: this.id,
				});
			}
			this.touch();
		}

		this.emit(record);
	}

	private writeRaw(payload: Record<string, unknown>): void {
		if (!this.proc || !this.proc.stdin.writable) {
			throw new Error("Pi process stdin is not writable");
		}
		this.proc.stdin.write(JSON.stringify(payload) + "\n");
	}

	async sendCommand(cmd: Record<string, unknown>, timeoutMs = 30000): Promise<unknown> {
		await this.ensureStarted();
		const id = `req_${crypto.randomBytes(6).toString("hex")}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Pi RPC command ${String(cmd.type)} timed out`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			try {
				this.writeRaw({ ...cmd, id });
			} catch (err) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(err as Error);
			}
		});
	}

	async prompt(message: string, opts?: { streamingBehavior?: "steer" | "followUp"; notifyOnSettle?: boolean; images?: ImageContent[] }): Promise<unknown> {
		await this.ensureStarted();
		if (opts?.notifyOnSettle) this.notifyOnSettle = true;

		// Auto-title untitled sessions from first user prompt
		const rec = getSession(this.db, this.id);
		if (rec && (rec.title === "New chat" || !rec.title)) {
			const autoTitle = message.replace(/\s+/g, " ").trim().slice(0, 48);
			if (autoTitle) {
				updateSession(this.db, this.id, { title: autoTitle, updated_at: Date.now() });
				this.emit({ type: "session_renamed", title: autoTitle });
			}
		}

		const payload: Record<string, unknown> = { type: "prompt", message };
		if (opts?.images?.length) {
			payload.images = opts.images;
		}
		if (this.isStreaming) {
			payload.streamingBehavior = opts?.streamingBehavior || "steer";
		}
		return this.sendCommand(payload);
	}

	async abort(): Promise<void> {
		if (!this.proc) return;
		await this.sendCommand({ type: "abort" }, 15000);
	}

	async getMessages(): Promise<unknown[]> {
		const data = (await this.sendCommand({ type: "get_messages" })) as { messages?: unknown[] };
		return data?.messages || [];
	}

	async getState(): Promise<Record<string, unknown>> {
		return (await this.sendCommand({ type: "get_state" })) as Record<string, unknown>;
	}

	async getAvailableModels(): Promise<unknown[]> {
		const data = (await this.sendCommand({ type: "get_available_models" })) as { models?: unknown[] };
		return data?.models || [];
	}

	async setModel(provider: string, modelId: string): Promise<unknown> {
		const res = await this.sendCommand({ type: "set_model", provider, modelId });
		updateSession(this.db, this.id, { model: `${provider}/${modelId}`, updated_at: Date.now() });
		return res;
	}

	park(): void {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		if (this.proc) {
			try {
				this.proc.stdin.end();
			} catch {
				// ignore
			}
			const p = this.proc;
			setTimeout(() => {
				if (!p.killed) p.kill("SIGTERM");
			}, 3000);
			this.proc = null;
		}
	}
}

export class SessionManager {
	private db: DatabaseSync;
	private push: PushService;
	private sessions = new Map<string, PiRpcSession>();

	constructor(db: DatabaseSync, push: PushService) {
		this.db = db;
		this.push = push;
	}

	getOrCreate(id: string): PiRpcSession {
		let s = this.sessions.get(id);
		if (!s) {
			s = new PiRpcSession(id, this.db, this.push);
			this.sessions.set(id, s);
		}
		return s;
	}

	async wakeSession(id: string, prompt: string, notify: boolean): Promise<void> {
		const rec = getSession(this.db, id);
		if (!rec) throw new Error(`Cannot wake missing session ${id}`);
		const rpc = this.getOrCreate(id);
		await rpc.prompt(prompt, { streamingBehavior: "followUp", notifyOnSettle: notify });
	}

	remove(id: string): void {
		const s = this.sessions.get(id);
		if (s) {
			s.park();
			this.sessions.delete(id);
		}
	}

	anyBusy(): boolean {
		for (const s of this.sessions.values()) if (s.busy) return true;
		return false;
	}

	shutdownAll(): void {
		for (const s of this.sessions.values()) {
			s.park();
		}
		this.sessions.clear();
	}
}
