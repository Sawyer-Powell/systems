// The session-namer plugin on a session's worker: on the first answered run of the session's main conversation, one
// cheap no-thinking model call turns the first message into a short session title, and the session is renamed to it.
// Only the first run names it (a later run finds an earlier answer before its first entry), so a rename made
// afterwards stays. Its server-only remote lets a person's "Regenerate session title" command run the same call again
// on demand, as a durable task with the harness's models. When no DeepSeek model is offered, nothing is renamed.

import {
	type Admission,
	type Admit,
	type Context,
	allow,
	constant,
	contribute,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	reportWarning,
	type SessionId,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	inputAuthor,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import {
	chord,
	defineExtension,
	defineTask,
	type EntryId,
	type EntryRecord,
	type Extension,
	GenerationTask,
	hook,
	type RunEndApi,
	type TaskRuntime,
	type Tx,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { SessionTitles } from "./contract.ts";
import { sessionNamesPlugin } from "./plugin.ts";

/** The model that names sessions when the session is offered it (any DeepSeek model may stand in). */
const PREFERRED_MODEL = "deepseek/deepseek-v4.1-flash-1214";

/** What the naming call is told: a short plain title, nothing else. */
const SYSTEM_PROMPT =
	"You name chat sessions. Reply with only a short title for the conversation, 2 to 6 words, in Title Case, " +
	"with no quotes, emoji, or trailing punctuation.";

/** How many entries one read of the conversation takes. */
const PAGE = 50;

/** How many characters of the first message the naming call reads. */
const SAID_MAX = 2000;

/** How many characters of a name are kept. */
const TITLE_MAX = 100;

/** The session's titles remote takes the server only, which decided for whom it acts. */
const SERVER_ONLY: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("sawyer.session-names: the session's titles take the server only");
const serverOnly: Admit<typeof SessionTitles, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER_ONLY : NOT_SERVER);

export default defineFacet((host, _self) => {
	const shared: { task?: ReturnType<typeof retitleTask> } = {};
	contribute(host, sessionNamesPlugin.id("namer"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const settings = part.registry(SessionSettings);
		const task = retitleTask(session);
		shared.task = task;
		part.contribute(HarnessPlugins, [namerExtension(session, settings, task)]);
	});
	host.serve(
		SessionTitles,
		({ session }, _principal, _admitted, self) => {
			const settings = self.registry(SessionSettings);
			const harnesses = self.registry(SessionHarness);
			return {
				regenerate: async (_args, ctx) => {
					const known = settings.value;
					if (known === undefined || known === null || known.known !== true) return { name: "" };
					const opened = await until(harnesses, (open) => open !== undefined && !open.closing, ctx);
					if (opened === undefined) return { name: "" };
					const conversation = await opened.durable.conversation(conversationId(known.main), ctx);
					if (conversation === undefined) return { name: "" };
					const task = shared.task ?? (shared.task = retitleTask(session));
					const id = await conversation.commit(
						(tx) =>
							tx.createTask(task, null, {
								ownership: { kind: "conversation" },
								conversationId: conversation.id,
								background: true,
							}),
						ctx,
					);
					const { outcome } = (await opened.durable.waitForTask(id, ctx)).state;
					const name = outcome?.status === "completed" ? (outcome.result?.name ?? "") : "";
					return { name };
				},
			};
		},
		{ admit: serverOnly },
	);
});

/** The always-installed extension naming session `session` once, on the main conversation's first answered run. */
function namerExtension(session: SessionId, settings: { readonly value: unknown }, task: ReturnType<typeof retitleTask>): Extension {
	return defineExtension({
		name: sessionNamesPlugin.id("namer"),
		tasks: [task],
		hooks: [
			hook(GenerationTask, {
				onRunEnd: async (end, api, context) => {
					// Only a run that answered. Observer-only: the worker keeps going until this settles.
					if (end.kind !== "answered") return;
					const now = settings.value as { readonly known?: boolean; readonly main?: ConversationKey } | null | undefined;
					if (now?.known !== true || now.main === undefined) return;
					if (api.conversationId !== conversationId(now.main)) return;
					const said = await firstSaid(api, end.first, context);
					if (said === undefined) return;
					const prompt = plainSaid(said);
					if (prompt === "") return;
					const title = await titleFor(api.models, prompt, context);
					if (title === undefined) return;
					try {
						await rename(session, title, context);
					} catch {
						reportWarning("session-names: the session could not be renamed", context);
					}
				},
			}),
		],
	});
}

/** The durable task regenerating the title of `session` from its first message (its conversation is the main one). */
function retitleTask(session: SessionId) {
	return defineTask<null, { phase: "title" }, { name: string }, Record<never, never>>({
		name: sessionNamesPlugin.id("retitle"),
		version: 1,
		initial: () => ({ phase: "title" }),
		phases: {
			title: async (_task, runtime, context) => {
				const said = await firstInput(runtime.entries.bind(runtime), context);
				let name = "";
				if (said !== undefined) {
					const prompt = plainSaid(said);
					if (prompt !== "") {
						const title = await titleFor(runtime.models, prompt, context);
						if (title !== undefined) {
							try {
								await rename(session, title, context);
								name = title;
							} catch {
								runtime.report(new Error("session-names: the session could not be renamed"));
							}
						}
					}
				}
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: { name } } }),
					context,
				);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}

/**
 * The first message's said text when this is the conversation's first run: no assistant entry comes before `first`;
 * `undefined` otherwise (a later run, or no input yet).
 */
async function firstSaid(api: RunEndApi, first: EntryId, context: Context): Promise<string | undefined> {
	let said: string | undefined;
	let cursor: Parameters<RunEndApi["entries"]>[2];
	const bound = first as number;
	do {
		const page = await api.entries({ order: "ascending" }, PAGE, cursor, context);
		for (const entry of page.items) {
			if ((entry.id as number) < bound && isAssistant(entry)) return undefined;
			if (said === undefined && inputAuthor(entry) !== undefined) said = saidOf(entry);
			if ((entry.id as number) > bound) return said;
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return said;
}

/** The said text of a conversation's first input, whoever sent it, read through `entries`. */
async function firstInput(
	entries: (
		query: { readonly order: "ascending" },
		limit: number,
		cursor: Parameters<RunEndApi["entries"]>[2],
		context: Context,
	) => Promise<{ readonly items: readonly EntryRecord[]; readonly next?: Parameters<RunEndApi["entries"]>[2] }>,
	context: Context,
): Promise<string | undefined> {
	let cursor: Parameters<RunEndApi["entries"]>[2];
	do {
		const page = await entries({ order: "ascending" }, PAGE, cursor, context);
		for (const entry of page.items) if (inputAuthor(entry) !== undefined) return saidOf(entry);
		cursor = page.next;
	} while (cursor !== undefined);
	return undefined;
}

/** Whether entry `entry` holds a model answer (an assistant message). */
function isAssistant(entry: EntryRecord): boolean {
	return entry.model?.[0]?.role === "assistant";
}

/** Input entry `entry`'s said text, as the sessions plugin's first-message naming reads it. */
function saidOf(entry: EntryRecord): string {
	const content = entry.model?.[0]?.content;
	if (content === undefined || typeof content === "string") return "";
	return saidParts<{ readonly type: string; readonly text?: string }>(content, entry)[0]?.text ?? "";
}

/** The first message without a voice relay's envelope, so the title is about what was said. */
function plainSaid(said: string): string {
	const relay = /^\s*<voice-relay\b[^>]*>([\s\S]*?)<\/voice-relay>\s*$/;
	return (relay.exec(said)?.[1] ?? said).trim();
}

/** A title for `prompt` from DeepSeek, or `undefined` when none is offered or the call failed. */
async function titleFor(models: RunEndApi["models"], prompt: string, context: Context): Promise<string | undefined> {
	const model = pickModel(models.getModels());
	if (model === undefined) return undefined;
	const answer = await models
		.completeSimple(
			model,
			{
				systemPrompt: SYSTEM_PROMPT,
				messages: [{ role: "user", content: prompt.slice(0, SAID_MAX), timestamp: Date.now() }],
			},
			{
				// One shot, no thinking: the cheap flash model's own "off" level.
				reasoning: "off",
				maxTokens: 32,
				temperature: 0.2,
				timeoutMs: 20_000,
				maxRetries: 0,
				signal: context.abortSignal,
			},
		)
		.catch(() => undefined);
	if (answer === undefined || answer.stopReason === "error" || answer.stopReason === "aborted") return undefined;
	const raw = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ");
	return cleanTitle(raw);
}

/** The DeepSeek model offered to the session, preferring the flash one. */
function pickModel<T extends { readonly id: string }>(models: readonly T[]): T | undefined {
	const deepseek = models.filter((model) => model.id.toLowerCase().includes("deepseek"));
	return (
		deepseek.find((model) => model.id === PREFERRED_MODEL) ??
		deepseek.find((model) => model.id.toLowerCase().includes("flash")) ??
		deepseek[0]
	);
}

/** A title as the model wrote it, made safe for a name: one line, no quotes, bounded. */
function cleanTitle(raw: string): string | undefined {
	const line = raw.split("\n").map((each) => each.trim()).find((each) => each !== "") ?? "";
	let title = line
		.replace(/^title\s*:\s*/i, "")
		.replace(/^[-*]\s*/, "")
		.trim();
	title = title.replace(/^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/g, "").trim();
	title = title.replace(/\s+/g, " ").replace(/[.:;,\s]+$/u, "").trim();
	if (title.length > TITLE_MAX) title = title.slice(0, TITLE_MAX).trimEnd();
	return title === "" ? undefined : title;
}

/** Renames session `session` to `name`, as its own agents (Editor there, so Rename). */
async function rename(session: SessionId, name: string, context: Context): Promise<void> {
	await chord(async (ctx) => {
		const ref = await ctx.get(Workspace, { workspace: session });
		try {
			const ticks = withTicks(ref, "rename");
			if (ticks === undefined) return;
			await ticks.setName({ name }, ctx);
		} finally {
			ref.release();
		}
	}, context);
}
