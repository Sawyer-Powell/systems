// The session-namer plugin on the server: the page's "Regenerate session title" command calls it, and it forwards
// the call to the session's worker (the server alone may call the worker's `SessionTitles`).

import {
	type Admission,
	type AdmitSelf,
	allow,
	deny,
	defineFacet,
	type PiRoamPrincipal,
	type SessionId,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, givesTo, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionTitles, SessionTitlesUi } from "./contract.ts";
import { sessionNamesPlugin } from "./plugin.ts";

/** A present caller's admission: one value, so an unchanged one re-admits nobody. */
const PRESENT: Admission<Record<string, never>> = allow({});
const NOT_HERE: Admission<never> = deny("sawyer.session-names: not present in this session", "You are not in this session.");

function admitPresent(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const answers = givesTo(self, session, callerOfPrincipal(principal));
	return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? PRESENT : NOT_HERE));
}

export default defineFacet((host, _self) => {
	host.serve(
		SessionTitlesUi,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				regenerate: async (_args, ctx) =>
					await runtime.value.host.root(async (root) => {
						const ref = await root.get(SessionTitles, { session });
						try {
							return await ref.regenerate({}, root);
						} finally {
							ref.release();
						}
					}, ctx),
			};
		},
		{ admit: admitPresent },
	);
});
