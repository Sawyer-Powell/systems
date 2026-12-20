import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nextCronRun } from "../../dotfiles/pi/extensions/scheduler/cron.ts";
import {
	createSessionRecord,
	deleteSession,
	getSession,
	listSessions,
	openAppDb,
	updateSession,
	type ScheduleRecord,
} from "./db.ts";
import { PushService } from "./push.ts";
import { SessionManager, type ImageContent } from "./rpc.ts";
import { SchedulerLoop } from "./scheduler.ts";
import { WebSocketServer } from "ws";
import { checkRequest, STATIC_SECURITY_HEADERS } from "./security.ts";
import { handleVoiceConnection, shutdownVoiceCalls } from "./voice.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = process.env.PI_WEB_STATIC_DIR || path.resolve(__dirname, "..", "web", "dist");
const VOICE_DIR = path.resolve(__dirname, "..", "voice");
const VOICE_CSP = STATIC_SECURITY_HEADERS["Content-Security-Policy"]!.replace("connect-src 'self'", "connect-src 'self' ws: wss:");
const HOST = process.env.PI_WEB_HOST || "127.0.0.1";
const PORT = Number(process.env.PI_WEB_PORT || 3080);
const DEFAULT_CWD = process.env.PI_WEB_DEFAULT_CWD || os.homedir();
// Extra Host names accepted beyond loopback/tailnet (comma separated, `*.example.com` allowed).
const ALLOWED_HOSTS = (process.env.PI_WEB_ALLOWED_HOSTS || "").split(",").map((h) => h.trim()).filter(Boolean);
// On SIGTERM, wait this long for in-flight agent turns to finish before parking sessions.
const DRAIN_MS = Number(process.env.PI_WEB_DRAIN_MS || 45_000);
let shuttingDown = false;

const db = openAppDb();
const push = new PushService(db);
const sessions = new SessionManager(db, push);
const scheduler = new SchedulerLoop(db, sessions, push);
scheduler.start(2000);

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const data = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(data),
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	});
	res.end(data);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buf.length;
		if (size > maxBytes) throw new Error("Request body too large");
		chunks.push(buf);
	}
	if (chunks.length === 0) return {};
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function validateImages(raw: unknown): { ok: true; images: ImageContent[] } | { ok: false; error: string } {
	if (raw === undefined || raw === null) return { ok: true, images: [] };
	if (!Array.isArray(raw)) return { ok: false, error: "images must be an array" };
	if (raw.length > MAX_IMAGES) return { ok: false, error: `Max ${MAX_IMAGES} images per message` };
	const images: ImageContent[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") return { ok: false, error: "Invalid image entry" };
		const { data, mimeType } = item as { data?: unknown; mimeType?: unknown };
		if (typeof data !== "string" || !data) return { ok: false, error: "Image data is required" };
		if (typeof mimeType !== "string" || !ALLOWED_IMAGE_TYPES.has(mimeType)) {
			return { ok: false, error: `Unsupported image type: ${String(mimeType)}` };
		}
		const b64 = data.startsWith("data:") ? data.split(",", 2)[1] : data;
		if (!b64) return { ok: false, error: "Image data is required" };
		const buf = Buffer.from(b64, "base64");
		if (buf.length === 0) return { ok: false, error: "Empty image data" };
		if (buf.length > MAX_IMAGE_BYTES) return { ok: false, error: "Image too large (max 10 MB)" };
		const head = buf.subarray(0, 12);
		const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
		const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
		const isGif = head.subarray(0, 6).toString("ascii") === "GIF87a" || head.subarray(0, 6).toString("ascii") === "GIF89a";
		const isWebp = head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WEBP";
		const matches =
			(mimeType === "image/png" && isPng) ||
			(mimeType === "image/jpeg" && isJpeg) ||
			(mimeType === "image/gif" && isGif) ||
			(mimeType === "image/webp" && isWebp);
		if (!matches) return { ok: false, error: "Image data does not match its declared type" };
		images.push({ type: "image", data: b64, mimeType });
	}
	return { ok: true, images };
}

function serveStatic(reqPath: string, res: ServerResponse): boolean {
	if (!fs.existsSync(WEB_DIST_DIR)) return false;
	const clean = reqPath === "/" ? "/index.html" : reqPath;
	const resolved = path.resolve(WEB_DIST_DIR, "." + clean);
	if (!resolved.startsWith(WEB_DIST_DIR)) return false;

	let filePath = resolved;
	if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
		filePath = path.join(WEB_DIST_DIR, "index.html");
		if (!fs.existsSync(filePath)) return false;
	}

	const ext = path.extname(filePath).toLowerCase();
	const contentType = MIME[ext] || "application/octet-stream";
	const headers: Record<string, string> = { "Content-Type": contentType, ...STATIC_SECURITY_HEADERS };
	if (path.basename(filePath) === "sw.js") {
		headers["Cache-Control"] = "no-cache";
		headers["Service-Worker-Allowed"] = "/";
	} else if (reqPath.startsWith("/assets/")) {
		headers["Cache-Control"] = "public, max-age=31536000, immutable";
	} else {
		headers["Cache-Control"] = "no-cache";
	}

	res.writeHead(200, headers);
	fs.createReadStream(filePath).pipe(res);
	return true;
}

const VOICE_MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
};

function serveVoiceAsset(pathname: string, res: ServerResponse): boolean {
	let rel = pathname === "/voice" || pathname === "/voice/" ? "index.html" : pathname.slice("/voice/".length);
	if (!rel || rel.includes("/") || rel.includes("..") || rel.includes("\\")) return false;
	let filePath = path.resolve(VOICE_DIR, rel);
	if (!filePath.startsWith(VOICE_DIR + path.sep)) return false;
	if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
		// Support /voice/some/route client-side page loads by returning the app shell.
		if (rel.includes(".")) return false;
		rel = "index.html";
		filePath = path.resolve(VOICE_DIR, rel);
	}
	const ext = path.extname(filePath);
	const body = fs.readFileSync(filePath);
	res.writeHead(200, {
		"Content-Type": VOICE_MIME[ext] || "application/octet-stream",
		"Content-Length": body.byteLength,
		"Cache-Control": "no-store",
		...STATIC_SECURITY_HEADERS,
		"Content-Security-Policy": VOICE_CSP,
	});
	res.end(body);
	return true;
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	const method = req.method || "GET";
	const p = url.pathname;

	// Health
	if (method === "GET" && p === "/api/health") {
		sendJson(res, 200, { ok: true, subscriptions: push.subscriptionCount(), defaultCwd: DEFAULT_CWD });
		return;
	}

	// Sessions list / create
	if (method === "GET" && p === "/api/sessions") {
		const rows = listSessions(db).map((s) => ({
			...s,
			live: sessions.getOrCreate(s.id).isLive(),
		}));
		sendJson(res, 200, { sessions: rows });
		return;
	}

	if (method === "POST" && p === "/api/sessions") {
		const body = await readJsonBody(req);
		const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : DEFAULT_CWD;
		const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "New chat";
		const rec = createSessionRecord(db, { title, cwd });
		sendJson(res, 201, { session: rec });
		return;
	}

	// Session-specific routes
	const sessionMatch = p.match(/^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/);
	if (sessionMatch) {
		const sessionId = decodeURIComponent(sessionMatch[1]);
		const sub = sessionMatch[2];
		const rec = getSession(db, sessionId);
		if (!rec) {
			sendJson(res, 404, { error: "Session not found" });
			return;
		}

		if (!sub && method === "GET") {
			const rpc = sessions.getOrCreate(sessionId);
			let messages: unknown[] = [];
			let state: Record<string, unknown> = {};
			try {
				[messages, state] = await Promise.all([rpc.getMessages(), rpc.getState()]);
			} catch (err) {
				console.error(`[api] load session ${sessionId} failed:`, err);
			}
			sendJson(res, 200, { session: getSession(db, sessionId) || rec, messages, state });
			return;
		}

		if (!sub && method === "PATCH") {
			const body = await readJsonBody(req);
			if (typeof body.title === "string" && body.title.trim()) {
				updateSession(db, sessionId, { title: body.title.trim(), updated_at: Date.now() });
			}
			sendJson(res, 200, { session: getSession(db, sessionId) });
			return;
		}

		if (!sub && method === "DELETE") {
			sessions.remove(sessionId);
			deleteSession(db, sessionId);
			sendJson(res, 200, { ok: true });
			return;
		}

		if (sub === "prompt" && method === "POST") {
			const body = await readJsonBody(req, 32 * 1024 * 1024);
			const message = typeof body.message === "string" ? body.message.trim() : "";
			const imagesResult = validateImages(body.images);
			if (!imagesResult.ok) {
				sendJson(res, 400, { error: imagesResult.error });
				return;
			}
			if (!message && imagesResult.images.length === 0) {
				sendJson(res, 400, { error: "Message or images are required" });
				return;
			}
			const streamingBehavior = body.streamingBehavior === "followUp" ? "followUp" : "steer";
			const rpc = sessions.getOrCreate(sessionId);
			const data = await rpc.prompt(message, { streamingBehavior, images: imagesResult.images });
			sendJson(res, 200, { ok: true, data });
			return;
		}

		if (sub === "abort" && method === "POST") {
			const rpc = sessions.getOrCreate(sessionId);
			await rpc.abort();
			sendJson(res, 200, { ok: true });
			return;
		}

		if (sub === "clear-queue" && method === "POST") {
			const rpc = sessions.getOrCreate(sessionId);
			const data = await rpc.sendCommand({ type: "clear_queue" });
			sendJson(res, 200, { ok: true, data });
			return;
		}

		if (sub === "models" && method === "GET") {
			const rpc = sessions.getOrCreate(sessionId);
			const models = await rpc.getAvailableModels();
			sendJson(res, 200, { models });
			return;
		}

		if (sub === "model" && method === "POST") {
			const body = await readJsonBody(req);
			const provider = String(body.provider || "");
			const modelId = String(body.modelId || "");
			if (!provider || !modelId) {
				sendJson(res, 400, { error: "provider and modelId required" });
				return;
			}
			const rpc = sessions.getOrCreate(sessionId);
			const data = await rpc.setModel(provider, modelId);
			sendJson(res, 200, { ok: true, data });
			return;
		}

		if (sub === "events" && method === "GET") {
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
				"X-Accel-Buffering": "no",
			});
			res.write(`data: ${JSON.stringify({ type: "connected", sessionId })}\n\n`);

			const rpc = sessions.getOrCreate(sessionId);
			const unsub = rpc.subscribe((evt) => {
				res.write(`data: ${JSON.stringify(evt)}\n\n`);
			});
			const heartbeat = setInterval(() => {
				res.write(": ping\n\n");
			}, 25000);

			req.on("close", () => {
				clearInterval(heartbeat);
				unsub();
			});
			return;
		}
	}

	// Schedules
	if (method === "GET" && p === "/api/schedules") {
		const includeDisabled = url.searchParams.get("all") === "1";
		const rows = (
			includeDisabled
				? db.prepare("SELECT * FROM schedules ORDER BY enabled DESC, next_run_at ASC LIMIT 100").all()
				: db.prepare("SELECT * FROM schedules WHERE enabled = 1 ORDER BY next_run_at ASC").all()
		) as unknown as ScheduleRecord[];
		sendJson(res, 200, { schedules: rows });
		return;
	}

	if (method === "POST" && p === "/api/schedules") {
		const body = await readJsonBody(req);
		const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
		if (!prompt) {
			sendJson(res, 400, { error: "prompt is required" });
			return;
		}
		const kind = body.kind === "cron" ? "cron" : "once";
		const now = Date.now();
		let nextRunAt: number;
		let cronExpr: string | null = null;

		if (kind === "cron") {
			cronExpr = typeof body.cron_expr === "string" ? body.cron_expr.trim() : "";
			if (!cronExpr) {
				sendJson(res, 400, { error: "cron_expr is required for cron schedules" });
				return;
			}
			nextRunAt = nextCronRun(cronExpr, now);
		} else {
			if (typeof body.run_at === "string" && body.run_at) {
				nextRunAt = Date.parse(body.run_at);
			} else if (typeof body.delay_seconds === "number") {
				nextRunAt = now + Math.max(5, body.delay_seconds) * 1000;
			} else {
				sendJson(res, 400, { error: "Provide delay_seconds or run_at" });
				return;
			}
			if (!Number.isFinite(nextRunAt)) {
				sendJson(res, 400, { error: "Invalid run_at timestamp" });
				return;
			}
		}

		const id = `sch_${crypto.randomBytes(6).toString("hex")}`;
		const sessionId = typeof body.session_id === "string" && body.session_id ? body.session_id : null;
		const sessionRec = sessionId ? getSession(db, sessionId) : undefined;
		const label = (typeof body.label === "string" && body.label.trim() ? body.label.trim() : prompt.slice(0, 48)).trim();
		const notify = body.notify === false ? 0 : 1;

		db.prepare(
			`INSERT INTO schedules (id, session_id, session_file, cwd, kind, cron_expr, next_run_at, prompt, label, notify, enabled, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
		).run(
			id,
			sessionRec?.id ?? null,
			sessionRec?.session_file ?? null,
			sessionRec?.cwd ?? DEFAULT_CWD,
			kind,
			cronExpr,
			nextRunAt,
			prompt,
			label,
			notify,
			now,
		);

		const created = db.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
		sendJson(res, 201, { schedule: created });
		return;
	}

	const schedDelete = p.match(/^\/api\/schedules\/([^/]+)$/);
	if (schedDelete && method === "DELETE") {
		const id = decodeURIComponent(schedDelete[1]);
		db.prepare("UPDATE schedules SET enabled = 0 WHERE id = ?").run(id);
		sendJson(res, 200, { ok: true });
		return;
	}

	// Web Push
	if (method === "GET" && p === "/api/push/vapid-key") {
		sendJson(res, 200, { publicKey: push.publicKey, subscriptions: push.subscriptionCount() });
		return;
	}

	if (method === "POST" && p === "/api/push/subscribe") {
		const body = await readJsonBody(req);
		push.saveSubscription(
			body as { endpoint: string; keys?: { p256dh?: string; auth?: string } },
			String(req.headers["user-agent"] || ""),
		);
		sendJson(res, 200, { ok: true, subscriptions: push.subscriptionCount() });
		return;
	}

	if (method === "DELETE" && p === "/api/push/subscribe") {
		const body = await readJsonBody(req);
		if (typeof body.endpoint === "string") push.removeSubscription(body.endpoint);
		sendJson(res, 200, { ok: true, subscriptions: push.subscriptionCount() });
		return;
	}

	if (method === "POST" && p === "/api/push/test") {
		const result = await push.sendToAll({
			title: "Pi Agent",
			body: "Push notifications are working on this device!",
			tag: "pi-test",
		});
		sendJson(res, 200, { ok: true, ...result });
		return;
	}

	sendJson(res, 404, { error: "Not found" });
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url || "/", "http://localhost");
	try {
		const isApi = url.pathname.startsWith("/api/");
		const verdict = checkRequest(req, ALLOWED_HOSTS, isApi);
		if (!verdict.ok) {
			sendJson(res, verdict.status, { error: verdict.error });
			return;
		}
		if (shuttingDown && isApi && req.method !== "GET") {
			sendJson(res, 503, { error: "Server is restarting" });
			return;
		}
		if (isApi) {
			await handleApi(req, res, url);
			return;
		}
		if (url.pathname === "/voice" || url.pathname.startsWith("/voice/")) {
			if (serveVoiceAsset(url.pathname, res)) return;
		}
		if (serveStatic(url.pathname, res)) return;
		sendJson(res, 404, { error: "Frontend not built yet. Run pnpm build in pi-web/web." });
	} catch (err) {
		console.error("[http] error:", err);
		if (!res.headersSent) {
			sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal server error" });
		}
	}
});

const voiceWss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
	const url = new URL(req.url || "/", "http://localhost");
	if (url.pathname !== "/api/voice/ws") {
		socket.destroy();
		return;
	}
	const verdict = checkRequest(req, ALLOWED_HOSTS, true);
	if (!verdict.ok) {
		socket.write(`HTTP/1.1 ${verdict.status} ${verdict.error}\r\nConnection: close\r\n\r\n`);
		socket.destroy();
		return;
	}
	voiceWss.handleUpgrade(req, socket, head, (ws) => {
		handleVoiceConnection(ws, { db, sessions, defaultCwd: DEFAULT_CWD });
	});
});

server.listen(PORT, HOST, () => {
	console.log(`[pi-web] listening on http://${HOST}:${PORT}`);
	console.log(`[pi-web] static dir: ${WEB_DIST_DIR}`);
});

async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log("[pi-web] shutting down...");
	scheduler.stop();
	shutdownVoiceCalls();
	// Let in-flight agent turns finish (up to DRAIN_MS) instead of killing them mid-run.
	const deadline = Date.now() + DRAIN_MS;
	while (sessions.anyBusy() && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	if (sessions.anyBusy()) console.warn("[pi-web] drain timed out; parking busy sessions");
	sessions.shutdownAll();
	server.close();
	setTimeout(() => process.exit(0), 500);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
