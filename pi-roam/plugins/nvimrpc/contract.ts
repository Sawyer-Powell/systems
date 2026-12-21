import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { nvimrpcPlugin } from "./plugin.ts";

export const NVIM_SWITCHES = [
	"read",
	"write",
	"edit",
	"save",
	"info",
	"lock",
	"unlock",
	"locks",
	"attach",
	"detach",
] as const;

export const NvimrpcToolsKind = nvimrpcPlugin.thing("tools", toolSwitches(NVIM_SWITCHES, "nvimrpc"));

/**
 * A visual selection prompt from Neovim: the file and range, the selected
 * text and the person's prompt. The agent still receives the full plain-text
 * prompt (server.ts promptText); this structured copy is what the transcript
 * draws, so the bubble shows the ask rather than the whole envelope.
 */
export type NvimPromptData = {
	readonly file: string;
	readonly start: { readonly line: number; readonly col: number };
	readonly end: { readonly line: number; readonly col: number };
	readonly selection: string;
	readonly prompt: string;
};

/** A selection prompt from Neovim in a session's transcript (see NvimPromptData). */
export const NvimPrompt = nvimrpcPlugin.entry<NvimPromptData>("prompt");
