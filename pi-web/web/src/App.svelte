<script>
  import { onMount, tick } from 'svelte';
  import MessageItem from './components/MessageItem.svelte';
  import SchedulesSheet from './components/SchedulesSheet.svelte';
  import {
    abortSession,
    createSession,
    deleteSession,
    disablePushNotifications,
    enablePushNotifications,
    fetchSession,
    getCurrentPushSubscription,
    listSchedules,
    listSessions,
    sendPrompt,
    sendTestPush,
  } from './api.js';
  import { applyMaterialTheme } from './theme.js';

  let isDark = $state(document.documentElement.dataset.theme === 'dark');
  let drawerOpen = $state(false);
  let schedulesOpen = $state(false);

  let sessions = $state([]);
  let activeSessionId = $state(null);
  let activeSession = $derived(sessions.find((s) => s.id === activeSessionId) || null);
  let messages = $state([]);
  let schedules = $state([]);

  let isStreaming = $state(false);
  let loadingSession = $state(false);
  let draft = $state('');
  let attachments = $state([]); // { id, dataUrl, mimeType }
  let fileInputEl = $state(null);
  let toast = $state('');
  let toastTimer = null;
  let keyboardOpen = $state(false);
  let inputFocused = $state(false);
  let shellHeight = $state('100dvh');
  let composerTight = $derived(keyboardOpen || inputFocused);

  let pushEnabled = $state(false);
  let pushBusy = $state(false);

  let eventSource = null;
  let scrollEl = $state(null);
  let textareaEl = $state(null);

  let showWorkingPill = $derived(
    isStreaming &&
      !(messages.length > 0 && messages[messages.length - 1].role === 'assistant' && messages[messages.length - 1].streaming),
  );

  let isEmpty = $derived(!loadingSession && messages.length === 0);

  function showToast(msg) {
    toast = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = '';
    }, 3500);
  }

  function toggleTheme() {
    isDark = !isDark;
    applyMaterialTheme(isDark);
  }

  function extractText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((b) => b && b.type === 'text' && b.text)
      .map((b) => b.text)
      .join('');
  }

  function extractImages(content) {
    if (!Array.isArray(content)) return [];
    return content
      .filter((b) => b && b.type === 'image' && b.data)
      .map((b) => `data:${b.mimeType || 'image/png'};base64,${b.data}`);
  }

  function extractThinking(content) {
    if (!Array.isArray(content)) return '';
    return content
      .filter((b) => b && b.type === 'thinking' && b.thinking)
      .map((b) => b.thinking)
      .join('\n');
  }

  function extractToolCalls(content) {
    if (!Array.isArray(content)) return [];
    return content
      .filter((b) => b && b.type === 'toolCall')
      .map((b) => ({
        id: b.id,
        name: b.name,
        args: b.arguments,
        status: 'done',
        result: '',
        isError: false,
        durationMs: null,
      }));
  }

  function normalizeHistory(rawMessages) {
    const out = [];
    const toolMap = new Map();

    for (let i = 0; i < rawMessages.length; i++) {
      const m = rawMessages[i];
      if (!m || !m.role) continue;

      if (m.role === 'toolResult') {
        const tc = toolMap.get(m.toolCallId);
        if (tc) {
          tc.result = extractText(m.content);
          tc.isError = Boolean(m.isError);
          tc.status = 'done';
        }
        continue;
      }

      if (m.role === 'user') {
        out.push({
          id: `hist-${i}`,
          role: 'user',
          text: extractText(m.content),
          images: extractImages(m.content),
          streaming: false,
        });
      } else if (m.role === 'assistant') {
        const toolCalls = extractToolCalls(m.content);
        for (const tc of toolCalls) toolMap.set(tc.id, tc);
        out.push({
          id: `hist-${i}`,
          role: 'assistant',
          text: extractText(m.content),
          thinking: extractThinking(m.content),
          toolCalls,
          streaming: false,
        });
      }
    }
    return out;
  }

  async function scrollToBottom(smooth = false) {
    await tick();
    if (!scrollEl) return;
    scrollEl.scrollTo({
      top: scrollEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }

  function closeStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  function ensureStreamingAssistant() {
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      return last;
    }
    const created = {
      id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      text: '',
      thinking: '',
      toolCalls: [],
      streaming: true,
    };
    messages = [...messages, created];
    return messages[messages.length - 1];
  }

  function connectStream(sessionId) {
    closeStream();
    const es = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/events`);
    eventSource = es;

    es.onmessage = (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (data.type === 'agent_start') {
        isStreaming = true;
        updateLocalSession(sessionId, { status: 'working' });
        scrollToBottom(true);
      } else if (data.type === 'session_status') {
        updateLocalSession(sessionId, { status: data.status });
        if (data.status === 'idle') isStreaming = false;
      } else if (data.type === 'session_renamed') {
        updateLocalSession(sessionId, { title: data.title });
      } else if (data.type === 'message_start') {
        const m = data.message;
        if (m?.role === 'user') {
          const userText = extractText(m.content).trim();
          const userImages = extractImages(m.content);
          // Deduplicate against our optimistic user message even if a streaming placeholder existed
          const alreadyIdx = messages.findLastIndex(
            (x) => x.role === 'user' && x.optimistic && x.text.trim() === userText,
          );
          if (alreadyIdx !== -1) {
            messages[alreadyIdx] = { ...messages[alreadyIdx], optimistic: false, images: userImages.length ? userImages : messages[alreadyIdx].images };
            messages = [...messages];
          } else {
            const last = messages[messages.length - 1];
            if (!(last && last.role === 'user' && last.text.trim() === userText)) {
              messages = [...messages, { id: `u-${Date.now()}`, role: 'user', text: userText, images: userImages, streaming: false }];
              scrollToBottom(true);
            }
          }
        } else if (m?.role === 'assistant') {
          ensureStreamingAssistant();
          scrollToBottom(true);
        }
      } else if (data.type === 'message_update') {
        const evt = data.assistantMessageEvent;
        if (!evt) return;
        const msg = ensureStreamingAssistant();
        if (evt.type === 'text_delta' && evt.delta) {
          msg.text += evt.delta;
          messages = [...messages];
          scrollToBottom(false);
        } else if (evt.type === 'thinking_delta' && evt.delta) {
          msg.thinking += evt.delta;
          messages = [...messages];
        }
      } else if (data.type === 'tool_execution_start') {
        const msg = ensureStreamingAssistant();
        let tc = msg.toolCalls.find((t) => t.id === data.toolCallId);
        if (!tc) {
          tc = { id: data.toolCallId, name: data.toolName, args: data.args, status: 'running', result: '', isError: false };
          msg.toolCalls = [...msg.toolCalls, tc];
        } else {
          tc.name = data.toolName || tc.name;
          tc.args = data.args ?? tc.args;
          tc.status = 'running';
        }
        messages = [...messages];
        scrollToBottom(false);
      } else if (data.type === 'tool_execution_update') {
        const msg = ensureStreamingAssistant();
        const tc = msg.toolCalls.find((t) => t.id === data.toolCallId);
        if (tc && data.partialResult) {
          tc.result = extractText(data.partialResult.content);
          messages = [...messages];
        }
      } else if (data.type === 'tool_execution_end') {
        // Tool results can arrive after message_end, so search recent assistant messages by toolCallId
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.role !== 'assistant' || !m.toolCalls?.length) continue;
          const tc = m.toolCalls.find((t) => t.id === data.toolCallId);
          if (tc) {
            tc.status = 'done';
            tc.isError = Boolean(data.isError);
            tc.durationMs = data.durationMs ?? null;
            if (data.result) tc.result = extractText(data.result.content);
            messages = [...messages];
            break;
          }
        }
        if (['schedule_wakeup', 'schedule_cron', 'cancel_schedule'].includes(data.toolName)) {
          refreshSchedules();
        }
      } else if (data.type === 'message_end') {
        const m = data.message;
        if (m?.role === 'assistant') {
          const msg = ensureStreamingAssistant();
          const finalText = extractText(m.content);
          const finalThinking = extractThinking(m.content);
          if (finalText) msg.text = finalText;
          if (finalThinking) msg.thinking = finalThinking;
          msg.streaming = false;
          // Drop completely empty assistant shell if no text/thinking/tools were emitted
          if (!msg.text && !msg.thinking && (!msg.toolCalls || msg.toolCalls.length === 0)) {
            messages = messages.filter((x) => x.id !== msg.id);
          } else {
            messages = [...messages];
          }
          if (finalText) {
            updateLocalSession(sessionId, { last_preview: finalText.slice(0, 120), updated_at: Date.now() });
          }
          scrollToBottom(false);
        }
      } else if (data.type === 'agent_settled') {
        isStreaming = false;
        messages = messages
          .map((m) => (m.streaming ? { ...m, streaming: false } : m))
          .filter((m) => m.role === 'user' || m.text || m.thinking || (m.toolCalls && m.toolCalls.length > 0));
        updateLocalSession(sessionId, { status: 'idle', updated_at: Date.now() });
        refreshSchedules();
      }
    };
  }

  function updateLocalSession(id, patch) {
    sessions = sessions.map((s) => (s.id === id ? { ...s, ...patch } : s));
  }

  async function refreshSessions() {
    const res = await listSessions();
    sessions = res.sessions || [];
  }

  async function refreshSchedules() {
    try {
      const res = await listSchedules(false);
      schedules = res.schedules || [];
    } catch {
      // ignore
    }
  }

  async function selectSession(id) {
    if (!id) return;
    drawerOpen = false;
    activeSessionId = id;
    loadingSession = true;
    messages = [];
    isStreaming = false;

    const url = new URL(window.location.href);
    url.searchParams.set('session', id);
    window.history.replaceState({}, '', url);

    try {
      const data = await fetchSession(id);
      if (data.session) updateLocalSession(id, data.session);
      messages = normalizeHistory(data.messages || []);
      isStreaming = Boolean(data.state?.isStreaming);
      connectStream(id);
      await scrollToBottom(false);
    } catch (err) {
      showToast(err?.message || 'Failed to load session');
    } finally {
      loadingSession = false;
    }
  }

  async function handleNewSession() {
    try {
      const { session } = await createSession();
      sessions = [session, ...sessions];
      await selectSession(session.id);
      textareaEl?.focus();
    } catch (err) {
      showToast(err?.message || 'Failed to create chat');
    }
  }

  async function handleDeleteSession(id, e) {
    e.stopPropagation();
    try {
      await deleteSession(id);
      sessions = sessions.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        closeStream();
        if (sessions.length > 0) {
          await selectSession(sessions[0].id);
        } else {
          await handleNewSession();
        }
      }
    } catch (err) {
      showToast(err?.message || 'Failed to delete chat');
    }
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('Could not read file'));
      reader.readAsDataURL(file);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
    if (files.length === 0) return;
    const MAX_IMAGES = 4;
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    if (attachments.length + files.length > MAX_IMAGES) {
      showToast(`Max ${MAX_IMAGES} images per message`);
      files.splice(MAX_IMAGES - attachments.length);
      if (files.length === 0) return;
    }
    for (const file of files) {
      if (file.size > MAX_IMAGE_BYTES) {
        showToast('Image too large (max 10 MB)');
        continue;
      }
      try {
        const dataUrl = await readFileAsDataURL(file);
        attachments = [
          ...attachments,
          { id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, dataUrl, mimeType: file.type || 'image/png' },
        ];
      } catch {
        showToast('Could not read image');
      }
    }
  }

  function handlePaste(e) {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      handleFiles(files);
    }
  }

  function removeAttachment(id) {
    attachments = attachments.filter((a) => a.id !== id);
  }

  async function handleSend() {
    const text = draft.trim();
    if (!text && attachments.length === 0) return;
    if (!activeSessionId) {
      await handleNewSession();
    }
    const targetId = activeSessionId;
    draft = '';
    await tick();
    resizeTextarea();

    const images = attachments.map((a) => {
      const match = a.dataUrl.match(/^data:([^;]+);base64,(.*)$/);
      return { type: 'image', mimeType: a.mimeType, data: match ? match[2] : '' };
    }).filter((i) => i.data);
    const optimisticImages = attachments.map((a) => a.dataUrl);
    attachments = [];

    messages = [
      ...messages,
      { id: `u-${Date.now()}`, role: 'user', text, images: optimisticImages, streaming: false, optimistic: true },
    ];
    await scrollToBottom(true);

    try {
      await sendPrompt(targetId, text, 'steer', images);
    } catch (err) {
      showToast(err?.message || 'Failed to send prompt');
    }
  }

  async function handleAbort() {
    if (!activeSessionId) return;
    try {
      await abortSession(activeSessionId);
      isStreaming = false;
    } catch (err) {
      showToast(err?.message || 'Abort failed');
    }
  }

  async function togglePush() {
    pushBusy = true;
    try {
      if (pushEnabled) {
        await disablePushNotifications();
        pushEnabled = false;
        showToast('Push notifications disabled on this device.');
      } else {
        await enablePushNotifications();
        pushEnabled = true;
        await sendTestPush();
        showToast('Push notifications enabled! Sent a test ping.');
      }
    } catch (err) {
      showToast(err?.message || 'Could not toggle push notifications');
    } finally {
      pushBusy = false;
    }
  }

  function resizeTextarea() {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = Math.min(textareaEl.scrollHeight, 160) + 'px';
  }

  function handleKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      const isTouch = window.matchMedia('(pointer: coarse)').matches;
      if (!isTouch) {
        e.preventDefault();
        handleSend();
      }
    }
  }

  onMount(() => {
    const handleVisibility = async () => {
      if (document.visibilityState === 'hidden') {
        // Close SSE immediately on background/lock so the server knows we aren't
        // actively viewing the chat and will send an iOS Web Push when Pi finishes.
        closeStream();
      } else if (document.visibilityState === 'visible' && activeSessionId) {
        try {
          const data = await fetchSession(activeSessionId);
          if (data.session) updateLocalSession(activeSessionId, data.session);
          messages = normalizeHistory(data.messages || []);
          isStreaming = Boolean(data.state?.isStreaming);
          connectStream(activeSessionId);
          await scrollToBottom(false);
        } catch {
          connectStream(activeSessionId);
        }
        refreshSchedules();
      }
    };

    const handlePageHide = () => closeStream();

    // Keep the app shell pinned to the exact iOS visualViewport height so the
    // top bar never scrolls off-screen and the floating composer sits snugly
    // right above the virtual keyboard without a dead gap.
    const syncViewport = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      shellHeight = `${Math.round(vv.height)}px`;
      const isKb = window.innerHeight - vv.height > 120;
      const wasKb = keyboardOpen;
      keyboardOpen = isKb;
      if (vv.offsetTop > 0) {
        window.scrollTo(0, 0);
      }
      if (isKb && !wasKb) {
        scrollToBottom(false);
      }
    };

    syncViewport();
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    (async () => {
      try {
        const sub = await getCurrentPushSubscription();
        pushEnabled = Boolean(sub);
      } catch {
        pushEnabled = false;
      }

      await Promise.all([refreshSessions(), refreshSchedules()]);
      const urlSession = new URL(window.location.href).searchParams.get('session');
      if (urlSession && sessions.some((s) => s.id === urlSession)) {
        await selectSession(urlSession);
      } else if (sessions.length > 0) {
        await selectSession(sessions[0].id);
      } else {
        await handleNewSession();
      }
    })();

    return () => {
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      closeStream();
    };
  });
</script>

<div class="shell" class:keyboard-open={composerTight} style:height={shellHeight}>
  {#if drawerOpen}
    <div class="drawer-scrim" role="presentation" onclick={() => (drawerOpen = false)}></div>
  {/if}

  <aside class="drawer" class:open={drawerOpen}>
    <div class="drawer-top">
      <div class="brand">
        <div class="brand-mark">
          <md-icon>terminal</md-icon>
        </div>
        <div class="brand-copy">
          <span class="md-typescale-title-large">Pi</span>
          <span class="brand-sub">Shared Agent Core</span>
        </div>
      </div>
      <md-filled-tonal-button
        class="new-btn"
        role="button"
        tabindex="0"
        onclick={handleNewSession}
        onkeydown={(e) => e.key === 'Enter' && handleNewSession()}
      >
        <md-icon slot="icon">add</md-icon>
        New chat
      </md-filled-tonal-button>
    </div>

    <nav class="session-list" aria-label="Chat sessions">
      {#each sessions as s (s.id)}
        <div
          class="session-item"
          class:active={s.id === activeSessionId}
          role="button"
          tabindex="0"
          onclick={() => selectSession(s.id)}
          onkeydown={(e) => e.key === 'Enter' && selectSession(s.id)}
        >
          <div class="session-row-top">
            {#if s.status === 'working'}
              <span class="status-dot working" title="Working"></span>
            {:else}
              <span class="status-dot" title="Idle"></span>
            {/if}
            <span class="session-title">{s.title}</span>
            <button
              type="button"
              class="del-btn"
              aria-label="Delete chat"
              onclick={(e) => handleDeleteSession(s.id, e)}
            >
              <md-icon>close</md-icon>
            </button>
          </div>
          {#if s.last_preview}
            <div class="session-preview">{s.last_preview}</div>
          {/if}
        </div>
      {/each}
    </nav>

    <div class="drawer-footer">
      <button type="button" class="footer-pill" onclick={() => { drawerOpen = false; schedulesOpen = true; refreshSchedules(); }}>
        <md-icon>schedule</md-icon>
        <span>Schedules</span>
        {#if schedules.length > 0}
          <span class="badge">{schedules.length}</span>
        {/if}
      </button>
    </div>
  </aside>

  <div class="main">
    <header class="top-bar">
      <div class="top-left">
        <md-icon-button
          class="menu-btn"
          aria-label="Open chats"
          role="button"
          tabindex="0"
          onclick={() => (drawerOpen = !drawerOpen)}
          onkeydown={(e) => e.key === 'Enter' && (drawerOpen = !drawerOpen)}
        >
          <md-icon>menu</md-icon>
        </md-icon-button>
        <div class="header-titles">
          <span class="md-typescale-title-medium header-title">{activeSession?.title || 'Pi'}</span>
          {#if activeSession?.model}
            <span class="header-model">{activeSession.model}</span>
          {/if}
        </div>
      </div>

      <div class="top-actions">
        <div class="icon-badge-wrap">
          <md-icon-button
            aria-label="Schedules"
            title="Schedules"
            role="button"
            tabindex="0"
            onclick={() => { schedulesOpen = true; refreshSchedules(); }}
            onkeydown={(e) => e.key === 'Enter' && ((schedulesOpen = true), refreshSchedules())}
          >
            <md-icon>schedule</md-icon>
          </md-icon-button>
          {#if schedules.length > 0}
            <span class="icon-dot" aria-hidden="true"></span>
          {/if}
        </div>

        <md-icon-button
          aria-label={pushEnabled ? 'Disable push notifications' : 'Enable push notifications'}
          title={pushEnabled ? 'Push notifications on' : 'Enable iPhone push notifications'}
          role="button"
          tabindex="0"
          disabled={pushBusy}
          onclick={togglePush}
          onkeydown={(e) => e.key === 'Enter' && togglePush()}
        >
          <md-icon class:push-active={pushEnabled}>
            {pushEnabled ? 'notifications_active' : 'notifications_none'}
          </md-icon>
        </md-icon-button>

        <md-icon-button
          aria-label="Toggle dark theme"
          title="Toggle dark theme"
          role="button"
          tabindex="0"
          onclick={toggleTheme}
          onkeydown={(e) => e.key === 'Enter' && toggleTheme()}
        >
          <md-icon>{isDark ? 'light_mode' : 'dark_mode'}</md-icon>
        </md-icon-button>
      </div>
    </header>

    {#if isStreaming}
      <md-linear-progress indeterminate class="top-progress"></md-linear-progress>
    {/if}

    <main class="messages-scroll" bind:this={scrollEl}>
      <div class="messages-inner">
        {#if loadingSession}
          <div class="center-state">
            <md-circular-progress indeterminate></md-circular-progress>
          </div>
        {:else if messages.length === 0}
          <div class="empty-state">
            <div class="welcome-card">
            <div class="welcome-icon">
              <md-icon>auto_awesome</md-icon>
            </div>
            <h1 class="md-typescale-headline-small">What should Pi work on?</h1>
            <p class="md-typescale-body-medium welcome-sub">
              Runs your shared NixOS Pi core with full tools, MCP, subagents, and self-scheduling wakeups.
            </p>
            <div class="quick-chips">
              <button type="button" class="quick-chip" onclick={() => { draft = 'Check my system status and remind me in 10 minutes with a summary.'; textareaEl?.focus(); }}>
                <md-icon>alarm</md-icon> Schedule a wakeup
              </button>
              <button type="button" class="quick-chip" onclick={() => { draft = 'List my active schedules.'; handleSend(); }}>
                <md-icon>event_repeat</md-icon> List schedules
              </button>
            </div>
            </div>
            <div class="empty-composer">
              {@render composer()}
            </div>
          </div>
        {:else}
          {#each messages as msg (msg.id)}
            <MessageItem message={msg} />
          {/each}
          {#if showWorkingPill}
            <MessageItem message={{ id: 'working-pill', role: 'assistant', text: '', thinking: '', toolCalls: [], streaming: true }} />
          {/if}
        {/if}
      </div>
    </main>

    {#if !isEmpty}
      <footer class="composer-wrap" class:keyboard-open={composerTight}>
        {@render composer()}
      </footer>
    {/if}

    {#snippet composer()}
      <div class="composer">
        {#if attachments.length > 0}
          <div class="attachment-strip">
            {#each attachments as att (att.id)}
              <div class="attachment">
                <img class="attachment-thumb" src={att.dataUrl} alt="" />
                <button
                  type="button"
                  class="attachment-remove"
                  aria-label="Remove image"
                  onclick={() => removeAttachment(att.id)}
                >
                  <md-icon>close</md-icon>
                </button>
              </div>
            {/each}
          </div>
        {/if}
        <div class="composer-row">
          <button
            type="button"
            class="attach-btn"
            aria-label="Attach image"
            title="Attach image"
            onmousedown={(e) => e.preventDefault()}
            onclick={() => fileInputEl?.click()}
          >
            <md-icon>image</md-icon>
          </button>
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            bind:this={fileInputEl}
            onchange={(e) => { handleFiles(e.currentTarget.files); e.currentTarget.value = ''; }}
          />
          <textarea
            bind:this={textareaEl}
            bind:value={draft}
            rows="1"
            placeholder={isStreaming ? 'Steer the agent...' : 'Message Pi...'}
            onfocus={() => { inputFocused = true; scrollToBottom(false); }}
            onblur={() => { inputFocused = false; }}
            oninput={resizeTextarea}
            onpaste={handlePaste}
            onkeydown={handleKeydown}
          ></textarea>

        {#if isStreaming}
          <button
            type="button"
            class="stop-btn"
            aria-label="Stop"
            title="Stop"
            onmousedown={(e) => e.preventDefault()}
            onclick={handleAbort}
          >
            <md-icon>stop</md-icon>
          </button>
        {/if}

          <button
            type="button"
            class="send-btn"
            aria-label="Send"
            title="Send"
            disabled={!draft.trim() && attachments.length === 0}
            onmousedown={(e) => e.preventDefault()}
            onclick={handleSend}
          >
            <md-icon>arrow_upward</md-icon>
          </button>
        </div>
      </div>
    {/snippet}
  </div>

  {#if schedulesOpen}
    <SchedulesSheet
      {schedules}
      {activeSessionId}
      onrefresh={refreshSchedules}
      onclose={() => (schedulesOpen = false)}
    />
  {/if}

  {#if toast}
    <div class="snackbar" role="status">{toast}</div>
  {/if}
</div>

<style>
  .shell {
    position: relative;
    display: flex;
    height: 100%;
    height: 100dvh;
    width: 100%;
    overflow: hidden;
  }

  .drawer-scrim {
    position: fixed;
    inset: 0;
    z-index: 25;
    background: rgba(0, 0, 0, 0.42);
  }

  .drawer {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 30;
    width: min(308px, 84vw);
    background: var(--md-sys-color-surface-container-low);
    border-radius: 0 28px 28px 0;
    box-shadow: 4px 0 28px rgba(0, 0, 0, 0.28);
    display: flex;
    flex-direction: column;
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
    transform: translateX(-105%);
    transition: transform 240ms var(--md-sys-motion-easing-standard);
  }

  .drawer.open {
    transform: translateX(0);
  }

  @media (min-width: 900px) {
    .drawer-scrim { display: none; }
    .drawer {
      position: relative;
      transform: none;
      width: 288px;
      flex-shrink: 0;
      z-index: 2;
      border-radius: 0;
      box-shadow: none;
      border-right: 1px solid var(--md-sys-color-outline-variant);
    }
    .menu-btn { display: none; }
  }

  .drawer-top {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .brand-mark {
    width: 40px;
    height: 40px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .brand-copy {
    display: flex;
    flex-direction: column;
  }

  .brand-sub {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .new-btn {
    width: 100%;
  }

  .session-list {
    flex: 1;
    overflow-y: auto;
    padding: 0 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .session-item {
    padding: 10px 12px;
    border-radius: 14px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 3px;
    transition: background-color 150ms var(--md-sys-motion-easing-standard);
  }

  .session-item:hover {
    background: var(--md-sys-color-surface-container-high);
  }

  .session-item.active {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .session-row-top {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--md-sys-color-outline);
  }

  .session-item.active .status-dot {
    background: var(--md-sys-color-on-secondary-container);
    opacity: 0.65;
  }

  .status-dot.working,
  .session-item.active .status-dot.working {
    background: var(--md-sys-color-primary);
    opacity: 1;
    box-shadow: 0 0 0 3px var(--md-sys-color-primary-container);
  }

  .session-title {
    flex: 1;
    min-width: 0;
    font-size: 0.9rem;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .del-btn {
    background: none;
    border: none;
    padding: 2px;
    cursor: pointer;
    color: inherit;
    opacity: 0.55;
    display: grid;
    place-items: center;
    border-radius: 50%;
  }

  .del-btn:hover { opacity: 1; }
  .del-btn md-icon { --md-icon-size: 16px; }

  .session-preview {
    font-size: 0.76rem;
    opacity: 0.72;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-left: 16px;
  }

  .drawer-footer {
    padding: 12px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .footer-pill {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-size: 0.88rem;
    font-weight: 500;
    cursor: pointer;
  }

  .footer-pill md-icon { --md-icon-size: 20px; color: var(--md-sys-color-primary); }

  .badge {
    margin-left: auto;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.75rem;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .main {
    position: relative;
    z-index: 1;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding-top: env(safe-area-inset-top);
  }

  .top-bar {
    height: 60px;
    flex-shrink: 0;
    padding: 0 max(10px, env(safe-area-inset-right)) 0 max(10px, env(safe-area-inset-left));
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
    background: color-mix(in srgb, var(--md-sys-color-surface) 88%, transparent);
    backdrop-filter: blur(12px);
  }

  .top-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .header-titles {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .header-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .header-model {
    font-family: var(--md-ref-typeface-mono);
    font-size: 0.7rem;
    color: var(--md-sys-color-on-surface-variant);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .top-actions {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  .icon-badge-wrap {
    position: relative;
    display: inline-flex;
  }

  .icon-dot {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--md-sys-color-primary);
    pointer-events: none;
  }

  .push-active {
    color: var(--md-sys-color-primary);
  }

  .top-progress {
    width: 100%;
    --md-linear-progress-track-height: 3px;
  }

  .messages-scroll {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 14px max(12px, env(safe-area-inset-right)) calc(96px + env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    -webkit-overflow-scrolling: touch;
  }

  .shell.keyboard-open .messages-scroll {
    padding-bottom: 84px;
  }

  .messages-inner {
    max-width: 820px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 100%;
  }

  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 28px;
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
    padding: 16px 4px 24px;
  }

  .empty-composer {
    width: 100%;
    display: flex;
    justify-content: center;
  }

  .empty-composer .composer {
    max-width: 560px;
    width: 100%;
  }

  .center-state {
    flex: 1;
    display: grid;
    place-items: center;
  }

  .welcome-card {
    max-width: 460px;
    padding: 28px 24px;
    border-radius: var(--md-sys-shape-corner-extra-large);
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }

  .welcome-card h1 { margin: 4px 0 0; }

  .welcome-icon {
    width: 52px;
    height: 52px;
    border-radius: 16px;
    display: grid;
    place-items: center;
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .welcome-sub {
    margin: 0;
    color: var(--md-sys-color-on-surface-variant);
  }

  .quick-chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 8px;
  }

  .quick-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-size: 0.84rem;
    cursor: pointer;
  }

  .quick-chip md-icon { --md-icon-size: 17px; color: var(--md-sys-color-primary); }

  .composer-wrap {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 10;
    pointer-events: none;
    padding: 20px max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    background: linear-gradient(
      to bottom,
      transparent 0%,
      color-mix(in srgb, var(--md-sys-color-surface) 45%, transparent) 45%,
      color-mix(in srgb, var(--md-sys-color-surface) 88%, transparent) 100%
    );
  }

  .composer-wrap.keyboard-open {
    padding-top: 6px;
    padding-bottom: 6px;
  }

  .composer {
    pointer-events: auto;
    max-width: 820px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 8px 8px 10px;
    border-radius: 28px;
    background: color-mix(in srgb, var(--md-sys-color-surface-container-high) 82%, transparent);
    -webkit-backdrop-filter: blur(22px) saturate(1.4);
    backdrop-filter: blur(22px) saturate(1.4);
    border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 65%, transparent);
    box-shadow:
      0 8px 28px rgba(0, 0, 0, 0.28),
      0 2px 8px rgba(0, 0, 0, 0.14),
      inset 0 1px 0 color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
    transition:
      border-color 180ms var(--md-sys-motion-easing-standard),
      box-shadow 180ms var(--md-sys-motion-easing-standard);
  }

  .composer:focus-within {
    border-color: var(--md-sys-color-primary);
    box-shadow:
      0 10px 32px rgba(0, 0, 0, 0.34),
      0 0 0 1px color-mix(in srgb, var(--md-sys-color-primary) 45%, transparent);
  }

  .composer-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    width: 100%;
    min-width: 0;
  }

  .attachment-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    max-height: 96px;
    overflow-y: auto;
    padding: 0 4px;
  }

  .attachment {
    position: relative;
    width: 60px;
    height: 60px;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--md-sys-color-outline-variant);
    flex-shrink: 0;
  }

  .attachment-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .attachment-remove {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: none;
    background: rgba(0, 0, 0, 0.55);
    color: #fff;
    display: grid;
    place-items: center;
    cursor: pointer;
    padding: 0;
  }

  .attachment-remove md-icon { --md-icon-size: 13px; }

  .attach-btn {
    flex-shrink: 0;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .attach-btn:hover {
    color: var(--md-sys-color-on-surface);
    background: var(--md-sys-color-surface-container-highest);
  }

  .attach-btn md-icon { --md-icon-size: 22px; }

  .send-btn,
  .stop-btn {
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: opacity 150ms var(--md-sys-motion-easing-standard);
  }

  .send-btn {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .stop-btn {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .send-btn:disabled { opacity: 0.38; cursor: default; }
  .send-btn md-icon { --md-icon-size: 24px; }
  .stop-btn md-icon { --md-icon-size: 22px; }

  .composer textarea {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-size: 1rem;
    line-height: 1.45;
    resize: none;
    outline: none;
    padding: 8px 0;
    max-height: 160px;
  }

  .snackbar {
    position: fixed;
    left: 50%;
    bottom: calc(82px + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    z-index: 60;
    padding: 10px 18px;
    border-radius: 12px;
    background: var(--md-sys-color-inverse-surface);
    color: var(--md-sys-color-inverse-on-surface);
    font-size: 0.88rem;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
    max-width: min(90vw, 420px);
    text-align: center;
  }
</style>
