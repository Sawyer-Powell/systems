import type { DatabaseSync } from "node:sqlite";
import { nextCronRun } from "../../dotfiles/pi/extensions/scheduler/cron.ts";
import { createSessionRecord, getSession, type ScheduleRecord } from "./db.ts";
import type { PushService } from "./push.ts";
import type { SessionManager } from "./rpc.ts";

export class SchedulerLoop {
	private db: DatabaseSync;
	private sessions: SessionManager;
	private push: PushService;
	private timer: NodeJS.Timeout | null = null;
	private running = false;

	constructor(db: DatabaseSync, sessions: SessionManager, push: PushService) {
		this.db = db;
		this.sessions = sessions;
		this.push = push;
	}

	start(intervalMs = 2000): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			void this.tick();
		}, intervalMs);
		void this.tick();
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	async tick(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			await this.push.drainQueuedNotifications();
			await this.fireDueSchedules();
		} catch (err) {
			console.error("[scheduler] tick error:", err);
		} finally {
			this.running = false;
		}
	}

	private async fireDueSchedules(): Promise<void> {
		const now = Date.now();
		const due = this.db
			.prepare("SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 10")
			.all(now) as unknown as ScheduleRecord[];

		for (const job of due) {
			// Advance or disable BEFORE launching so we never double-fire
			if (job.kind === "cron" && job.cron_expr) {
				try {
					const nextAt = nextCronRun(job.cron_expr, now);
					this.db
						.prepare("UPDATE schedules SET last_run_at = ?, run_count = run_count + 1, next_run_at = ? WHERE id = ?")
						.run(now, nextAt, job.id);
				} catch (err) {
					console.error(`[scheduler] invalid cron on ${job.id}, disabling:`, err);
					this.db.prepare("UPDATE schedules SET enabled = 0, last_run_at = ? WHERE id = ?").run(now, job.id);
					continue;
				}
			} else {
				this.db
					.prepare("UPDATE schedules SET enabled = 0, last_run_at = ?, run_count = run_count + 1 WHERE id = ?")
					.run(now, job.id);
			}

			// Ensure a target session exists in pi-web
			let targetSessionId = job.session_id;
			if (!targetSessionId || !getSession(this.db, targetSessionId)) {
				const created = createSessionRecord(this.db, {
					title: job.label || "Scheduled run",
					cwd: job.cwd || process.env.HOME || "/",
				});
				if (job.session_file) {
					this.db.prepare("UPDATE sessions SET session_file = ? WHERE id = ?").run(job.session_file, created.id);
				}
				targetSessionId = created.id;
				this.db.prepare("UPDATE schedules SET session_id = ? WHERE id = ?").run(targetSessionId, job.id);
			}

			const prompt = `[Scheduled ${job.kind}: ${job.label}]\n${job.prompt}`;
			console.log(`[scheduler] firing ${job.id} ("${job.label}") -> session ${targetSessionId}`);
			void this.sessions.wakeSession(targetSessionId, prompt, job.notify !== 0).catch((err) => {
				console.error(`[scheduler] failed to wake session ${targetSessionId} for ${job.id}:`, err);
			});
		}
	}
}
