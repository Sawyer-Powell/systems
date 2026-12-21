# Live Voice for Pi Roam

Adds a compact **Go Live** microphone button to Pi Roam's composers, on the new-chat start screen and in every session composer. Pressing it opens a live voice call (Codex Live via `pi-codex-voice`) in a session (creating one from the start screen if needed) and delegates spoken requests into that session's conversation, reading Pi's final answers back aloud.

Spoken requests arrive in the session marked as a voice relay (`Pi Voice`, a `<voice-relay from="…">` block) rather than as a typed message, and are drawn as "Voice relay from …" in the transcript. The underlying agent answers the voice agent through the `sawyer__voice__tools__relay` tool with a short spoken message; chat answers are not read aloud automatically.

Requires `@howaboua/pi-live-voice` and an `openai-codex` login in the real user's `~/.pi/agent`.
