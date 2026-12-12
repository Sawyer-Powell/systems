import type { DatabaseSync } from "node:sqlite";
import webpush from "web-push";
import { getKv, setKv, type NotificationRecord, type PushSubscriptionRecord } from "./db.ts";

export interface PushPayload {
	title: string;
	body: string;
	url?: string;
	tag?: string;
	sessionId?: string | null;
}

export class PushService {
	private db: DatabaseSync;
	public readonly publicKey: string;

	constructor(db: DatabaseSync) {
		this.db = db;
		let pub = getKv(db, "vapid_public");
		let priv = getKv(db, "vapid_private");
		if (!pub || !priv) {
			const keys = webpush.generateVAPIDKeys();
			pub = keys.publicKey;
			priv = keys.privateKey;
			setKv(db, "vapid_public", pub);
			setKv(db, "vapid_private", priv);
		}
		this.publicKey = pub;
		// Apple APNs (web.push.apple.com) rejects @localhost in the VAPID `sub` claim with 403.
		const subject = process.env.PI_WEB_VAPID_SUBJECT || "mailto:sawyerhpowell@gmail.com";
		webpush.setVapidDetails(subject, pub, priv);
	}

	saveSubscription(sub: { endpoint: string; keys?: { p256dh?: string; auth?: string } }, userAgent = ""): void {
		if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
			throw new Error("Invalid push subscription object");
		}
		this.db
			.prepare(
				`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`,
			)
			.run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent, Date.now());
	}

	removeSubscription(endpoint: string): void {
		this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
	}

	subscriptionCount(): number {
		const row = this.db.prepare("SELECT COUNT(*) as c FROM push_subscriptions").get() as { c: number };
		return row.c;
	}

	async sendToAll(payload: PushPayload): Promise<{ sent: number; failed: number }> {
		const subs = this.db.prepare("SELECT * FROM push_subscriptions").all() as unknown as PushSubscriptionRecord[];
		if (subs.length === 0) return { sent: 0, failed: 0 };

		const body = JSON.stringify({
			title: payload.title || "Pi",
			body: payload.body || "Update from your agent",
			url: payload.url || (payload.sessionId ? `/?session=${encodeURIComponent(payload.sessionId)}` : "/"),
			tag: payload.tag || (payload.sessionId ? `pi-${payload.sessionId}` : "pi-general"),
		});

		let sent = 0;
		let failed = 0;

		await Promise.all(
			subs.map(async (s) => {
				try {
					await webpush.sendNotification(
						{
							endpoint: s.endpoint,
							keys: { p256dh: s.p256dh, auth: s.auth },
						},
						body,
						{ TTL: 3600 },
					);
					sent++;
				} catch (err: unknown) {
					failed++;
					const pushErr = err as { statusCode?: number; body?: string };
					if (pushErr?.statusCode === 404 || pushErr?.statusCode === 410) {
						this.removeSubscription(s.endpoint);
					} else {
						console.error("[push] delivery error:", pushErr?.statusCode || err, pushErr?.body || "");
					}
				}
			}),
		);

		return { sent, failed };
	}

	async drainQueuedNotifications(): Promise<void> {
		const pending = this.db
			.prepare("SELECT * FROM notifications WHERE sent_at IS NULL ORDER BY created_at ASC LIMIT 20")
			.all() as unknown as NotificationRecord[];

		for (const n of pending) {
			this.db.prepare("UPDATE notifications SET sent_at = ? WHERE id = ?").run(Date.now(), n.id);
			await this.sendToAll({
				title: n.title,
				body: n.body,
				tag: n.tag || undefined,
				sessionId: n.session_id,
			});
		}
	}
}
