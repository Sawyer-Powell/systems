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
