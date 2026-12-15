/**
 * ytcurate personal YouTube tools.
 *
 * Exposes the durable watch queue, user preference rules, and video ratings
 * to every Pi agent by invoking the ytcurate CLI through uv.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type ToolResult = { content: { type: "text"; text: string }[]; details: undefined };
const text = (value: string): ToolResult => ({
	content: [{ type: "text", text: value }],
	details: undefined,
});

const UV_BIN = "/etc/profiles/per-user/sawyer/bin/uv";
const PROJECT_DIR = "/home/sawyer/repos/ytcurate";
const execFileAsync = promisify(execFile);

async function runYtcurate(args: string[], timeoutMs = 60_000): Promise<string> {
	try {
		const { stdout } = await execFileAsync(
			UV_BIN,
			["run", "--project", PROJECT_DIR, "ytcurate", ...args],
			{
				cwd: PROJECT_DIR,
				timeout: timeoutMs,
				maxBuffer: 4 * 1024 * 1024,
			},
		);
		return stdout.trim();
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; message?: string };
		const detail = [failure.stderr?.trim(), failure.stdout?.trim()]
			.filter(Boolean)
			.join("\n");
		throw new Error(
			`ytcurate ${args.join(" ")} failed: ${detail || failure.message || String(error)}`,
		);
	}
}

async function runYtcurateJson(args: string[], timeoutMs = 60_000): Promise<any> {
	const out = await runYtcurate(args, timeoutMs);
	try {
		return JSON.parse(out);
	} catch (error) {
		throw new Error(`ytcurate returned non-JSON output: ${out.slice(0, 500)} (${String(error)})`);
	}
}

function formatQueueAdd(data: any): string {
	const title = data.title || data.video_id || "video";
	const channel = data.channel ? ` — ${data.channel}` : "";
	if (data.result === "already_downloaded" || data.status === "ok") {
		return `Already downloaded: ${title} (${data.video_id})${channel}${data.path ? ` -> ${data.path}` : ""}`;
	}
	if (data.result === "already_queued") {
		return `Already in queue [${data.status}]: ${title} (${data.video_id})${channel}`;
	}
	if (data.status === "failed") {
		return `Download failed: ${title} (${data.video_id})${channel} — ${data.error || "unknown error"}`;
	}
	if (data.status === "downloading") {
		return `Downloading: ${title} (${data.video_id})${channel}`;
	}
	if (data.result === "downloaded") {
		return `Downloaded: ${title} (${data.video_id})${channel}${data.path ? ` -> ${data.path}` : ""}`;
	}
	const tail = data.worker_started
		? "background worker started; Jellyfin refreshes after download"
		: "queued for the worker";
	return `Queued: ${title} (${data.video_id})${channel} — ${tail}`;
}

function formatQueueList(rows: any[]): string {
	if (!Array.isArray(rows) || rows.length === 0) return "Queue is empty.";
	const lines = rows.map((row) => {
		const title = row.title || row.video_id;
		const channel = row.channel ? ` — ${row.channel}` : "";
		const path = row.path ? ` -> ${row.path}` : "";
		const error = row.error ? ` | error: ${row.error}` : "";
		return `- ${row.video_id} [${row.status}] ${title}${channel}${path}${error}`;
	});
	return `Queue (${rows.length}):\n${lines.join("\n")}`;
}

function formatPref(pref: any): string {
	const value = pref.value ? ` (value: ${pref.value})` : "";
	return `#${pref.id} [${pref.kind}] ${pref.text}${value}`;
}

function formatPrefList(rows: any[]): string {
	if (!Array.isArray(rows) || rows.length === 0) return "No active preferences.";
	return `Active preferences (${rows.length}):\n${rows.map((row) => `- ${formatPref(row)}`).join("\n")}`;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "yt_queue_add",
		label: "YouTube Queue Add",
		description:
			"Add a YouTube link or 11-char video id to the user's durable watch queue and download it into Jellyfin. " +
			"Use whenever the user drops a YouTube link, says 'watch later', 'add to my queue', or wants a video to appear in Jellyfin. " +
			"Returns immediately after queueing (detached background worker downloads); set wait=true only when the user explicitly asks to wait for the download.",
		parameters: Type.Object({
			url_or_id: Type.String({ description: "YouTube URL (watch/youtu.be/shorts/live/embed) or 11-char video id." }),
			wait: Type.Optional(
				Type.Boolean({ description: "If true, block until download finishes (can take minutes; default false)." }),
			),
		}),
		async execute(_id, params) {
			const args = ["queue", "add", params.url_or_id, "--json"];
			if (params.wait) args.push("--wait");
			const data = await runYtcurateJson(args, params.wait ? 1_800_000 : 60_000);
			return text(`${formatQueueAdd(data)}\n\n${JSON.stringify(data, null, 2)}`);
		},
	});

	pi.registerTool({
		name: "yt_queue_status",
		label: "YouTube Queue Status",
		description:
			"List recent entries in the user's durable YouTube download queue with status (queued/downloading/ok/failed), title, channel, error, and path. " +
			"Use when the user asks what is queued, whether a link finished downloading, or why a queue item failed.",
		parameters: Type.Object({}),
		async execute() {
			const rows = await runYtcurateJson(["queue", "list", "--json"]);
			return text(`${formatQueueList(rows)}\n\n${JSON.stringify(rows, null, 2)}`);
		},
	});

	pi.registerTool({
		name: "yt_pref_add",
		label: "YouTube Preference Add",
		description:
			"Save a durable YouTube preference or rule for selection/judging. Use when the user states a lasting preference ('stop showing shorts', 'avoid crypto videos', 'I prefer long interviews', 'block channel X'). " +
			"Classify kind/value when obvious: short-form aversion => kind=block_format value=shorts; keyword filter => block_keyword plus value; channel filter => block_channel plus value; topic like/dislike => topic_prefer/topic_avoid plus value; otherwise kind=general. " +
			"If the preference is ambiguous (unclear scope, channel vs topic, or whether it is durable), ask the user one concise clarifying question before saving. Do not use for rating a specific video (use yt_rate).",
		parameters: Type.Object({
			text: Type.String({ description: "Natural-language preference statement from the user." }),
			kind: Type.Optional(
				Type.Union([
					Type.Literal("general"),
					Type.Literal("block_format"),
					Type.Literal("block_keyword"),
					Type.Literal("block_channel"),
					Type.Literal("topic_prefer"),
					Type.Literal("topic_avoid"),
				], { description: "Structured kind when obvious; omit for general." }),
			),
			value: Type.Optional(
				Type.String({ description: "Structured value (e.g. 'shorts', keyword, channel name/id, topic)." }),
			),
		}),
		async execute(_id, params) {
			const args = ["prefs", "add", params.text, "--json"];
			if (params.kind) args.push("--kind", params.kind);
			if (params.value) args.push("--value", params.value);
			const data = await runYtcurateJson(args);
			return text(`Saved preference: ${formatPref(data)}\n\n${JSON.stringify(data, null, 2)}`);
		},
	});

	pi.registerTool({
		name: "yt_pref_list",
		label: "YouTube Preferences",
		description:
			"List active durable YouTube preferences and block rules (Shorts, keywords, channels, topics). " +
			"Use before adding a preference to avoid duplicates, or when the user asks what preferences are active.",
		parameters: Type.Object({}),
		async execute() {
			const rows = await runYtcurateJson(["prefs", "list", "--json"]);
			return text(`${formatPrefList(rows)}\n\n${JSON.stringify(rows, null, 2)}`);
		},
	});

	pi.registerTool({
		name: "yt_pref_remove",
		label: "YouTube Preference Remove",
		description:
			"Deactivate one durable YouTube preference by numeric id. Use when the user says to stop applying/remove a preference; get the id from yt_pref_list first.",
		parameters: Type.Object({
			id: Type.Integer({ description: "Numeric preference id from yt_pref_list." }),
		}),
		async execute(_id, params) {
			const data = await runYtcurateJson(["prefs", "remove", String(Math.trunc(params.id)), "--json"]);
			return text(`Removed preference #${data.id}.\n\n${JSON.stringify(data, null, 2)}`);
		},
	});

	pi.registerTool({
		name: "yt_rate",
		label: "YouTube Rate",
		description:
			"Record the user's rating for a specific YouTube video (loved/liked/neutral/disliked) with optional note, stored as agent feedback for the judge. " +
			"Use when the user says they liked/loved/disliked a particular video or gives a rating; accepts a YouTube URL or 11-char id. Do not use for durable general preferences (use yt_pref_add).",
		parameters: Type.Object({
			video: Type.String({ description: "YouTube URL or 11-char video id." }),
			rating: Type.Union([
				Type.Literal("loved"),
				Type.Literal("liked"),
				Type.Literal("neutral"),
				Type.Literal("disliked"),
			], { description: "loved|liked|neutral|disliked" }),
			note: Type.Optional(Type.String({ description: "Optional short note explaining the rating." })),
		}),
		async execute(_id, params) {
			const args = ["rate", params.video, params.rating, "--json"];
			if (params.note) args.push("--note", params.note);
			const data = await runYtcurateJson(args);
			const title = data.title ? `${data.title} (${data.video_id})` : data.video_id;
			return text(`Rated ${title} as ${data.rating}${data.note ? ` — ${data.note}` : ""}.\n\n${JSON.stringify(data, null, 2)}`);
		},
	});
}
