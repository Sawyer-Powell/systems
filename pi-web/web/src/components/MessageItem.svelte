<script>
  import { marked } from 'marked';

  let { message } = $props();

  marked.setOptions({
    breaks: true,
    gfm: true,
  });

  function renderMarkdown(text) {
    if (!text) return '';
    return marked.parse(text);
  }

  function formatToolArgs(args) {
    if (!args) return '';
    if (typeof args === 'string') return args;
    try {
      return JSON.stringify(args, null, 2);
    } catch {
      return String(args);
    }
  }

  let isUser = $derived(message.role === 'user');
  let isToolResult = $derived(message.role === 'toolResult');
</script>

{#if isUser}
  <div class="row user-row">
    <div class="bubble user-bubble">
      {#if message.images && message.images.length > 0}
        <div class="user-images">
          {#each message.images as imgSrc, i (i)}
            <img class="user-image" src={imgSrc} alt="" />
          {/each}
        </div>
      {/if}
      {#if message.text}
        <div class="user-text">{message.text}</div>
      {/if}
    </div>
  </div>
{:else if !isToolResult}
  <div class="row assistant-row">
    <div class="avatar" aria-hidden="true">
      <md-icon>auto_awesome</md-icon>
    </div>
    <div class="assistant-stack">
      {#if message.thinking}
        <details class="card thinking-card">
          <summary class="card-summary">
            <md-icon class="card-icon">psychology</md-icon>
            <span class="card-label">Thinking</span>
            <md-icon class="chevron">expand_more</md-icon>
          </summary>
          <pre class="card-body">{message.thinking}</pre>
        </details>
      {/if}

      {#if message.toolCalls && message.toolCalls.length > 0}
        <div class="tools-list">
          {#each message.toolCalls as tc (tc.id)}
            <details class="card tool-card" class:tool-error={tc.isError}>
              <summary class="card-summary">
                {#if tc.status === 'running'}
                  <md-circular-progress indeterminate class="tool-spinner"></md-circular-progress>
                {:else if tc.isError}
                  <md-icon class="card-icon error-icon">error</md-icon>
                {:else}
                  <md-icon class="card-icon done-icon">check_circle</md-icon>
                {/if}
                <span class="tool-name">{tc.name}</span>
                {#if tc.durationMs != null}
                  <span class="tool-meta">{Math.round(tc.durationMs)}ms</span>
                {/if}
                <md-icon class="chevron">expand_more</md-icon>
              </summary>
              <div class="tool-details">
                {#if tc.args}
                  <div class="tool-section-label">Input</div>
                  <pre class="card-body">{formatToolArgs(tc.args)}</pre>
                {/if}
                {#if tc.result}
                  <div class="tool-section-label">Output</div>
                  <pre class="card-body">{tc.result}</pre>
                {/if}
              </div>
            </details>
          {/each}
        </div>
      {/if}

      {#if message.text || message.streaming}
        <div class="bubble assistant-bubble">
          {#if message.text}
            <div class="md-prose">{@html renderMarkdown(message.text)}</div>
          {:else}
            <div class="typing-row" aria-label="Agent is working">
              <div class="typing-dots">
                <span></span><span></span><span></span>
              </div>
              <span class="typing-label">Pi is working...</span>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .row {
    display: flex;
    gap: 10px;
    width: 100%;
    min-width: 0;
    animation: fade-in 180ms var(--md-sys-motion-easing-standard);
  }

  @keyframes fade-in {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .user-row {
    justify-content: flex-end;
  }

  .assistant-row {
    justify-content: flex-start;
    align-items: flex-start;
  }

  /* Hide side avatar on narrow phones to maximize readable chat width */
  .avatar {
    display: none;
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    place-items: center;
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    margin-top: 2px;
  }

  @media (min-width: 640px) {
    .avatar {
      display: grid;
    }
  }

  .avatar md-icon {
    --md-icon-size: 18px;
  }

  .assistant-stack {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    flex: 1;
    max-width: 100%;
  }

  .bubble {
    padding: 12px 15px;
    border-radius: 20px;
    min-width: 0;
    max-width: 100%;
  }

  .user-bubble {
    max-width: min(86%, 560px);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-bottom-right-radius: 6px;
  }

  .user-images {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }

  .user-images:only-child {
    margin-bottom: 0;
  }

  .user-image {
    max-width: min(72vw, 320px);
    max-height: 220px;
    border-radius: 12px;
    display: block;
    object-fit: cover;
  }

  .user-text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.95rem;
    line-height: 1.5;
  }

  /* Material 3 tonal surface container (no heavy border clutter) */
  .assistant-bubble {
    background: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface);
    border-radius: 20px;
  }

  .tools-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .card {
    border-radius: 14px;
    background: var(--md-sys-color-surface-container);
    overflow: hidden;
    min-width: 0;
  }

  .tool-error {
    background: color-mix(in srgb, var(--md-sys-color-error-container) 45%, var(--md-sys-color-surface-container));
  }

  .card-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    min-height: 40px;
    cursor: pointer;
    user-select: none;
    list-style: none;
    color: var(--md-sys-color-on-surface-variant);
  }

  .card-summary::-webkit-details-marker {
    display: none;
  }

  .card-icon {
    --md-icon-size: 18px;
    flex-shrink: 0;
  }

  .card-label {
    font-size: 0.84rem;
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
  }

  .chevron {
    --md-icon-size: 18px;
    margin-left: auto;
    flex-shrink: 0;
    opacity: 0.7;
    transition: transform 180ms var(--md-sys-motion-easing-standard);
  }

  details[open] > .card-summary .chevron {
    transform: rotate(180deg);
  }

  .done-icon {
    color: var(--md-sys-color-primary);
  }

  .error-icon {
    color: var(--md-sys-color-error);
  }

  .tool-spinner {
    --md-circular-progress-size: 18px;
    flex-shrink: 0;
  }

  .tool-name {
    font-family: var(--md-ref-typeface-mono);
    font-size: 0.82rem;
    font-weight: 500;
    color: var(--md-sys-color-on-surface);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tool-meta {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
    margin-left: auto;
    padding-right: 4px;
  }

  .tool-meta + .chevron {
    margin-left: 0;
  }

  .tool-details {
    padding: 0 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .tool-section-label {
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--md-sys-color-on-surface-variant);
  }

  .card-body {
    margin: 0;
    padding: 9px 10px;
    border-radius: 10px;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-ref-typeface-mono);
    font-size: 0.78rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 220px;
    overflow: auto;
  }

  .thinking-card .card-body {
    margin: 0 12px 12px;
  }

  .typing-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 0;
  }

  .typing-label {
    font-size: 0.85rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .typing-dots {
    display: flex;
    gap: 5px;
  }

  .typing-dots span {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--md-sys-color-primary);
    opacity: 0.4;
    animation: pulse 1.2s ease-in-out infinite;
  }

  .typing-dots span:nth-child(2) { animation-delay: 0.2s; }
  .typing-dots span:nth-child(3) { animation-delay: 0.4s; }

  @keyframes pulse {
    0%, 100% { opacity: 0.3; transform: scale(0.85); }
    50% { opacity: 1; transform: scale(1.1); }
  }
</style>
