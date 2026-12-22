
import { bool, method, obj, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { voicePlugin } from "./plugin.ts";

/**
 * The live voice gateway for one session. `attach` asks for a single-use WebSocket
 * address for the given conversation, signed in as the calling person. The socket
 * takes raw 24 kHz mono little-endian Int16 PCM binary frames and JSON control
 * messages (`{type:"mute", muted}`, `{type:"end"}`), and sends PCM audio plus JSON
 * state/notice/transcript messages.
 */
export const Voice = voicePlugin.remote("session-voice", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		attach: method(obj({ conversation: ConversationKey }), obj({ url: str() })),
	},
});

/**
 * The voice relay the session's worker calls: the underlying agent sends a concise
 * spoken message to the live voice call of a conversation (`delivered`: false when
 * no started call is live there or the message could not be sent).
 */
export const VoiceAgent = voicePlugin.remote("agent", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		relay: method(obj({ conversation: ConversationKey, text: str() }), obj({ delivered: bool() })),
	},
});

/** The voice tools the session's agents get, one switch per tool. */
export const VOICE_SWITCHES = ["relay"] as const;

/** The tools kind: one switch per voice tool, seeded in Pi as "Voice tools" with every switch on. */
export const VoiceToolsKind = voicePlugin.thing("tools", toolSwitches(VOICE_SWITCHES, "Voice tools"));

/**
 * A message the voice agent relayed into the session for a person: the person's
 * name and the spoken words, drawn by the plugin's entry renderer.
 */
export type VoiceRelayData = {
	/** The person whose speech the voice agent relayed. */
	readonly person: string;
	readonly name: string;
	/** The spoken request, as the voice agent transcribed it. */
	readonly text: string;
};

/** A person's spoken request relayed by the voice agent in a session's transcript (see `VoiceRelayData`). */
export const VoiceRelay = voicePlugin.entry<VoiceRelayData>("relay");
