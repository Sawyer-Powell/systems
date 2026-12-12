<script>
  import { cancelSchedule, createSchedule } from '../api.js';

  let { schedules = [], activeSessionId = null, onrefresh, onclose } = $props();

  let kind = $state('once');
  let delayMinutes = $state(10);
  let cronExpr = $state('0 9 * * *');
  let label = $state('');
  let prompt = $state('');
  let submitting = $state(false);
  let error = $state('');

  function fmtNext(ms) {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  async function handleCreate(e) {
    e.preventDefault();
    if (!prompt.trim()) return;
    submitting = true;
    error = '';
    try {
      await createSchedule({
        kind,
        session_id: activeSessionId,
        delay_seconds: kind === 'once' ? Math.max(5, Number(delayMinutes) * 60) : undefined,
        cron_expr: kind === 'cron' ? cronExpr.trim() : undefined,
        label: label.trim() || undefined,
        prompt: prompt.trim(),
        notify: true,
      });
      label = '';
      prompt = '';
      await onrefresh?.();
    } catch (err) {
      error = err?.message || 'Failed to create schedule';
    } finally {
      submitting = false;
    }
  }

  async function handleCancel(id) {
    try {
      await cancelSchedule(id);
      await onrefresh?.();
    } catch (err) {
      error = err?.message || 'Failed to cancel schedule';
    }
  }
</script>

<div class="sheet-backdrop" role="presentation" onclick={onclose}>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-label="Agent Schedules"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.key === 'Escape' && onclose?.()}
  >
    <div class="drag-handle" aria-hidden="true"></div>

    <header class="sheet-header">
      <div class="sheet-title">
        <md-icon>schedule</md-icon>
        <span class="md-typescale-title-large">Schedules</span>
      </div>
      <md-icon-button
        aria-label="Close schedules"
        role="button"
        tabindex="0"
        onclick={onclose}
        onkeydown={(e) => e.key === 'Enter' && onclose?.()}
      >
        <md-icon>close</md-icon>
      </md-icon-button>
    </header>

    <div class="sheet-body">
      <p class="hint md-typescale-body-small">
        Agents can schedule themselves with <code>schedule_wakeup</code> &amp; <code>schedule_cron</code>, or you can add one below.
      </p>

      {#if error}
        <div class="error-banner">{error}</div>
      {/if}

      <form class="create-form" onsubmit={handleCreate}>
        <div class="mode-row">
          <button type="button" class="seg-btn" class:active={kind === 'once'} onclick={() => (kind = 'once')}>
            <md-icon>timer</md-icon> One-shot
          </button>
          <button type="button" class="seg-btn" class:active={kind === 'cron'} onclick={() => (kind = 'cron')}>
            <md-icon>update</md-icon> Cron
          </button>
        </div>

        <div class="field-row">
          {#if kind === 'once'}
            <label class="field">
              <span>Wake in (minutes)</span>
              <input type="number" min="1" step="1" bind:value={delayMinutes} />
            </label>
          {:else}
            <label class="field">
              <span>Cron (min hr dom mon dow)</span>
              <input type="text" placeholder="0 9 * * *" bind:value={cronExpr} />
            </label>
          {/if}
          <label class="field">
            <span>Label</span>
            <input type="text" placeholder="Morning briefing" bind:value={label} />
          </label>
        </div>

        <label class="field">
          <span>Prompt</span>
          <textarea rows="2" placeholder="What should the agent do when it wakes up?" bind:value={prompt}></textarea>
        </label>

        <div class="form-actions">
          <md-filled-tonal-button type="submit" disabled={submitting || !prompt.trim()}>
            <md-icon slot="icon">add_alarm</md-icon>
            {submitting ? 'Scheduling...' : 'Add schedule'}
          </md-filled-tonal-button>
        </div>
      </form>

      <div class="list-section">
        <div class="md-typescale-label-large section-heading">
          Active ({schedules.length})
        </div>

        {#if schedules.length === 0}
          <div class="empty-state md-typescale-body-medium">
            No active schedules yet.
          </div>
        {:else}
          <div class="schedule-list">
            {#each schedules as s (s.id)}
              <div class="schedule-card">
                <div class="schedule-info">
                  <div class="schedule-top">
                    <span class="md-typescale-title-small">{s.label}</span>
                    <span class="chip">{s.kind === 'cron' ? s.cron_expr : 'once'}</span>
                  </div>
                  <div class="schedule-prompt">{s.prompt}</div>
                  <div class="schedule-meta">
                    Next: {fmtNext(s.next_run_at)} · Runs: {s.run_count}
                  </div>
                </div>
                <md-icon-button
                  aria-label="Cancel schedule"
                  role="button"
                  tabindex="0"
                  onclick={() => handleCancel(s.id)}
                  onkeydown={(e) => e.key === 'Enter' && handleCancel(s.id)}
                >
                  <md-icon>delete</md-icon>
                </md-icon-button>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .sheet-backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding: 0;
  }

  @media (min-width: 680px) {
    .sheet-backdrop {
      align-items: center;
      padding: 24px;
    }
  }

  .sheet {
    width: 100%;
    max-width: 540px;
    max-height: 88dvh;
    background: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface);
    border-radius: 28px 28px 0 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding-bottom: env(safe-area-inset-bottom);
    box-shadow: 0 -4px 28px rgba(0, 0, 0, 0.28);
  }

  .drag-handle {
    width: 36px;
    height: 4px;
    border-radius: 999px;
    background: var(--md-sys-color-outline-variant);
    margin: 10px auto 2px;
    flex-shrink: 0;
  }

  @media (min-width: 680px) {
    .sheet {
      border-radius: 28px;
      border: 1px solid var(--md-sys-color-outline-variant);
    }
    .drag-handle {
      display: none;
    }
  }

  .sheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px 10px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .sheet-title {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--md-sys-color-primary);
  }

  .sheet-title span {
    color: var(--md-sys-color-on-surface);
  }

  .sheet-body {
    padding: 16px 16px 24px;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
    gap: 16px;
    -webkit-overflow-scrolling: touch;
  }

  .hint {
    margin: 0;
    color: var(--md-sys-color-on-surface-variant);
    line-height: 1.45;
  }

  .hint code {
    font-family: var(--md-ref-typeface-mono);
    font-size: 0.84em;
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--md-sys-color-surface-container-high);
  }

  .error-banner {
    padding: 10px 14px;
    border-radius: 12px;
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    font-size: 0.88rem;
  }

  .create-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    border-radius: 20px;
    background: var(--md-sys-color-surface-container);
    min-width: 0;
  }

  .mode-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .seg-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 40px;
    padding: 8px 10px;
    border-radius: 999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font: inherit;
    font-size: 0.86rem;
    font-weight: 500;
    cursor: pointer;
    min-width: 0;
  }

  .seg-btn md-icon {
    --md-icon-size: 18px;
    flex-shrink: 0;
  }

  .seg-btn.active {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    border-color: transparent;
  }

  .field-row {
    display: grid;
    grid-template-columns: 1fr;
    gap: 10px;
    min-width: 0;
  }

  @media (min-width: 480px) {
    .field-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
    min-width: 0;
  }

  /* 16px prevents iOS Safari auto-zoom on input focus */
  .field input,
  .field textarea {
    width: 100%;
    min-width: 0;
    font: inherit;
    font-size: 16px;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    outline: none;
    resize: vertical;
  }

  .field input:focus,
  .field textarea:focus {
    border-color: var(--md-sys-color-primary);
  }

  .form-actions {
    display: flex;
    justify-content: flex-end;
  }

  .section-heading {
    color: var(--md-sys-color-on-surface-variant);
    margin-bottom: 8px;
  }

  .empty-state {
    text-align: center;
    padding: 20px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .schedule-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .schedule-card {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 12px 8px 12px 14px;
    border-radius: 16px;
    background: var(--md-sys-color-surface-container);
  }

  .schedule-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .schedule-top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .chip {
    font-family: var(--md-ref-typeface-mono);
    font-size: 0.72rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
  }

  .schedule-prompt {
    font-size: 0.86rem;
    color: var(--md-sys-color-on-surface-variant);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .schedule-meta {
    font-size: 0.75rem;
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
