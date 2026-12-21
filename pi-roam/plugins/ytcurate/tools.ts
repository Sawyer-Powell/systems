import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { bool, described, int, lit, obj, opt, str, union } from "@earendil-works/pi-roam/v1";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { YT_PREF_ADD, YT_PREF_LIST, YT_PREF_REMOVE, YT_QUEUE_ADD, YT_QUEUE_STATUS, YT_RATE } from "./tool-names.ts";

const execFileAsync = promisify(execFile);

const HOME = (() => {
	try {
		return os.userInfo().homedir;
	} catch {
		return os.homedir();
	}
})();
const PROJECT_DIR = process.env.YTCURATE_PROJECT_DIR || path.join(HOME, "repos", "ytcurate");
const UV_CANDIDATES = [
	process.env.YTCURATE_UV_BIN,
	"/etc/profiles/per-user/sawyer/bin/uv",
	path.join(HOME, ".nix-profile", "bin", "uv"),
].filter((name): name is string => Boolean(name));
const UV_BIN = UV_CANDIDATES.find((candidate) => candidate === "uv" || fs.existsSync(candidate)) ?? "uv";

const Answer = obj({ output: str() });

async function runYtcurate(args: string[], timeoutMs = 60_000): Promise<string> {
	try {
		const { stdout } = await execFileAsync(UV_BIN, ["run", "--project", PROJECT_DIR, "ytcurate", ...args], {
			cwd: PROJECT_DIR,
			timeout: timeoutMs,
			maxBuffer: 4 * 1024 * 1024,
			env: process.env,
		});
		return stdout.trim();
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; message?: string };
		const detail = [failure.stderr?.trim(), failure.stdout?.trim()].filter(Boolean).join("\n");
		throw new Error(`ytcurate ${args.join(" ")} failed: ${detail || failure.message || String(error)}`);
	}
}

async function runYtcurateJson(args: string[], timeoutMs = 60_000): Promise<Record<string, unknown>> {
	const out = await runYtcurate(args, timeoutMs);
	try {
		return JSON.parse(out) as Record<string, unknown>;
	} catch (error) {
		throw new Error(`ytcurate returned non-JSON output: ${out.slice(0, 500)} (${String(error)})`);
	}
}

function formatQueueAdd(data: Record<string, unknown>): string {
	const title = String(data.title || data.video_id || "video");
	const channel = data.channel ? ` — ${String(data.channel)}` : "";
	if (data.result === "already_downloaded" || data.status === "ok") {
		return `Already downloaded: ${title} (${String(data.video_id)})${channel}${data.path ? ` -> ${String(data.path)}` : ""}`;
	}
	if (data.result === "already_queued") {
		return `Already in queue [${String(data.status)}]: ${title} (${String(data.video_id)})${channel}`;
	}
	if (data.status === "failed") {
		return `Download failed: ${title} (${String(data.video_id)})${channel} — ${String(data.error || "unknown error")}`;
	}
	if (data.status === "downloading") {
		return `Downloading: ${title} (${String(data.video_id)})${channel}`;
	}
	if (data.result === "downloaded") {
		return `Downloaded: ${title} (${String(data.video_id)})${channel}${data.path ? ` -> ${String(data.path)}` : ""}`;
	}
	const tail = data.worker_started
		? "background worker started; Jellyfin refreshes after download"
		: "queued for the worker";
	return `Queued: ${title} (${String(data.video_id)})${channel} — ${tail}`;
}

function formatQueueList(rows: readonly unknown[]): string {
	if (!Array.isArray(rows) || rows.length === 0) return "Queue is empty.";
	const lines = rows.map((row) => {
		const r = row as Record<string, unknown>;
		const title = String(r.title || r.video_id);
		const channel = r.channel ? ` — ${String(r.channel)}` : "";
		const where = r.path ? ` -> ${String(r.path)}` : "";
		const error = r.error ? ` | error: ${String(r.error)}` : "";
		return `- ${String(r.video_id)} [${String(r.status)}] ${title}${channel}${where}${error}`;
	});
	return `Queue (${rows.length}):\n${lines.join("\n")}`;
}

function formatPref(pref: Record<string, unknown>): string {
	const value = pref.value ? ` (value: ${String(pref.value)})` : "";
	return `#${String(pref.id)} [${String(pref.kind)}] ${String(pref.text)}${value}`;
}

function formatPrefList(rows: readonly unknown[]): string {
	if (!Array.isArray(rows) || rows.length === 0) return "No active preferences.";
	return `Active preferences (${rows.length}):\n${rows.map((row) => `- ${formatPref(row as Record<string, unknown>)}`).join("\n")}`;
}

function text(value: string) {
	return answered({ output: value });
}

export function ytcurateTools() {
	return [
		defineTool({
			name: YT_QUEUE_ADD,
			description:
				"Add a YouTube link or 11-char video id to the user's durable watch queue and download it into Jellyfin. " +
				"Use whenever the user drops a YouTube link, says 'watch later', 'add to my queue', or wants a video to appear in Jellyfin. " +
				"Returns immediately after queueing (detached background worker downloads); set wait=true only when the user explicitly asks to wait for the download. " +
				"Answers { output } with a human summary and the raw result.",
			parameters: obj({
				url_or_id: str({ min: 1 }),
				wait: opt(bool()),
			}),
			structuredOutputSchema: Answer,
			execute: async ({ url_or_id, wait }, _api, _context) => {
				const args = ["queue", "add", url_or_id, "--json"];
				if (wait === true) args.push("--wait");
				const data = await runYtcurateJson(args, wait === true ? 1_800_000 : 60_000);
				return text(`${formatQueueAdd(data)}\n\n${JSON.stringify(data, null, 2)}`);
			},
		}),
		defineTool({
			name: YT_QUEUE_STATUS,
			description:
				"List recent entries in the user's durable YouTube download queue with status (queued/downloading/ok/failed), title, channel, error, and path. " +
				"Use when the user asks what is queued, whether a link finished downloading, or why a queue item failed.",
			parameters: obj({}),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async () => {
				const rows = await runYtcurateJson(["queue", "list", "--json"]);
				const list = Array.isArray(rows) ? rows : [];
				return text(`${formatQueueList(list)}\n\n${JSON.stringify(rows, null, 2)}`);
			},
		}),
		defineTool({
			name: YT_PREF_ADD,
			description:
				"Save a durable YouTube preference or rule for selection/judging. Use when the user states a lasting preference ('stop showing shorts', 'avoid crypto videos', 'I prefer long interviews', 'block channel X'). " +
				"Classify kind/value when obvious: short-form aversion => kind=block_format value=shorts; keyword filter => block_keyword plus value; channel filter => block_channel plus value; topic like/dislike => topic_prefer/topic_avoid plus value; otherwise kind=general. " +
				"If the preference is ambiguous (unclear scope, channel vs topic, or whether it is durable), ask the user one concise clarifying question before saving. Do not use for rating a specific video (use yt_rate). " +
				"Answers { output } with a human summary and the raw result.",
			parameters: obj({
				text: str({ min: 1 }),
				kind: opt(
					union([
						lit("general"),
						lit("block_format"),
						lit("block_keyword"),
						lit("block_channel"),
						lit("topic_prefer"),
						lit("topic_avoid"),
					]),
				),
				value: opt(str()),
			}),
			structuredOutputSchema: Answer,
			execute: async ({ text: preference, kind, value }, _api, _context) => {
				const args = ["prefs", "add", preference, "--json"];
				if (kind !== undefined) args.push("--kind", kind);
				if (value !== undefined && value !== "") args.push("--value", value);
				const data = await runYtcurateJson(args);
				return text(`Saved preference: ${formatPref(data)}\n\n${JSON.stringify(data, null, 2)}`);
			},
		}),
		defineTool({
			name: YT_PREF_LIST,
			description:
				"List active durable YouTube preferences and block rules (Shorts, keywords, channels, topics). " +
				"Use before adding a preference to avoid duplicates, or when the user asks what preferences are active.",
			parameters: obj({}),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async () => {
				const rows = await runYtcurateJson(["prefs", "list", "--json"]);
				const list = Array.isArray(rows) ? rows : [];
				return text(`${formatPrefList(list)}\n\n${JSON.stringify(rows, null, 2)}`);
			},
		}),
		defineTool({
			name: YT_PREF_REMOVE,
			description:
				"Deactivate one durable YouTube preference by numeric id. Use when the user says to stop applying/remove a preference; get the id from yt_pref_list first. " +
				"Answers { output } with a human summary and the raw result.",
			parameters: obj({
				id: int(),
			}),
			structuredOutputSchema: Answer,
			execute: async ({ id }, _api, _context) => {
				const data = await runYtcurateJson(["prefs", "remove", String(Math.trunc(id)), "--json"]);
				return text(`Removed preference #${String(data.id)}.\n\n${JSON.stringify(data, null, 2)}`);
			},
		}),
		defineTool({
			name: YT_RATE,
			description:
				"Record the user's rating for a specific YouTube video (loved/liked/neutral/disliked) with optional note, stored as agent feedback for the judge. " +
				"Use when the user says they liked/loved/disliked a particular video or gives a rating; accepts a YouTube URL or 11-char id. Do not use for durable general preferences (use yt_pref_add). " +
				"Answers { output } with a human summary and the raw result.",
			parameters: obj({
				video: str({ min: 1 }),
				rating: union([lit("loved"), lit("liked"), lit("neutral"), lit("disliked")]),
				note: opt(str()),
			}),
			structuredOutputSchema: Answer,
			execute: async ({ video, rating, note }, _api, _context) => {
				const args = ["rate", video, rating, "--json"];
				if (note !== undefined && note !== "") args.push("--note", note);
				const data = await runYtcurateJson(args);
				const title = data.title ? `${String(data.title)} (${String(data.video_id)})` : String(data.video_id);
				return text(
					`Rated ${title} as ${String(data.rating)}${data.note ? ` — ${String(data.note)}` : ""}.\n\n${JSON.stringify(data, null, 2)}`,
				);
			},
		}),
	];
}
