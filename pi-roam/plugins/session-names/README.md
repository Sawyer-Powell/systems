# Automatic Session Names

Names each new session once, from its first message, with a short title made by a cheap no-thinking LLM call (DeepSeek V4.1 Flash over OpenRouter when available).

The title is set on the first answered run of the session's main conversation, based only on the first message. Later runs never rename the session, so a person or agent can rename it freely afterwards. If no DeepSeek model is offered to the session, the plugin does nothing and the session keeps its usual first-message name.
