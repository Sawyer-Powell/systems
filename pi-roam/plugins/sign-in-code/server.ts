// Sign-in code: sign a signed-out browser in by typing a short code (6 digits) on its signed-out screen.
//
// The signed-out page runs this plugin's `signedOut` head script (`PageHeadScripts`), which adds a code-entry form to
// "Signed out". A code is minted on a device already signed in to Pi (`GET /_pi-roam/sign-in/code/make`, whose page
// posts the browser's kept sign-in as a bearer token to `POST /_pi-roam/sign-in/code/make`): 6 digits, valid 5
// minutes, used once, one per person (a newer code replaces the previous one). The entry posts the code to the `code`
// sign-in provider (`POST /_pi-roam/sign-in/code/`), which issues the sign-in as that person, as a sign-in link does.

import { Buffer } from "node:buffer";
import { randomInt } from "node:crypto";
import {
	contribute,
	defineFacet,
	epochNow,
	epochPlus,
	type EpochMs,
	type FacetHost,
	type PersonId,
	type PiRoamPrincipal,
	SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { hashToken, PageHeadScripts, People } from "@earendil-works/pi-roam/v1/server";
import { SignInFlow, SignInProviders, type SignInRoute } from "@earendil-works/pi-roam/v1/server/sign-in";
import { messages } from "./messages.ts";
import { signInCodePlugin } from "./plugin.ts";

/** The provider's name, and so its routes' prefix (`/_pi-roam/sign-in/code/`). */
const CODE = "code";

/** The provider's address. */
const CODE_PATH = `/_pi-roam/sign-in/${CODE}/`;

/** How many digits a code has. */
const CODE_LENGTH = 6;

/** How long a code is valid: 5 minutes. */
const CODE_MS = 5 * 60_000;

/** Wrong codes within \`FAILS_WINDOW_MS\` before any code is refused until the window clears. */
const MAX_FAILS = 10;

/** How far back wrong codes are counted. */
const FAILS_WINDOW_MS = 5 * 60_000;

/** A minted code's answer, and why a typed one was refused. */
type Redeemed =
	| { readonly kind: "ok"; readonly person: PersonId }
	| { readonly kind: "bad" }
	| { readonly kind: "throttled" };

/**
 * The codes made since the server started: one per person, kept as the hash of its 6 digits, with the person and
 * when it expires. A restart forgets them (they last 5 minutes). Wrong tries are counted so a 6-digit code can't be
 * guessed by the thousand.
 */
class SignInCodes {
	readonly #codes = new Map<string, { readonly person: PersonId; readonly expiresAt: EpochMs }>();
	#fails: number[] = [];

	/** A fresh code for `person` (their previous one invalid from now on), valid 5 minutes. */
	mint(person: PersonId): { readonly code: string; readonly expiresAt: EpochMs } {
		const now = epochNow();
		this.#prune(now);
		for (const [hash, row] of this.#codes) if (row.person === person) this.#codes.delete(hash);
		let code: string;
		let hash: string;
		do {
			code = randomInt(0, 10 ** CODE_LENGTH)
				.toString()
				.padStart(CODE_LENGTH, "0");
			hash = hashToken(code);
		} while (this.#codes.has(hash));
		const expiresAt = epochPlus(now, CODE_MS);
		this.#codes.set(hash, { person, expiresAt });
		return { code, expiresAt };
	}

	/** The person `typed` signs in, used up by its first match; `bad` for a wrong or expired code, `throttled` after too many wrong tries. */
	redeem(typed: string): Redeemed {
		const now = epochNow();
		this.#prune(now);
		this.#fails = this.#fails.filter((at) => now - at < FAILS_WINDOW_MS);
		if (this.#fails.length >= MAX_FAILS) return { kind: "throttled" };
		const digits = typed.replace(/\D/g, "");
		const row = digits.length === CODE_LENGTH ? this.#codes.get(hashToken(digits)) : undefined;
		if (row === undefined) {
			this.#fails.push(now);
			return { kind: "bad" };
		}
		this.#codes.delete(hashToken(digits));
		if (now >= row.expiresAt) return { kind: "bad" };
		return { kind: "ok", person: row.person };
	}

	/** Drops expired codes and forgets wrong tries past the window. */
	#prune(now: EpochMs): void {
		for (const [hash, row] of this.#codes) if (now >= row.expiresAt) this.#codes.delete(hash);
	}
}

/** Serves the `code` sign-in provider and the signed-out page's code form on `host`. */
export function serveSignInCode(host: FacetHost<PiRoamPrincipal>): void {
	const codes = new SignInCodes();
	contribute(host, signInCodePlugin.id("code"), (self) => {
		self.contribute(SignInProviders, {
			name: CODE,
			title: messages.message("provider"),
			routes: {
				"GET /code.css": codeStylesheet,
				"GET /make": async (request) => ({ kind: "html", body: makePage(request.nonce) }),
				"POST /make": async (_request, ctx) => {
					const me = ctx.principal as PiRoamPrincipal | undefined;
					if (me?.kind !== "person") return refused("signed-in");
					const named = await (await ctx.get(People, {})).named({ person: me.person }, ctx);
					if (named === null) return refused("signed-in");
					return { kind: "json", value: codes.mint(me.person) };
				},
				"POST /": async (request, ctx) => {
					const body = (await request.json().catch(() => null)) as { readonly code?: unknown } | null;
					const typed = typeof body?.code === "string" ? body.code : "";
					const outcome = codes.redeem(typed);
					if (outcome.kind !== "ok") return refused(outcome.kind);
					const named = await (await ctx.get(People, {})).named({ person: outcome.person }, ctx);
					if (named === null) return refused("code");
					const flow = await ctx.get(SignInFlow, {});
					await flow.identify({ provider: CODE, subject: outcome.person, person: outcome.person }, ctx);
					const done = await flow.complete(
						{
							provider: CODE,
							subject: outcome.person,
							name: named.name,
							makes: "none",
							label: browserLabel(request.headers.get("user-agent")),
							kind: "browser",
						},
						ctx,
					);
					if (done.kind !== "signed-in") return refused("code");
					return { kind: "json", value: { token: done.issued.token, open: "/" } };
				},
			},
		});
		self.contribute(PageHeadScripts, { source: SIGNED_OUT_SCRIPT, when: "signedOut" });
	});
}

export default defineFacet((host) => serveSignInCode(host));

/** A refusal: 403 and why (`signed-in`: the browser isn't signed in to Pi; `code`: wrong or expired; `throttled`). */
function refused(reason: "signed-in" | "code" | "throttled") {
	return { kind: "json", status: 403, value: { refused: reason } } as const;
}

/** The browsers a `User-Agent` names, and the systems (the sign-in's label, "Chrome · Android"): product names only. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
	[/\bEdg(e|A|iOS)?\//, "Edge"],
	[/\bOPR\/|\bOpera\b/, "Opera"],
	[/\bSamsungBrowser\//, "Samsung Internet"],
	[/\bFirefox\/|\bFxiOS\//, "Firefox"],
	[/\bCriOS\/|\bChrome\//, "Chrome"],
	[/\bSafari\//, "Safari"],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
	[/\bAndroid\b/, "Android"],
	[/\biPhone\b/, "iPhone"],
	[/\biPad\b/, "iPad"],
	[/\bCrOS\b/, "ChromeOS"],
	[/\bMac OS X\b|\bMacintosh\b/, "Mac"],
	[/\bWindows\b/, "Windows"],
	[/\bLinux\b/, "Linux"],
];

/** A sign-in's label for a browser sending `userAgent`. */
function browserLabel(userAgent: string | null): string {
	return [BROWSERS, SYSTEMS]
		.map((names) => (userAgent === null ? undefined : names.find(([pattern]) => pattern.test(userAgent))?.[1]))
		.filter((name) => name !== undefined)
		.join(" · ");
}

/** `code.css`: the code form's and the make page's look, in Elanor's tokens. */
const codeStylesheet: SignInRoute = async () => ({
	kind: "bytes",
	mime: "text/css; charset=utf-8",
	size: STYLESHEET.length,
	inline: true,
	read: async (offset, length) => STYLESHEET.subarray(offset, offset + length),
	headers: { "Cache-Control": "public, max-age=86400" },
});
const STYLESHEET = Buffer.from(`
/* The signed-out page's code form (below "Signed out") and the make page at /_pi-roam/sign-in/code/make. */
#pi-sign-in-code-form {
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	gap: var(--semantic-dimension-space-gap-small);
	inline-size: 100%;
	max-inline-size: var(--semantic-dimension-size-max-width-content-small);
	margin-block-start: var(--semantic-dimension-space-gap-medium);
}
#pi-sign-in-code-form label { font: var(--semantic-typography-ui-label); }
#pi-sign-in-code-form input, #pi-sign-in-code-form button, .page-make button {
	box-sizing: border-box;
	min-block-size: var(--semantic-dimension-size-x-large);
	border-radius: var(--semantic-dimension-radius-small);
	font: var(--semantic-typography-ui-primary);
	padding-inline: var(--semantic-dimension-space-control-padding-inline-small);
}
#pi-sign-in-code-form input, .page-make input {
	inline-size: 100%;
	background: var(--semantic-color-background-fill-secondary);
	border: var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-edge);
	color: var(--semantic-color-text-primary);
}
#pi-sign-in-code-form input {
	text-align: center;
	letter-spacing: 0.2em;
	font-variant-numeric: tabular-nums;
}
#pi-sign-in-code-form button, .page-make button {
	border: 0;
	box-shadow: inset 0 0 0 var(--semantic-dimension-border-width-default) var(--semantic-color-border-edge);
	background: var(--semantic-color-background-fill-primary);
	color: var(--semantic-color-text-on-primary-fill);
	cursor: pointer;
}
#pi-sign-in-code-form button:hover:not(:disabled), .page-make button:hover:not(:disabled) {
	background: var(--semantic-color-background-fill-primary-hover);
}
#pi-sign-in-code-form button:disabled, .page-make button:disabled {
	cursor: not-allowed;
	opacity: var(--semantic-number-opacity-disabled);
}
#pi-sign-in-code-status { margin: 0; font: var(--semantic-typography-ui-secondary); color: var(--semantic-color-text-secondary); }
#pi-sign-in-code-status:empty { display: none; }
body.page-make {
	margin: 0;
	min-block-size: 100dvh;
	display: grid;
	place-items: center;
	background: var(--semantic-color-background-canvas);
	color: var(--semantic-color-text-primary);
	font: var(--semantic-typography-ui-primary);
}
.page-make main {
	box-sizing: border-box;
	inline-size: min(100%, var(--semantic-dimension-size-max-width-modal));
	padding: var(--semantic-dimension-space-gap-large);
	display: flex;
	flex-direction: column;
	gap: var(--semantic-dimension-space-gap-small);
}
.page-make h1 { margin: 0; font: var(--semantic-typography-ui-primary); font-weight: 600; }
.page-make p { margin: 0; overflow-wrap: anywhere; }
.page-make .hint { font: var(--semantic-typography-ui-secondary); color: var(--semantic-color-text-secondary); }
.page-make .hint a { color: var(--semantic-color-text-link); font-weight: 600; }
.page-make #code {
	font: var(--semantic-typography-ui-primary);
	font-size: 2.5rem;
	font-weight: 600;
	letter-spacing: 0.1em;
	font-variant-numeric: tabular-nums;
}
.page-make [hidden] { display: none !important; }
`);

/** The make page at `GET /make`: makes a code for the person signed in on this browser, as big digits to type elsewhere. */
function makePage(nonce: string): string {
	return [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">',
		"<title>Sign-in code</title>",
		'<link rel="stylesheet" href="/fonts/elanor/niphra-sans.css">',
		'<link rel="stylesheet" href="/tokens.css">',
		`<link rel="stylesheet" href="${CODE_PATH}code.css">`,
		"</head>",
		'<body class="page-make">',
		"<main>",
		"<h1>Sign-in code</h1>",
		'<p id="status">Making a code…</p>',
		'<p id="code" hidden></p>',
		`<p id="hint" class="hint" hidden>Type this code on the device that's signed out. It works once; a new code replaces it.</p>`,
		'<button id="new" type="button" hidden>New code</button>',
		'<p class="hint"><a href="/">Back to Pi</a></p>',
		"</main>",
		`<script nonce="${nonce}">`,
		...MAKE_PAGE_SCRIPT,
		"</script>",
		"</body>",
		"</html>",
	].join("\n");
}

/** The make page's script: posts to `POST /make` with the browser's kept sign-in and shows the code it answers. */
const MAKE_PAGE_SCRIPT: readonly string[] = [
	`const path = ${JSON.stringify(CODE_PATH)} + "make";`,
	`const kept = localStorage.getItem(${JSON.stringify(SIGN_IN_STORAGE)});`,
	"const status = document.getElementById('status');",
	"const code = document.getElementById('code');",
	"const hint = document.getElementById('hint');",
	"const again = document.getElementById('new');",
	"const make = async () => {",
	"  code.hidden = true; hint.hidden = true; again.hidden = true;",
	`  if (!kept) { status.textContent = "Open this page in a browser already signed in to Pi, then reload it."; return; }`,
	`  status.textContent = "Making a code…"; again.disabled = true;`,
	"  let answer;",
	"  try {",
	"    const response = await fetch(path, { method: 'POST', headers: { authorization: 'Bearer ' + kept } });",
	"    answer = response.ok || response.status === 403 ? await response.json().catch(() => undefined) : undefined;",
	"  } catch {}",
	"  again.disabled = false;",
	`  if (!answer || answer.refused) { status.textContent = "This browser isn't signed in to Pi any more. Reload after signing in."; return; }`,
	"  const digits = String(answer.code);",
	`  code.textContent = digits.slice(0, 3) + " " + digits.slice(3);`,
	`  status.textContent = "Code ready.";`,
	"  code.hidden = false; hint.hidden = false; again.hidden = false;",
	"};",
	"again.addEventListener('click', make);",
	"make();",
];

/**
 * The signed-out page's script (`PageHeadScripts`, `signedOut`): adds the code form to the signed-out view once it
 * renders, posts the typed code to `POST /`, and on a sign-in keeps the token as the page does and opens Pi.
 */
const SIGNED_OUT_SCRIPT = `(function () {
	var path = ${JSON.stringify(CODE_PATH)};
	var storage = ${JSON.stringify(SIGN_IN_STORAGE)};
	var link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = path + "code.css";
	document.head.appendChild(link);
	var add = function () {
		if (document.getElementById("pi-sign-in-code-form")) return true;
		var root = document.querySelector(".pi-roam-signed-out");
		if (!root) return false;
		var host = root.querySelector("*[class*='empty-state-module_body']") || root.querySelector("main") || root;
		var form = document.createElement("form");
		form.id = "pi-sign-in-code-form";
		form.noValidate = true;
		form.innerHTML =
			"<label for='pi-sign-in-code-input'>Or type a sign-in code</label>" +
			"<input id='pi-sign-in-code-input' type='text' inputmode='numeric' autocomplete='one-time-code' enterkeyhint='go' placeholder='123 456' maxlength='7' spellcheck='false' autocapitalize='off'>" +
			"<button type='submit'>Sign in</button>" +
			"<p id='pi-sign-in-code-status' role='status' aria-live='polite'></p>";
		host.appendChild(form);
		var input = form.querySelector("input");
		var button = form.querySelector("button");
		var status = form.querySelector("p");
		var busy = false;
		var say = function (text) { status.textContent = text; };
		form.addEventListener("submit", function (event) {
			event.preventDefault();
			if (busy) return;
			var digits = input.value.replace(/[^0-9]/g, "");
			if (digits.length !== 6) { say("Enter the 6-digit code."); input.focus(); return; }
			busy = true;
			button.disabled = true;
			say("Signing in\\u2026");
			fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: digits }) })
				.then(function (response) {
					return response.ok || response.status === 403 ? response.json().catch(function () { return undefined; }) : undefined;
				}, function () { return undefined; })
				.then(function (answer) {
					if (answer && answer.token) { localStorage.setItem(storage, answer.token); location.replace(answer.open || "/"); return; }
					if (answer && answer.refused === "throttled") say("Too many tries. Wait a few minutes, then get a fresh code.");
					else say("That code is wrong or has expired. Get a fresh code on a signed-in device.");
					busy = false;
					button.disabled = false;
				});
		});
		return true;
	};
	if (!add()) {
		var observer = new MutationObserver(function () { if (add()) observer.disconnect(); });
		observer.observe(document.documentElement, { childList: true, subtree: true });
	}
})();`;
