import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { NVIM_SWITCHES, NvimrpcToolsKind } from "./contract.ts";
import { nvimrpcPlugin } from "./plugin.ts";
import { nvimrpcTools } from "./tools.ts";

export default defineFacet((host, self) => {
	switchesTools(self, NvimrpcToolsKind, {
		description:
			"Neovim: let the agents read and edit running Neovim buffers on couchtop or the MacBook, with visible agent locks.",
		instructions:
			"These tools act on running Neovim buffers over a WebSocket. Edits use Neovim APIs (never keystrokes, cursor moves or mode changes). " +
			"Target a buffer by file path or buf number; when neither is given, the active selection-prompt buffer or current buffer is used. " +
			"Match content, not line numbers; verify by reading back; lock before a multi-edit stretch and unlock when done; expect Sawyer to be typing inside or nearby. " +
			"Visual prompts from Neovim route to the Pi session bound to that Neovim instance; attach binds this session explicitly, and the first read/edit/save/lock call auto-binds an unbound instance. " +
			"While Sawyer's visual-selection prompt is active, edit calls in that session must stay inside the selected range; write is refused.",
		names: NVIM_SWITCHES,
		seed: "nvimrpc",
	});
	contribute(host, nvimrpcPlugin.id("agent"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		switchedTools(part, NvimrpcToolsKind, nvimrpcTools(session));
	});
});
