// The voice plugin on a session's worker: the agents' voice relay tool, which speaks a concise message to the user's
// live voice agent (Pi Voice) in this conversation. The live call lives on the server facet (server.ts), which the
// tool reaches through the plugin's `VoiceAgent` remote object.

import { bool, contribute, defineFacet, obj, str, type SessionId } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { VOICE_SWITCHES, VoiceAgent, VoiceToolsKind } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";
import { VOICE_RELAY } from "./tool-names.ts";

const RelayAnswer = obj({ delivered: bool() });

const VOICE_INSTRUCTIONS =
	"Inputs from the plugin sawyer.voice (Pi Voice) with a <voice-relay> block are the user's spoken requests relayed " +
	"by voice. Answer them with the voice relay tool: one or two short plain sentences, no code, markdown, paths or " +
	"lists. Only what you relay is voiced; your chat answer is not read aloud. Relay again for a brief update when useful.";

export default defineFacet((host, self) => {
	contribute(host, voicePlugin.id("agent"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		switchedTools(self, VoiceToolsKind, [relayTool(session)]);
		switchesTools(self, VoiceToolsKind, {
			description:
				"Voice relay: send a concise spoken message to the user's live voice agent (Pi Voice) in this conversation.",
			instructions: VOICE_INSTRUCTIONS,
			names: VOICE_SWITCHES,
			seed: "Voice tools",
		});
	});
});

function relayTool(session: SessionId) {
	return defineTool({
		name: VOICE_RELAY,
		description:
			"Relay a concise spoken message to the user through their live voice agent (Pi Voice) in this conversation. " +
			"Call this whenever an input came from the voice agent (sender plugin sawyer.voice) to give the user your answer " +
			"or a brief progress update. Pass only what should be spoken aloud: one or two short sentences of plain text, no " +
			"code, markdown, file paths or lists (long text is shortened). The voice agent cannot read your chat answer; " +
			"only what you relay here is voiced. Answers { delivered }: false when no live voice call is active in this " +
			"conversation.",
		parameters: obj({
			text: str({ min: 1 }),
		}),
		structuredOutputSchema: RelayAnswer,
		execute: async ({ text }, api, context) => {
			const answer = await chord(
				async (ctx) =>
					(await ctx.get(VoiceAgent, { session })).relay(
						{ conversation: conversationKey(api.conversationId), text },
						ctx,
					),
				context,
			);
			return {
				...answered({ delivered: answer.delivered }),
				output: [
					{
						type: "text" as const,
						text: answer.delivered
							? "Relayed to the voice agent."
							: "No live voice call is active in this conversation; nothing was spoken.",
					},
				],
			};
		},
	});
}
