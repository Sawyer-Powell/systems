// The session-namer plugin's contract: its remote objects, for regeneration on demand.

import { method, obj, Server, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { sessionNamesPlugin } from "./plugin.ts";

/**
 * Regenerates the session's title from its first message (the named session's worker serves it, for the server alone):
 * one cheap no-thinking DeepSeek call, then the session is renamed. Answers the new name, `""` when none was made.
 */
export const SessionTitles = sessionNamesPlugin.remote("titles", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		regenerate: method(obj({}), obj({ name: str() })),
	},
});

/** The page's way to regenerate a session's title: the server forwards it to the session's worker. */
export const SessionTitlesUi = sessionNamesPlugin.remote("titles-ui", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		regenerate: method(obj({}), obj({ name: str() })),
	},
});
