/**
 * Shared Pi Scheduler & Push Notification extension.
 *
 * Gives any Pi agent (terminal TUI, subagent, or pi-web) durable tools to:
 * - schedule_wakeup: schedule a one-shot timer/wakeup for itself
 * - schedule_cron: schedule a recurring 5-field cron job
 * - list_schedules: inspect active schedules
 * - cancel_schedule: cancel a scheduled job
 * - notify_user: send an immediate push notification to the user's devices
 *
 * Backed by the shared SQLite database at ~/.pi/web/state.sqlite (or PI_WEB_STATE_DIR).
 * When the pi-web daemon is running, it wakes the target Pi session automatically
 * when a schedule fires and delivers Web Push notifications to subscribed iPhones/browsers.
 */
import crypto from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { nextCronRun } from "./cron.ts";
import { openSchedulerDb, type ScheduleRecord } from "./store.ts";

type ToolResult = { content: { type: "text"; text: string }[]; details: undefined };
const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }], details: undefined });

function fmtTime(ms: number): string {
	return new Date(ms).toLocaleString("en-US", {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		second: "2-digit",
	});
}

export default function (pi: ExtensionAPI) {
	let sessionFile: string | null = null;
	let sessionId: string | null = process.env.PI_WEB_SESSION_ID || null;
	let cwd = process.cwd();

	pi.on("session_start", (_event, ctx) => {
		cwd = ctx?.cwd || process.cwd();
		const mgr = ctx?.sessionManager as { getSessionFile?: () => string | undefined; getSessionId?: () => string | undefined } | undefined;
		sessionFile = mgr?.getSessionFile?.() ?? sessionFile;
		if (!sessionId) {
			sessionId = mgr?.getSessionId?.() ?? null;
		}
	});

	pi.registerTool({
		name: "schedule_wakeup",
		label: "Schedule Wakeup",
		description:
			"Schedule a one-shot future wakeup for this agent session. Provide either `delay_seconds` (relative) or `run_at` (ISO-8601 timestamp). " +
			"When the timer fires, pi-web automatically wakes this session with `prompt` and (by default) sends a push notification when done.",
		parameters: Type.Object({
			prompt: Type.String({ description: "Instruction/prompt to deliver when waking up." }),
			delay_seconds: Type.Optional(Type.Number({ description: "Seconds from now to wake up (minimum 5)." })),
			run_at: Type.Optional(Type.String({ description: "ISO-8601 timestamp to wake up at (e.g. 2026-12-14T09:00:00-08:00)." })),
			label: Type.Optional(Type.String({ description: "Short human-readable label for this wakeup." })),
			notify: Type.Optional(Type.Boolean({ description: "Send a push notification to the user when the wakeup completes (default true)." })),
		}),
		async execute(_id, params) {
			const now = Date.now();
			let nextRunAt: number;
			if (params.run_at) {
				nextRunAt = Date.parse(params.run_at);
				if (!Number.isFinite(nextRunAt)) throw new Error(`Invalid run_at timestamp: ${params.run_at}`);
				if (nextRunAt < now + 1000) throw new Error("run_at must be in the future.");
			} else if (typeof params.delay_seconds === "number") {
				if (!Number.isFinite(params.delay_seconds) || params.delay_seconds < 5) {
					throw new Error("delay_seconds must be at least 5.");
				}
				nextRunAt = now + Math.round(params.delay_seconds * 1000);
			} else {
				throw new Error("Provide either delay_seconds or run_at.");
			}

			const id = `sch_${crypto.randomBytes(6).toString("hex")}`;
			const label = (params.label || params.prompt.slice(0, 48)).trim();
			const notify = params.notify === false ? 0 : 1;

			const db = openSchedulerDb();
			try {
				db.prepare(
					`INSERT INTO schedules (id, session_id, session_file, cwd, kind, cron_expr, next_run_at, prompt, label, notify, enabled, created_at)
					 VALUES (?, ?, ?, ?, 'once', NULL, ?, ?, ?, ?, 1, ?)`,
				).run(id, sessionId, sessionFile, cwd, nextRunAt, params.prompt, label, notify, now);
			} finally {
				db.close();
			}

			return text(`Scheduled one-shot wakeup ${id} ("${label}") for ${fmtTime(nextRunAt)} (${new Date(nextRunAt).toISOString()}).`);
		},
	});

	pi.registerTool({
		name: "schedule_cron",
		label: "Schedule Cron",
		description:
			"Schedule a recurring job using a standard 5-field cron expression (minute hour day-of-month month day-of-week, in local time). " +
			"Examples: '0 9 * * *' (daily 9am), '*/30 * * * *' (every 30m), '0 9 * * 1-5' (weekdays 9am).",
		parameters: Type.Object({
			cron: Type.String({ description: "5-field cron expression (min hour dom month dow)." }),
			prompt: Type.String({ description: "Instruction/prompt to run on each trigger." }),
			label: Type.Optional(Type.String({ description: "Short human-readable label for this recurring job." })),
			notify: Type.Optional(Type.Boolean({ description: "Send a push notification when each run finishes (default true)." })),
		}),
		async execute(_id, params) {
			const now = Date.now();
			const nextRunAt = nextCronRun(params.cron, now);
			const id = `sch_${crypto.randomBytes(6).toString("hex")}`;
			const label = (params.label || params.prompt.slice(0, 48)).trim();
			const notify = params.notify === false ? 0 : 1;

			const db = openSchedulerDb();
			try {
				db.prepare(
					`INSERT INTO schedules (id, session_id, session_file, cwd, kind, cron_expr, next_run_at, prompt, label, notify, enabled, created_at)
					 VALUES (?, ?, ?, ?, 'cron', ?, ?, ?, ?, ?, 1, ?)`,
				).run(id, sessionId, sessionFile, cwd, params.cron.trim(), nextRunAt, params.prompt, label, notify, now);
			} finally {
				db.close();
			}

			return text(`Scheduled recurring cron ${id} ("${label}", "${params.cron.trim()}"). Next run: ${fmtTime(nextRunAt)}.`);
		},
	});

	pi.registerTool({
		name: "list_schedules",
		label: "List Schedules",
		description: "List active scheduled wakeups and cron jobs.",
		parameters: Type.Object({
			all: Type.Optional(Type.Boolean({ description: "If true, list schedules across all sessions (default: only this session)." })),
		}),
		async execute(_id, params) {
			const db = openSchedulerDb();
			try {
				const rows = (
					params.all || !sessionId
						? db.prepare("SELECT * FROM schedules WHERE enabled = 1 ORDER BY next_run_at ASC").all()
						: db.prepare("SELECT * FROM schedules WHERE enabled = 1 AND session_id = ? ORDER BY next_run_at ASC").all(sessionId)
				) as unknown as ScheduleRecord[];

				if (rows.length === 0) return text("No active schedules.");
				const lines = rows.map((r) => {
					const kindStr = r.kind === "cron" ? `cron "${r.cron_expr}"` : "once";
					return `- ${r.id} | ${r.label} | ${kindStr} | next: ${fmtTime(r.next_run_at)} | runs: ${r.run_count}`;
				});
				return text(lines.join("\n"));
			} finally {
				db.close();
			}
		},
	});

	pi.registerTool({
		name: "cancel_schedule",
		label: "Cancel Schedule",
		description: "Cancel an active scheduled wakeup or cron job by ID.",
		parameters: Type.Object({
			id: Type.String({ description: "Schedule ID (e.g. sch_...)." }),
		}),
		async execute(_id, params) {
			const db = openSchedulerDb();
			try {
				const res = db.prepare("UPDATE schedules SET enabled = 0 WHERE id = ? AND enabled = 1").run(params.id);
				if (res.changes === 0) return text(`No active schedule found with id ${params.id}.`);
				return text(`Cancelled schedule ${params.id}.`);
			} finally {
				db.close();
			}
		},
	});

	pi.registerTool({
		name: "notify_user",
		label: "Notify User",
		description:
			"Send an immediate push notification to the user's subscribed devices (e.g. iPhone PWA). " +
			"Use this when you have an important update, alert, or question that shouldn't wait.",
		parameters: Type.Object({
			title: Type.String({ description: "Short notification title." }),
			body: Type.String({ description: "Notification message body." }),
			tag: Type.Optional(Type.String({ description: "Optional tag to replace earlier notifications with the same tag." })),
		}),
		async execute(_id, params) {
			const id = `ntf_${crypto.randomBytes(6).toString("hex")}`;
			const db = openSchedulerDb();
			try {
				db.prepare(
					`INSERT INTO notifications (id, session_id, title, body, tag, created_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
				).run(id, sessionId, params.title.slice(0, 120), params.body.slice(0, 500), params.tag ?? null, Date.now());
			} finally {
				db.close();
			}
			return text(`Queued push notification ${id}: "${params.title}".`);
		},
	});
}
