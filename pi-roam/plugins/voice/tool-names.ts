import { agentKind, agentTool } from "@earendil-works/pi-roam/v1";
import { VoiceToolsKind } from "./contract.ts";

export const VOICE_TOOLS = agentKind(VoiceToolsKind.name);
export const VOICE_RELAY = agentTool(VoiceToolsKind.name, "relay");
