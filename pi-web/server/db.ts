import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDbPath, getStateDir, openSchedulerDb, type ScheduleRecord } from "../../dotfiles/pi/extensions/scheduler/store.ts";

export { getDbPath, getStateDir, type ScheduleRecord };

export interface SessionRecord {
	id: string;
	title: string;
	cwd: string;
	session_file: string;
	model: string | null;
	thinking_level: string | null;
	status: "idle" | "working" | "error";
	last_preview: string;
	created_at: number;
	updated_at: number;
}

export interface PushSubscriptionRecord {
	endpoint: string;
	p256dh: string;
	auth: string;
	user_agent: string;
	created_at: number;
}

export interface NotificationRecord {
	id: string;
	session_id: string | null;
	title: string;
	body: string;
	tag: string | null;
	created_at: number;
	sent_at: number | null;
}

export function openAppDb(): DatabaseSync {
	const db = openSchedulerDb();
	db.exec(`
		CREATE TABLE IF NOT EXISTS sessions (
			id TEXT PRIMARY KEY,
			title TEXT NOT NULL,
			cwd TEXT NOT NULL,
			session_file TEXT NOT NULL,
			model TEXT,
			thinking_level TEXT,
			status TEXT NOT NULL DEFAULT 'idle',
			last_preview TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);

		CREATE TABLE IF NOT EXISTS push_subscriptions (
			endpoint TEXT PRIMARY KEY,
			p256dh TEXT NOT NULL,
			auth TEXT NOT NULL,
			user_agent TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		);

		CREATE TABLE IF NOT EXISTS kv (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);
	`);
	return db;
}

export function getSessionsDir(): string {
	const dir = path.join(getStateDir(), "sessions");
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

export function createSessionRecord(db: DatabaseSync, opts: { title?: string; cwd: string }): SessionRecord {
	const id = `ses_${crypto.randomBytes(6).toString("hex")}`;
	const now = Date.now();
	const sessionFile = path.join(getSessionsDir(), `${id}.jsonl`);
	const title = (opts.title || "New chat").trim();
	const rec: SessionRecord = {
		id,
		title,
		cwd: opts.cwd,
		session_file: sessionFile,
		model: null,
		thinking_level: null,
		status: "idle",
		last_preview: "",
		created_at: now,
		updated_at: now,
	};
	db.prepare(
		`INSERT INTO sessions (id, title, cwd, session_file, model, thinking_level, status, last_preview, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(rec.id, rec.title, rec.cwd, rec.session_file, rec.model, rec.thinking_level, rec.status, rec.last_preview, rec.created_at, rec.updated_at);
	return rec;
}

export function listSessions(db: DatabaseSync): SessionRecord[] {
	return db.prepare("SELECT * FROM sessions ORDER BY updated_at DESC").all() as unknown as SessionRecord[];
}

export function getSession(db: DatabaseSync, id: string): SessionRecord | undefined {
	return db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as unknown as SessionRecord | undefined;
}

export function updateSession(
	db: DatabaseSync,
	id: string,
	patch: Partial<Pick<SessionRecord, "title" | "model" | "thinking_level" | "status" | "last_preview" | "updated_at">>,
): void {
	const fields: string[] = [];
	const values: unknown[] = [];
	for (const [k, v] of Object.entries(patch)) {
		if (v !== undefined) {
			fields.push(`${k} = ?`);
			values.push(v);
		}
	}
	if (fields.length === 0) return;
	values.push(id);
	db.prepare(`UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`).run(...(values as never[]));
}

export function deleteSession(db: DatabaseSync, id: string): void {
	db.prepare("UPDATE schedules SET enabled = 0 WHERE session_id = ?").run(id);
	db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
}

export function getKv(db: DatabaseSync, key: string): string | undefined {
	const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
	return row?.value;
}

export function setKv(db: DatabaseSync, key: string, value: string): void {
	db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
