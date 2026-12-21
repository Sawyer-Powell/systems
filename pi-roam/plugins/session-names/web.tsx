// The session-namer plugin's page facet: a session composer part that mounts the "Regenerate session title" command
// (Cmd+K) while the reader may rename the session.

import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { type Command, command, EditIcon, useAction, useCommand, useHeld } from "@earendil-works/pi-roam/v1/web";
import { usePlaceActs } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { SessionTitlesUi } from "./contract.ts";
import { messages } from "./messages.ts";
import { sessionNamesPlugin } from "./plugin.ts";

/** Regenerate session title: one cheap model call on the first message names the session again. */
export const RegenerateTitle: Command = {
	id: sessionNamesPlugin.id("regenerate-title"),
	title: messages.message("regenerateTitle"),
	icon: EditIcon,
};

export default defineFacet((_host, self) => {
	command(self, RegenerateTitle);
	composerPart(self, {
		slot: "controls",
		part: sessionNamesPlugin.id("title-command"),
		component: TitleCommand,
	});
});

/** A composer part that renders nothing and mounts Regenerate title's handler where the reader may rename. */
function TitleCommand({ where }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return <SessionTitleCommand session={where.session} />;
}

function SessionTitleCommand({ session }: { readonly session: SessionId }) {
	const acts = usePlaceActs(session);
	const hold = useHeld(SessionTitlesUi, { session }, []);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	useCommand(
		RegenerateTitle,
		acts?.rename === true && hold.kind === "ready"
			? () => action.run((ctx) => hold.held.plain.regenerate({}, ctx))
			: undefined,
	);
	return null;
}
