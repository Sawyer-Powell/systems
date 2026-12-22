// Default-on local sandbox for Pi coding tools: rewrite local bash calls through `pi-sandbox` (bubblewrap) and
// refuse read/write/edit paths that leave the session folder. See README.md and
// openspec/changes/pi-agent-sandbox-mvp/design.md.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { sandboxPlugin } from "./plugin.ts";
import { canonicalPath, isInside, isLocalFolder, resolveToolPath, wrapBash } from "./policy.ts";

const FILE_TOOLS = new Set(["read", "write", "edit"]);

export default defineFacet((host) => {
	contribute(host, sandboxPlugin.id("gate"), (self) => {
		const harness = self.registry(SessionHarness);
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: sandboxPlugin.id("gate"),
				hooks: [
					hook(ToolTask, {
						beforeTool: async (call, api, context) => {
							const location = await harness.value?.location(conversationKey(api.conversationId), context);
							if (location === undefined) return undefined;
							const folder = String(location.folder);
							if (!isLocalFolder(folder)) return undefined;
							const root = await canonicalPath(folder);
							if (!isLocalFolder(root)) return undefined;

							if (call.name === "bash") {
								const command = call.arguments.command;
								if (typeof command !== "string" || command.length === 0) return undefined;
								return { arguments: { ...call.arguments, command: wrapBash(command, root) } };
							}

							if (FILE_TOOLS.has(call.name)) {
								const path = call.arguments.path;
								if (typeof path !== "string" || path.length === 0) return undefined;
								const target = await resolveToolPath(root, path);
								if (!isInside(root, target)) {
									return { block: `sandbox: ${call.name} path is outside the session folder (${folder})` };
								}
							}

							return undefined;
						},
					}),
				],
			}),
		]);
	});
});
