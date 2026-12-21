import { agentKind, agentTool } from "@earendil-works/pi-roam/v1";
import { YtcurateToolsKind } from "./contract.ts";

export const YTCURATE_TOOLS = agentKind(YtcurateToolsKind.name);
export const YT_QUEUE_ADD = agentTool(YtcurateToolsKind.name, "queue-add");
export const YT_QUEUE_STATUS = agentTool(YtcurateToolsKind.name, "queue-status");
export const YT_PREF_ADD = agentTool(YtcurateToolsKind.name, "pref-add");
export const YT_PREF_LIST = agentTool(YtcurateToolsKind.name, "pref-list");
export const YT_PREF_REMOVE = agentTool(YtcurateToolsKind.name, "pref-remove");
export const YT_RATE = agentTool(YtcurateToolsKind.name, "rate");
