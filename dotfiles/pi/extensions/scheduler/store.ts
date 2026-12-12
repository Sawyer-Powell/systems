import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function getStateDir(): string {
	return process.env.PI_WEB_STATE_DIR || path.join(os.homedir(), ".pi", "web");
}

export function getDbPath(): string {
	return path.join(getStateDir(), "state.sqlite");
}

export interface ScheduleRecord {
	id: string;
	session_id: string | null;
	session_file: string | null;
	cwd: string;
	kind: "once" | "cron";
	cron_expr: string | null;
	next_run_at: number;
	prompt: string;
	label: string;
	notify: number;
	enabled: number;
	last_run_at: number | null;
	run_count: number;
	created_at: number;
}

export function openSchedulerDb(): DatabaseSync {
	const dir = getStateDir();
	fs.mkdirSync(dir, { recursive: true });
	const db = new DatabaseSync(getDbPath());
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA busy_timeout = 5000;");
	db.exec(`
		CREATE TABLE IF NOT EXISTS schedules (
			id TEXT PRIMARY KEY,
			session_id TEXT,
			session_file TEXT,
			cwd TEXT NOT NULL,
			kind TEXT NOT NULL CHECK(kind IN ('once', 'cron')),
			cron_expr TEXT,
			next_run_at INTEGER NOT NULL,
			prompt TEXT NOT NULL,
			label TEXT NOT NULL,
			notify INTEGER NOT NULL DEFAULT 1,
			enabled INTEGER NOT NULL DEFAULT 1,
			last_run_at INTEGER,
			run_count INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);

		CREATE TABLE IF NOT EXISTS notifications (
			id TEXT PRIMARY KEY,
			session_id TEXT,
			title TEXT NOT NULL,
			body TEXT NOT NULL,
			tag TEXT,
			created_at INTEGER NOT NULL,
			sent_at INTEGER
		);
		CREATE INDEX IF NOT EXISTS idx_notifications_pending ON notifications(sent_at);
	`);
	return db;
}
