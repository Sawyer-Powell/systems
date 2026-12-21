import { obj, type SessionId, str } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	AttachArgs,
	DetachArgs,
	EditArgs,
	InfoArgs,
	LockArgs,
	LocksArgs,
	NvimTools,
	ReadArgs,
	SaveArgs,
	UnlockArgs,
	WriteArgs,
} from "./own.ts";
import {
	NVIM_ATTACH,
	NVIM_DETACH,
	NVIM_EDIT,
	NVIM_INFO,
	NVIM_LOCK,
	NVIM_LOCKS,
	NVIM_READ,
	NVIM_SAVE,
	NVIM_UNLOCK,
	NVIM_WRITE,
} from "./tool-names.ts";

const Answer = obj({ output: str() });

function output(value: unknown): { output: string } {
	return answered({ output: JSON.stringify(value) }) as { output: string };
}

export function nvimrpcTools(session: SessionId) {
	const call = async (method: string, args: unknown, context: Parameters<typeof chord>[1]): Promise<unknown> =>
		chord(async (ctx) => {
			const tools = (await ctx.get(NvimTools, { session })) as unknown as Record<
				string,
				(args: unknown, ctx: unknown) => Promise<unknown>
			>;
			return tools[method]!(args, ctx);
		}, context);

	return [
		defineTool({
			name: NVIM_READ,
			description:
				"Read numbered lines from a running Neovim buffer. Targets an attached instance (`instance`), an open buffer (`file` or `buf`); " +
				"without those, the active selection-prompt buffer or the current buffer. `start` and `end` are 1-based inclusive line numbers. " +
				"Answers { instance, buf, file, lines, total }.",
			parameters: obj(ReadArgs),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async (args, _api, context) => output(await call("read", args, context)),
		}),
		defineTool({
			name: NVIM_WRITE,
			description:
				"Replace the whole contents of an open Neovim buffer with `content` using the Neovim API (no keystrokes, no cursor/mode change). " +
				"Never creates files or opens unopened paths. Refused while a selection prompt constraint applies to that buffer. Does not save unless `save` is called. " +
				"Answers { instance, buf, file, written }.",
			parameters: obj(WriteArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("write", args, context)),
		}),
		defineTool({
			name: NVIM_EDIT,
			description:
				"Apply edits to a running Neovim buffer: each `oldText` must occur exactly once and non-overlapping in the current buffer text; " +
				"all replacements apply in one Lua call. Uses the Neovim API only (no cursor/mode change). " +
				"Match content, not line numbers; read back to verify. While a selection prompt constraint applies, every match must be inside the selected range. " +
				"Answers { instance, buf, file, replaced }. Does not save unless `save` is called.",
			parameters: obj(EditArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("edit", args, context)),
		}),
		defineTool({
			name: NVIM_SAVE,
			description: "Save an open Neovim buffer (:write through nvim_buf_call). Answers { instance, buf, file, saved }.",
			parameters: obj(SaveArgs),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async (args, _api, context) => output(await call("save", args, context)),
		}),
		defineTool({
			name: NVIM_INFO,
			description:
				"List attached Neovim instances and their loaded buffers: buf number, file, modified flag, cursor and mode. " +
				"Answers { instances: [{ instance, buffers: [...] }] }.",
			parameters: obj(InfoArgs),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async (args, _api, context) => output(await call("info", args, context)),
		}),
		defineTool({
			name: NVIM_LOCK,
			description:
				"Show a visible soft lock over a line/column range in a Neovim buffer: highlight + margin label, no text or cursor change. " +
				"Sawyer can keep typing anywhere. `start` and `end` are { line (1-based), col (0-based byte) }. Returns { instance, lockId }.",
			parameters: obj(LockArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("lock", args, context)),
		}),
		defineTool({
			name: NVIM_UNLOCK,
			description: "Clear one lock by `lockId` or all locks on an instance. Answers { removed }.",
			parameters: obj(UnlockArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("unlock", args, context)),
		}),
		defineTool({
			name: NVIM_LOCKS,
			description: "List visible soft locks on a Neovim instance: id, owner, label, range, whether it is a prompt constraint. Answers { locks }.",
			parameters: obj(LocksArgs),
			structuredOutputSchema: Answer,
			replay: "safe",
			execute: async (args, _api, context) => output(await call("locks", args, context)),
		}),
		defineTool({
			name: NVIM_ATTACH,
			description:
				"Bind this Pi session to an attached Neovim instance so that visual-selection prompts from Neovim route to this session. " +
				"With one attached Neovim, `instance` may be omitted. Binding also happens automatically on the first read/edit/save/lock call to an unbound instance. " +
				"Answers { instance, session }.",
			parameters: obj(AttachArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("attach", args, context)),
		}),
		defineTool({
			name: NVIM_DETACH,
			description:
				"Remove this session's binding from a Neovim instance so Neovim prompts no longer route here. Answers { instance, detached }.",
			parameters: obj(DetachArgs),
			structuredOutputSchema: Answer,
			execute: async (args, _api, context) => output(await call("detach", args, context)),
		}),
	];
}
