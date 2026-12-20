import assert from "node:assert/strict";
import test from "node:test";
import { accountIdFromCodexToken, chunkUtf8, voiceSafeText } from "./voice.ts";

test("chunkUtf8 keeps UTF-8 sequences whole under the byte cap", () => {
	const text = "hello 🎙️ world — this is Pi Voice speaking naturally in chunks";
	const chunks = chunkUtf8(text, 12);
	assert.equal(chunks.join(""), text);
	for (const chunk of chunks) assert.ok(Buffer.byteLength(chunk) <= 12);
});

test("accountIdFromCodexToken extracts the ChatGPT account id from a JWT payload", () => {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } }),
	).toString("base64url");
	const token = `eyJhbGciOiJub25lIn0.${payload}.sig`;
	assert.equal(accountIdFromCodexToken(token), "acct_123");
	assert.throws(() => accountIdFromCodexToken("not-a-jwt"), /not a JWT/);
});

test("voiceSafeText drops fenced code blocks and caps spoken length", () => {
	const spoken = voiceSafeText("Done.\n```ts\nconst secret = 1;\n```\nMoved the meeting to four.");
	assert.equal(spoken, "Done. [code omitted] Moved the meeting to four.");
	assert.ok(voiceSafeText("x".repeat(10_000)).length <= 3201);
});
