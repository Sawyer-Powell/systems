import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { YT_SWITCHES, YtcurateToolsKind } from "./contract.ts";
import { ytcuratePlugin } from "./plugin.ts";

const YtcurateSwitches = ytcuratePlugin.thingValue(YtcurateToolsKind, "switches", switchesValue(YT_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, YtcurateToolsKind, YT_SWITCHES, YtcurateSwitches);
});
