import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { YT_SWITCHES, YtcurateToolsKind } from "./contract.ts";
import { ytcurateTools } from "./tools.ts";

export default defineFacet((_host, self) => {
	switchedTools(self, YtcurateToolsKind, ytcurateTools());
	switchesTools(self, YtcurateToolsKind, {
		description:
			"Personal YouTube curation: queue videos for download into Jellyfin, inspect the queue, manage durable preference rules, and rate videos.",
		instructions:
			"Use these tools rather than shelling out to yt-dlp for queueing. The user's ytcurate project lives at /home/sawyer/repos/ytcurate.",
		names: YT_SWITCHES,
		seed: "ytcurate",
	});
});
