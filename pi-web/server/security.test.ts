import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRequest, hostnameOf, isAllowedHostname } from "./security.ts";

const req = (method: string, headers: Record<string, string>) => ({ method, headers }) as never;

test("hostnameOf strips ports and brackets", () => {
	assert.equal(hostnameOf("Couchtop.elver-ray.ts.net:8443"), "couchtop.elver-ray.ts.net");
	assert.equal(hostnameOf("[::1]:3080"), "::1");
	assert.equal(hostnameOf("localhost"), "localhost");
});

test("allowlist accepts loopback, tailnet and short names; rejects public domains", () => {
	for (const ok of ["localhost", "127.0.0.1", "::1", "a.b.ts.net", "100.101.102.103", "go", "couchtop"]) {
		assert.equal(isAllowedHostname(ok), true, ok);
	}
	for (const bad of ["evil.com", "127.0.0.1.evil.com", "100.63.0.1", "100.128.0.1", "ts.net.evil.com", ""]) {
		assert.equal(isAllowedHostname(bad), false, bad);
	}
	assert.equal(isAllowedHostname("pi.example.com", ["pi.example.com"]), true);
	assert.equal(isAllowedHostname("x.example.com", ["*.example.com"]), true);
});

test("DNS rebinding: unknown Host is rejected even for static files", () => {
	assert.equal(checkRequest(req("GET", { host: "evil.com:3080" }), [], false).ok, false);
});

test("same-origin API calls pass; writes need the custom header", () => {
	const base = { host: "couchtop.elver-ray.ts.net:8443", origin: "https://couchtop.elver-ray.ts.net:8443" };
	assert.equal(checkRequest(req("GET", base), [], true).ok, true);
	assert.equal(checkRequest(req("POST", base), [], true).ok, false);
	assert.equal(checkRequest(req("POST", { ...base, "x-pi-web": "1" }), [], true).ok, true);
});

test("cross-site origins and fetch metadata are rejected", () => {
	const host = "127.0.0.1:3080";
	assert.equal(checkRequest(req("POST", { host, origin: "https://evil.com", "x-pi-web": "1" }), [], true).ok, false);
	assert.equal(checkRequest(req("GET", { host, "sec-fetch-site": "cross-site" }), [], true).ok, false);
	assert.equal(checkRequest(req("GET", { host, origin: "null" }), [], true).ok, false);
});
