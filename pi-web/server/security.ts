import type { IncomingMessage } from "node:http";

/**
 * Request guard for pi-web.
 *
 * Tailnet devices are trusted, so there is no login. What this stops is *browsers* being used as a
 * confused deputy against a service that listens on localhost / the tailnet:
 *  - DNS rebinding: a hostile domain resolving to 127.0.0.1 -> rejected by the Host allowlist.
 *  - Cross-site request forgery: a page on another origin POSTing to the API -> rejected by the
 *    Origin / Sec-Fetch-Site checks, and by requiring a custom header on every mutating request
 *    (custom headers can't be sent cross-origin without a CORS preflight, which we never grant).
 */

export const CSRF_HEADER = "x-pi-web";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

/** Parse `host[:port]` / `[v6]:port` into a lowercase hostname. */
export function hostnameOf(hostHeader: string): string {
	const h = hostHeader.trim().toLowerCase();
	if (h.startsWith("[")) {
		const end = h.indexOf("]");
		return end === -1 ? h : h.slice(1, end);
	}
	const colon = h.lastIndexOf(":");
	// Bare IPv6 without brackets has multiple colons; leave it alone.
	if (colon !== -1 && h.indexOf(":") === colon) return h.slice(0, colon);
	return h;
}

function isTailscaleIPv4(name: string): boolean {
	const m = name.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
	if (!m) return false;
	const a = Number(m[1]);
	const b = Number(m[2]);
	return a === 100 && b >= 64 && b <= 127; // 100.64.0.0/10
}

export function isAllowedHostname(name: string, extraAllowed: readonly string[] = []): boolean {
	if (!name) return false;
	if (LOOPBACK.has(name)) return true;
	if (name.endsWith(".ts.net")) return true; // MagicDNS
	if (isTailscaleIPv4(name)) return true;
	if (name.startsWith("fd7a:115c:a1e0:")) return true; // Tailscale IPv6 ULA
	// Single-label names (MagicDNS short names like "couchtop", or "go") can't be an attacker's domain.
	if (!name.includes(".") && !name.includes(":")) return true;
	for (const extra of extraAllowed) {
		const e = extra.trim().toLowerCase();
		if (!e) continue;
		if (e.startsWith("*.") ? name.endsWith(e.slice(1)) : name === e) return true;
	}
	return false;
}

export type Verdict = { ok: true } | { ok: false; status: number; error: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function checkRequest(
	req: Pick<IncomingMessage, "method" | "headers">,
	extraAllowedHosts: readonly string[],
	isApi: boolean,
): Verdict {
	const host = req.headers.host;
	if (!host || !isAllowedHostname(hostnameOf(host), extraAllowedHosts)) {
		return { ok: false, status: 403, error: "Host not allowed" };
	}
	if (!isApi) return { ok: true };

	const origin = req.headers.origin;
	if (typeof origin === "string" && origin !== "") {
		let parsed: URL;
		try {
			parsed = new URL(origin);
		} catch {
			return { ok: false, status: 403, error: "Bad Origin" };
		}
		if (
			(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
			!isAllowedHostname(hostnameOf(parsed.host), extraAllowedHosts)
		) {
			return { ok: false, status: 403, error: "Origin not allowed" };
		}
	}

	if (req.headers["sec-fetch-site"] === "cross-site") {
		return { ok: false, status: 403, error: "Cross-site requests are not allowed" };
	}

	const method = (req.method || "GET").toUpperCase();
	if (!SAFE_METHODS.has(method) && req.headers[CSRF_HEADER] !== "1") {
		return { ok: false, status: 403, error: `Missing ${CSRF_HEADER} header` };
	}
	return { ok: true };
}

export const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data:",
	"connect-src 'self'",
	"worker-src 'self'",
	"manifest-src 'self'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join("; ");

export const STATIC_SECURITY_HEADERS: Record<string, string> = {
	"Content-Security-Policy": CONTENT_SECURITY_POLICY,
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
};
