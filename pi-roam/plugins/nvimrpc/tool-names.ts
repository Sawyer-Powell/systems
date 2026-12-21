import { agentTool } from "@earendil-works/pi-roam/v1";
import { NvimrpcToolsKind } from "./contract.ts";

export const NVIM_READ = agentTool(NvimrpcToolsKind.name, "read");
export const NVIM_WRITE = agentTool(NvimrpcToolsKind.name, "write");
export const NVIM_EDIT = agentTool(NvimrpcToolsKind.name, "edit");
export const NVIM_SAVE = agentTool(NvimrpcToolsKind.name, "save");
export const NVIM_INFO = agentTool(NvimrpcToolsKind.name, "info");
export const NVIM_LOCK = agentTool(NvimrpcToolsKind.name, "lock");
export const NVIM_UNLOCK = agentTool(NvimrpcToolsKind.name, "unlock");
export const NVIM_LOCKS = agentTool(NvimrpcToolsKind.name, "locks");
export const NVIM_ATTACH = agentTool(NvimrpcToolsKind.name, "attach");
export const NVIM_DETACH = agentTool(NvimrpcToolsKind.name, "detach");
