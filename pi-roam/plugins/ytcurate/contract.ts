import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { ytcuratePlugin } from "./plugin.ts";

export const YT_SWITCHES = [
	"queue-add",
	"queue-status",
	"pref-add",
	"pref-list",
	"pref-remove",
	"rate",
] as const;

export const YtcurateToolsKind = ytcuratePlugin.thing("tools", toolSwitches(YT_SWITCHES, "ytcurate"));
