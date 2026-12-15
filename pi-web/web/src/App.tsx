import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type TouchEvent as ReactTouchEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  ChevronDown,
  Clock,
  Hourglass,
  ImagePlus,
  Loader2,
  MessagesSquare,
  Paperclip,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { MessageItem } from './components/MessageItem';
import { ModelDrawer } from './components/ModelDrawer';
import { SchedulesDrawer } from './components/SchedulesDrawer';
import { SessionsDrawer } from './components/SessionsDrawer';
import {
  abortSession,
  clearQueue,
  createSession,
  deleteSession,
  disablePushNotifications,
  enablePushNotifications,
  fetchSession,
  getCurrentPushSubscription,
  listModels,
  listSchedules,
  listSessions,
  sendPrompt,
  sendTestPush,
  setSessionModel,
} from './lib/api';
import type { ChatMessage, ImageAttachment, MessageBlock, ModelInfo, QueuedItem, Schedule, Session, ToolCall } from './lib/types';
import { haptic, haptics } from './lib/haptics';
import { extractText, extractUserText, extractImages, extractToolCalls, extractBlocks, makeAssistantMessage, syncDerived, ensureStreamingAssistant, hasVisibleContent, normalizeHistory, queueText } from './lib/messages';
import { useKeyboardLift } from './hooks/useKeyboardLift';
import { cn } from './lib/utils';

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function shortModelName(model: string | null | undefined): string {
  if (!model) return '';
  const idx = model.indexOf('/');
  return idx >= 0 ? model.slice(idx + 1) : model;
}

export default function App() {
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);

  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [queued, setQueued] = useState<QueuedItem[]>([]);
  const queuedImageCountsRef = useRef(new Map<string, number>());

  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [composerHeight, setComposerHeight] = useState(72);
  const [showJumpDown, setShowJumpDown] = useState(false);
  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;

  const eventSourceRef = useRef<EventSource | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  }, []);

  const scrollToBottom = useCallback((smooth = false, force = false) => {
    if (!force && !pinnedToBottomRef.current) return;
    if (force) {
      pinnedToBottomRef.current = true;
      setShowJumpDown(false);
    }
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      if (!force && !pinnedToBottomRef.current) return;
      programmaticScrollRef.current = true;
      if (smooth) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const distance = el.scrollHeight - top - el.clientHeight;

    // Immediately unpin the moment the user scrolls upward so we never fight their thumb
    if (!programmaticScrollRef.current && top < lastScrollTopRef.current - 4 && distance > 24) {
      pinnedToBottomRef.current = false;
    } else if (distance <= 36) {
      pinnedToBottomRef.current = true;
    }
    lastScrollTopRef.current = top;

    const shouldShowJump = !pinnedToBottomRef.current && distance > 80 && el.scrollHeight > el.clientHeight + 80;
    setShowJumpDown(shouldShowJump);
  }, []);

  const closeStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const updateLocalSession = useCallback((id: string, patch: Partial<Session>) => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const refreshSchedules = useCallback(async () => {
    try {
      const res = await listSchedules(false);
      setSchedules(res.schedules || []);
    } catch {
      // ignore
    }
  }, []);

  const connectStream = useCallback(
    (sessionId: string) => {
      closeStream();
      const es = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/events`);
      eventSourceRef.current = es;

      // If the stream drops (tailnet blip, server restart) events are lost; when EventSource
      // reconnects, reload history so the UI never silently goes stale.
      let dropped = false;
      es.onerror = () => {
        dropped = true;
      };
      es.onopen = () => {
        if (!dropped) return;
        dropped = false;
        void (async () => {
          try {
            const data = await fetchSession(sessionId);
            if (activeSessionIdRef.current !== sessionId) return;
            if (data.session) updateLocalSession(sessionId, data.session);
            setMessages(normalizeHistory(data.messages || []));
            setIsStreaming(Boolean(data.state?.isStreaming));
            setQueued([]);
            scrollToBottom(false);
          } catch {
            // next reconnect will retry
          }
        })();
      };

      es.onmessage = (ev) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(ev.data);
        } catch {
          return;
        }

        const type = data.type as string | undefined;

        if (type === 'agent_start') {
          setIsStreaming(true);
          updateLocalSession(sessionId, { status: 'working' });
          scrollToBottom(false);
        } else if (type === 'session_status') {
          const status = data.status as Session['status'];
          updateLocalSession(sessionId, { status });
          if (status === 'idle') setIsStreaming(false);
        } else if (type === 'queue_update') {
          const steering = Array.isArray(data.steering) ? data.steering : [];
          const followUp = Array.isArray(data.followUp) ? data.followUp : [];
          const counts = queuedImageCountsRef.current;
          const server: QueuedItem[] = [
            ...steering.map((x, i) => ({ kind: 'steering' as const, x, i })),
            ...followUp.map((x, i) => ({ kind: 'followUp' as const, x, i })),
          ].map(({ kind, x, i }) => {
            const text = queueText(x);
            return { id: `${kind}-${i}-${text.slice(0, 24)}`, text, images: counts.get(text) ?? 0, kind };
          });
          setQueued((prev) => {
            const pool = server.map((q) => q.text);
            const locals = prev
              .filter((q) => q.local && Date.now() - (q.at || 0) < 4000)
              .filter((q) => {
                const idx = pool.indexOf(q.text);
                if (idx !== -1) {
                  pool.splice(idx, 1);
                  return false;
                }
                return true;
              });
            return [...server, ...locals];
          });
        } else if (type === 'session_renamed') {
          updateLocalSession(sessionId, { title: String(data.title || '') });
        } else if (type === 'message_start') {
          const m = data.message as { role?: string; content?: unknown } | undefined;
          if (m?.role === 'user') {
            const userText = extractUserText(m.content);
            const userImages = extractImages(m.content);
            setQueued((prev) => {
              const idx = prev.findIndex((q) => q.text === userText);
              return idx === -1 ? prev : prev.filter((_, j) => j !== idx);
            });
            setMessages((prev) => {
              const idx = prev.findLastIndex(
                (x) => x.role === 'user' && x.optimistic && x.text.trim() === userText,
              );
              if (idx !== -1) {
                const next = [...prev];
                next[idx] = {
                  ...next[idx],
                  optimistic: false,
                  images: userImages.length ? userImages : next[idx].images,
                };
                return next;
              }
              const last = prev[prev.length - 1];
              if (last && last.role === 'user' && last.text.trim() === userText) return prev;
              return [
                ...prev,
                { id: `u-${Date.now()}`, role: 'user', text: userText, images: userImages, streaming: false },
              ];
            });
            scrollToBottom(false);
          } else if (m?.role === 'assistant') {
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.role === 'assistant' && last.streaming) return prev;
              return [...prev, makeAssistantMessage(true)];
            });
            scrollToBottom(false);
          }
        } else if (type === 'message_update') {
          const evt = data.assistantMessageEvent as {
            type?: string;
            delta?: string;
            contentIndex?: number;
            content?: string;
            id?: string;
            toolName?: string;
            toolCall?: { id?: string; name?: string; arguments?: unknown };
          } | undefined;
          const eventType = evt?.type;
          if (!eventType) return;
          const blockEvent = ['text_start', 'text_delta', 'text_end', 'thinking_start', 'thinking_delta', 'thinking_end', 'toolcall_start', 'toolcall_end'].includes(eventType);
          if (!blockEvent) return;
          setMessages((prev) => {
            const { next, msg } = ensureStreamingAssistant(prev);
            const blocks = msg.blocks!;
            const toolCalls = msg.toolCalls!;
            let idx = typeof evt.contentIndex === 'number' && evt.contentIndex >= 0 ? evt.contentIndex : blocks.length;
            if (idx > blocks.length) idx = blocks.length;
            if (eventType.startsWith('text_')) {
              let block = blocks[idx];
              if (!block || block.type !== 'text') {
                block = { type: 'text', text: '' };
                blocks[idx] = block;
              }
              if (eventType === 'text_delta') block.text += evt.delta || '';
              else if (eventType === 'text_end') block.text = evt.content || block.text;
            } else if (eventType.startsWith('thinking_')) {
              let block = blocks[idx];
              if (!block || block.type !== 'thinking') {
                block = { type: 'thinking', text: '' };
                blocks[idx] = block;
              }
              if (eventType === 'thinking_delta') block.text += evt.delta || '';
              else if (eventType === 'thinking_end') block.text = evt.content || block.text;
            } else if (eventType === 'toolcall_start') {
              const toolCallId = String(evt.id || '');
              const toolName = String(evt.toolName || 'tool');
              if (toolCallId) {
                const existing = blocks[idx];
                if (!existing || existing.type !== 'toolCall' || existing.id !== toolCallId) {
                  blocks[idx] = { type: 'toolCall', id: toolCallId };
                }
                const tcIdx = toolCalls.findIndex((t) => t.id === toolCallId);
                if (tcIdx === -1) {
                  toolCalls.push({
                    id: toolCallId,
                    name: toolName,
                    args: undefined,
                    status: 'running',
                    result: '',
                    isError: false,
                  });
                } else {
                  toolCalls[tcIdx] = { ...toolCalls[tcIdx], name: toolName || toolCalls[tcIdx].name };
                }
              }
            } else if (eventType === 'toolcall_end') {
              const finalTc = evt.toolCall || {};
              const candidateBlock = blocks[idx];
              const existingBlock = candidateBlock && candidateBlock.type === 'toolCall' ? candidateBlock : undefined;
              const toolCallId = String(finalTc.id || existingBlock?.id || '');
              if (toolCallId) {
                if (!existingBlock || existingBlock.id !== toolCallId) {
                  blocks[idx] = { type: 'toolCall', id: toolCallId };
                }
                const tcIdx = toolCalls.findIndex((t) => t.id === toolCallId);
                if (tcIdx === -1) {
                  toolCalls.push({
                    id: toolCallId,
                    name: finalTc.name || 'tool',
                    args: finalTc.arguments,
                    status: 'running',
                    result: '',
                    isError: false,
                  });
                } else {
                  toolCalls[tcIdx] = {
                    ...toolCalls[tcIdx],
                    name: finalTc.name || toolCalls[tcIdx].name,
                    args: finalTc.arguments ?? toolCalls[tcIdx].args,
                  };
                }
              }
            }
            next[next.length - 1] = syncDerived(msg);
            return next;
          });
          if (eventType === 'text_delta') scrollToBottom(false);
        } else if (type === 'tool_execution_start') {
          const toolCallId = String(data.toolCallId || '');
          const toolName = String(data.toolName || 'tool');
          setMessages((prev) => {
            let found = false;
            const next = prev.map((m) => {
              if (m.role !== 'assistant' || !m.toolCalls?.some((t) => t.id === toolCallId)) return m;
              found = true;
              const toolCalls = m.toolCalls.map((t) =>
                t.id === toolCallId
                  ? {
                      ...t,
                      name: toolName || t.name,
                      args: data.args ?? t.args,
                      status: 'running' as const,
                    }
                  : t,
              );
              const blocks = m.blocks ? [...m.blocks] : [];
              if (!blocks.some((b) => b.type === 'toolCall' && b.id === toolCallId)) {
                blocks.push({ type: 'toolCall', id: toolCallId });
              }
              return syncDerived({ ...m, blocks, toolCalls });
            });
            if (found) return next;
            const tc: ToolCall = {
              id: toolCallId,
              name: toolName,
              args: data.args,
              status: 'running',
              result: '',
              isError: false,
            };
            const last = next[next.length - 1];
            if (last && last.role === 'assistant') {
              const toolCalls = [...(last.toolCalls || []), tc];
              const blocks = [...(last.blocks || []), { type: 'toolCall' as const, id: toolCallId }];
              next[next.length - 1] = syncDerived({ ...last, blocks, toolCalls });
            } else {
              next.push(makeAssistantMessage(false, [tc], [{ type: 'toolCall', id: toolCallId }]));
            }
            return next;
          });
          scrollToBottom(false);
        } else if (type === 'tool_execution_update') {
          const toolCallId = String(data.toolCallId || '');
          const partial = data.partialResult as { content?: unknown } | undefined;
          if (!partial) return;
          const partialText = extractText(partial.content);
          setMessages((prev) =>
            prev.map((m) => {
              if (m.role !== 'assistant' || !m.toolCalls?.some((t) => t.id === toolCallId)) return m;
              return {
                ...m,
                toolCalls: m.toolCalls.map((t) => (t.id === toolCallId ? { ...t, result: partialText } : t)),
              };
            }),
          );
        } else if (type === 'tool_execution_end') {
          const toolCallId = String(data.toolCallId || '');
          const resultObj = data.result as { content?: unknown } | undefined;
          const resultText = resultObj ? extractText(resultObj.content) : undefined;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.role !== 'assistant' || !m.toolCalls?.some((t) => t.id === toolCallId)) return m;
              return {
                ...m,
                toolCalls: m.toolCalls.map((t) =>
                  t.id === toolCallId
                    ? {
                        ...t,
                        status: 'done',
                        isError: Boolean(data.isError),
                        durationMs: typeof data.durationMs === 'number' ? data.durationMs : t.durationMs,
                        result: resultText !== undefined ? resultText : t.result,
                      }
                    : t,
                ),
              };
            }),
          );
          if (['schedule_wakeup', 'schedule_cron', 'cancel_schedule'].includes(String(data.toolName || ''))) {
            void refreshSchedules();
          }
        } else if (type === 'message_end') {
          const m = data.message as { role?: string; content?: unknown } | undefined;
          if (m?.role === 'assistant') {
            const finalText = extractText(m.content);
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.role === 'assistant' && last.streaming) {
                const finalBlocks = extractBlocks(m.content);
                const blocks = finalBlocks.length ? finalBlocks : last.blocks || [];
                const existingById = new Map((last.toolCalls || []).map((t) => [t.id, t]));
                const finalToolCalls = extractToolCalls(m.content);
                const toolCalls = finalToolCalls.map((tc) => {
                  const existing = existingById.get(tc.id);
                  return existing
                    ? { ...existing, name: tc.name || existing.name, args: tc.args ?? existing.args }
                    : { ...tc, status: 'running' as const };
                });
                for (const existing of last.toolCalls || []) {
                  if (!toolCalls.some((t) => t.id === existing.id)) toolCalls.push(existing);
                }
                const updated = syncDerived({
                  ...last,
                  blocks,
                  toolCalls,
                  streaming: false,
                });
                if (!hasVisibleContent(updated)) {
                  next.pop();
                } else {
                  next[next.length - 1] = updated;
                }
              }
              return next;
            });
            if (finalText) {
              updateLocalSession(sessionId, { last_preview: finalText.slice(0, 120), updated_at: Date.now() });
            }
            scrollToBottom(false);
          }
        } else if (type === 'agent_settled') {
          setIsStreaming(false);
          setQueued([]);
          setMessages((prev) =>
            prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)).filter((m) => hasVisibleContent(m)),
          );
          updateLocalSession(sessionId, { status: 'idle', updated_at: Date.now() });
          void refreshSchedules();
        }
      };
    },
    [closeStream, refreshSchedules, scrollToBottom, updateLocalSession],
  );

  const selectSession = useCallback(
    async (id: string) => {
      if (!id) return;
      setActiveSessionId(id);
      setLoadingSession(true);
      setMessages([]);
      setQueued([]);
      setIsStreaming(false);
      pinnedToBottomRef.current = true;
      setShowJumpDown(false);

      const url = new URL(window.location.href);
      url.searchParams.set('session', id);
      window.history.replaceState({}, '', url);

      try {
        const data = await fetchSession(id);
        if (data.session) updateLocalSession(id, data.session);
        setMessages(normalizeHistory(data.messages || []));
        setIsStreaming(Boolean(data.state?.isStreaming));
        connectStream(id);
        scrollToBottom(false, true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load session');
      } finally {
        setLoadingSession(false);
      }
    },
    [connectStream, scrollToBottom, showToast, updateLocalSession],
  );

  const handleNewSession = useCallback(async () => {
    try {
      const { session } = await createSession();
      setSessions((prev) => [session, ...prev]);
      await selectSession(session.id);
      textareaRef.current?.focus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create chat');
    }
  }, [selectSession, showToast]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      try {
        await deleteSession(id);
        let remaining: Session[] = [];
        setSessions((prev) => {
          remaining = prev.filter((s) => s.id !== id);
          return remaining;
        });
        if (activeSessionIdRef.current === id) {
          closeStream();
          if (remaining.length > 0) {
            await selectSession(remaining[0].id);
          } else {
            await handleNewSession();
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to delete chat');
      }
    },
    [closeStream, handleNewSession, selectSession, showToast],
  );

  const handleOpenModels = useCallback(async () => {
    const id = activeSessionIdRef.current;
    if (!id) return;
    setModelsOpen(true);
    setLoadingModels(true);
    try {
      const res = await listModels(id);
      setModels(res.models || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load models');
    } finally {
      setLoadingModels(false);
    }
  }, [showToast]);

  const handleSelectModel = useCallback(
    async (provider: string, modelId: string) => {
      const id = activeSessionIdRef.current;
      if (!id) return;
      try {
        await setSessionModel(id, provider, modelId);
        updateLocalSession(id, { model: `${provider}/${modelId}` });
        showToast(`Switched to ${modelId}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to switch model');
      }
    },
    [showToast, updateLocalSession],
  );

  const handleFiles = useCallback(
    async (fileList: FileList | null) => {
      const files = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
      if (files.length === 0) return;
      const MAX_IMAGES = 4;
      const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
      const allowed = files.slice(0, Math.max(0, MAX_IMAGES - attachments.length));
      if (allowed.length < files.length) {
        showToast(`Max ${MAX_IMAGES} images per message`);
      }
      for (const file of allowed) {
        if (file.size > MAX_IMAGE_BYTES) {
          showToast('Image too large (max 10 MB)');
          continue;
        }
        try {
          const dataUrl = await readFileAsDataURL(file);
          setAttachments((prev) => [
            ...prev,
            {
              id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              dataUrl,
              mimeType: file.type || 'image/png',
            },
          ]);
        } catch {
          showToast('Could not read image');
        }
      }
    },
    [attachments.length, showToast],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = e.clipboardData?.files;
      if (files && files.length > 0) {
        e.preventDefault();
        void handleFiles(files);
      }
    },
    [handleFiles],
  );

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [draft, resizeTextarea]);

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const text = (overrideText ?? draft).trim();
      if (!text && attachments.length === 0) return;
      haptics.success();

      let targetId = activeSessionIdRef.current;
      if (!targetId) {
        const { session } = await createSession();
        setSessions((prev) => [session, ...prev]);
        setActiveSessionId(session.id);
        connectStream(session.id);
        targetId = session.id;
      }

      const imagesPayload = attachments
        .map((a) => {
          const match = a.dataUrl.match(/^data:([^;]+);base64,(.*)$/);
          return { type: 'image' as const, mimeType: a.mimeType, data: match ? match[2] : '' };
        })
        .filter((i) => i.data);
      const optimisticImages = attachments.map((a) => a.dataUrl);

      setDraft('');
      setAttachments([]);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';

      // While the agent is working the message is queued (steering), not part of the
      // transcript yet: show it as a queued card until Pi actually delivers it.
      let pendingId = '';
      if (isStreaming) {
        pendingId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        queuedImageCountsRef.current.set(text, imagesPayload.length);
        setQueued((prev) => [
          ...prev,
          { id: pendingId, text, images: imagesPayload.length, kind: 'steering', local: true, at: Date.now() },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          { id: `u-${Date.now()}`, role: 'user', text, images: optimisticImages, streaming: false, optimistic: true },
        ]);
        pinnedToBottomRef.current = true;
        scrollToBottom(true, true);
      }

      try {
        await sendPrompt(targetId, text, 'steer', imagesPayload);
      } catch (err) {
        haptics.warning();
        if (pendingId) setQueued((prev) => prev.filter((q) => q.id !== pendingId));
        showToast(err instanceof Error ? err.message : 'Failed to send prompt');
      }
    },
    [attachments, connectStream, draft, isStreaming, scrollToBottom, showToast],
  );

  const openChats = useCallback(() => {
    haptics.light();
    textareaRef.current?.blur();
    setSessionsOpen(true);
  }, []);

  // Swipe up (or tap) the grabber above the composer to open chats. It sits well above the
  // home-indicator zone, so it never competes with iOS's swipe-up-to-home / app switcher.
  const grabberStartYRef = useRef<number | null>(null);
  const grabberLastYRef = useRef<number | null>(null);
  const handleGrabberTouchStart = useCallback((e: ReactTouchEvent<HTMLDivElement>) => {
    const y = e.touches[0]?.clientY ?? null;
    grabberStartYRef.current = y;
    grabberLastYRef.current = y;
  }, []);
  const handleGrabberTouchMove = useCallback((e: ReactTouchEvent<HTMLDivElement>) => {
    grabberLastYRef.current = e.touches[0]?.clientY ?? grabberLastYRef.current;
  }, []);
  const handleGrabberTouchEnd = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      const start = grabberStartYRef.current;
      const last = grabberLastYRef.current;
      grabberStartYRef.current = null;
      grabberLastYRef.current = null;
      if (start !== null && last !== null && start - last > 24) {
        e.preventDefault(); // swallow the synthetic click
        openChats();
      }
    },
    [openChats],
  );

  const handleClearQueue = useCallback(async () => {
    haptics.warning();
    const id = activeSessionIdRef.current;
    if (!id) return;
    try {
      const res = await clearQueue(id);
      const texts = [...(res.data?.steering ?? []), ...(res.data?.followUp ?? [])].map(queueText).filter(Boolean);
      setQueued([]);
      if (texts.length > 0) {
        setDraft((prev) => [...texts, prev].filter(Boolean).join('\n\n'));
        textareaRef.current?.focus();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not clear queue');
    }
  }, [showToast]);

  const handleAbort = useCallback(async () => {
    haptics.warning();
    const id = activeSessionIdRef.current;
    if (!id) return;
    try {
      await abortSession(id);
      setIsStreaming(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Abort failed');
    }
  }, [showToast]);

  const togglePush = useCallback(async () => {
    haptics.selection();
    setPushBusy(true);
    try {
      if (pushEnabled) {
        await disablePushNotifications();
        setPushEnabled(false);
        showToast('Push notifications disabled');
      } else {
        await enablePushNotifications();
        setPushEnabled(true);
        await sendTestPush();
        showToast('Push enabled — sent test ping');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not toggle push');
    } finally {
      setPushBusy(false);
    }
  }, [pushEnabled, showToast]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        const isTouch = window.matchMedia('(pointer: coarse)').matches;
        if (!isTouch) {
          e.preventDefault();
          void handleSend();
        }
      }
    },
    [handleSend],
  );

  // Keep main bottom padding & jump button synced to the floating composer height,
  // and smoothly follow content growth while pinned to bottom.
  useEffect(() => {
    const footerEl = footerRef.current;
    const contentEl = contentRef.current;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === footerEl) {
          setComposerHeight(Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? footerEl.getBoundingClientRect().height));
        } else if (entry.target === contentEl && pinnedToBottomRef.current) {
          scrollToBottom(false, false);
        }
      }
    });
    if (footerEl) ro.observe(footerEl);
    if (contentEl) ro.observe(contentEl);
    return () => ro.disconnect();
  }, [scrollToBottom]);

  useKeyboardLift({ rootRef, footerRef, scrollRef, textareaRef, pinnedToBottomRef, programmaticScrollRef, lastScrollTopRef });

  // Initial load + visibility sync
  useEffect(() => {
    const handleVisibility = async () => {
      const id = activeSessionIdRef.current;
      if (document.visibilityState === 'hidden') {
        // Close SSE immediately on lock/background so the server sends iOS Web Push on settle
        closeStream();
      } else if (document.visibilityState === 'visible' && id) {
        try {
          const data = await fetchSession(id);
          if (data.session) updateLocalSession(id, data.session);
          setMessages(normalizeHistory(data.messages || []));
          setIsStreaming(Boolean(data.state?.isStreaming));
          connectStream(id);
          scrollToBottom(false, true);
        } catch {
          connectStream(id);
        }
        void refreshSchedules();
      }
    };

    const handlePageHide = () => closeStream();

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    (async () => {
      try {
        const sub = await getCurrentPushSubscription();
        setPushEnabled(Boolean(sub));
      } catch {
        setPushEnabled(false);
      }

      const [sessRes] = await Promise.all([listSessions(), refreshSchedules()]);
      const list = sessRes.sessions || [];
      setSessions(list);
      const urlSession = new URL(window.location.href).searchParams.get('session');
      if (urlSession && list.some((s) => s.id === urlSession)) {
        await selectSession(urlSession);
      } else if (list.length > 0) {
        await selectSession(list[0].id);
      } else {
        await handleNewSession();
      }
    })();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      closeStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const otherSessionWorking = sessions.some((x) => x.id !== activeSessionId && x.status === 'working');
  const canSend = draft.trim().length > 0 || attachments.length > 0;
  const showWorkingPill =
    isStreaming &&
    !(messages.length > 0 && messages[messages.length - 1].role === 'assistant' && messages[messages.length - 1].streaming);

  return (
    <div
      ref={rootRef}
      className="relative h-full w-full overflow-hidden bg-background text-foreground"
    >
      {/* Floating translucent top bar (scroll content glides underneath) */}
      <header className="pt-safe absolute inset-x-0 top-0 z-20 border-b border-border/50 bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-11 max-w-2xl items-center justify-between gap-1.5 px-2.5">
          <button
            type="button"
            aria-label="Chats"
            ref={haptic}
            onClick={openChats}
            className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/80 active:bg-surface"
          >
            <MessagesSquare className="h-[19px] w-[19px]" />
            {otherSessionWorking && (
              <span className="absolute top-1.5 right-1.5 h-2 w-2 animate-pulse rounded-full bg-primary ring-2 ring-background" />
            )}
          </button>

          <button
            type="button"
            onClick={handleOpenModels}
            ref={haptic}
            className="flex min-w-0 flex-1 flex-col items-start justify-center rounded-xl px-1.5 py-0.5 text-left active:bg-surface"
          >
            <span className="max-w-full truncate text-[14.5px] leading-tight font-semibold tracking-tight">
              {activeSession?.title || 'Pi'}
            </span>
            {activeSession?.model && (
              <span className="flex max-w-full items-center gap-0.5 truncate font-mono text-[10.5px] leading-tight text-muted-foreground">
                <span className="truncate">{shortModelName(activeSession.model)}</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
              </span>
            )}
          </button>

          <div className="flex shrink-0 items-center">
            <button
              type="button"
              aria-label="Schedules"
            ref={haptic}
              onClick={() => {
                setSchedulesOpen(true);
                void refreshSchedules();
              }}
              className="relative flex h-9 w-9 items-center justify-center rounded-full text-foreground/80 active:bg-surface"
            >
              <Clock className="h-[18px] w-[18px]" />
              {schedules.length > 0 && (
                <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-primary ring-2 ring-background" />
              )}
            </button>

            <button
              type="button"
              aria-label={pushEnabled ? 'Disable push notifications' : 'Enable push notifications'}
              disabled={pushBusy}
            ref={haptic}
              onClick={togglePush}
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-full active:bg-surface disabled:opacity-40',
                pushEnabled ? 'text-primary' : 'text-foreground/80',
              )}
            >
              {pushEnabled ? <Bell className="h-[18px] w-[18px]" /> : <BellOff className="h-[18px] w-[18px]" />}
            </button>
          </div>
        </div>
      </header>

      {/* Full-bleed scrollable chat feed (glides cleanly behind header & floating composer) */}
      <main
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto overscroll-contain"
        style={{
          paddingTop: 'calc(44px + env(safe-area-inset-top, 0px))',
          paddingBottom: `calc(${composerHeight + 8}px + max(env(safe-area-inset-bottom, 0px), var(--kb-inset, 0px)))`,
        }}
      >
        <div
          ref={contentRef}
          className="mx-auto flex min-h-full max-w-2xl flex-col gap-3.5 px-3.5 pt-3 pb-2"
        >
          {loadingSession ? (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 py-6 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                <Sparkles className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-lg font-semibold tracking-tight">What should Pi work on?</h1>
                <p className="mx-auto max-w-[260px] text-[13px] leading-snug text-muted-foreground">
                  Shared NixOS Pi core with tools, subagents, schedules, and push alerts.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDraft('Check my system status and remind me in 10 minutes with a summary.');
                    textareaRef.current?.focus();
                  }}
                  className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground active:bg-muted"
                >
                  Schedule a wakeup
                </button>
                <button
                  type="button"
                  onClick={() => void handleSend('List my active schedules.')}
                  className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground active:bg-muted"
                >
                  List schedules
                </button>
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <MessageItem key={msg.id} message={msg} />
              ))}
              {showWorkingPill && (
                <MessageItem
                  message={{ id: 'working-pill', role: 'assistant', text: '', streaming: true }}
                />
              )}
            </>
          )}
        </div>
      </main>

      {/* Jump-to-bottom button anchored right above the floating composer */}
      {showJumpDown && (
        <div
          style={{ bottom: `calc(${composerHeight + 8}px + max(env(safe-area-inset-bottom, 0px), var(--kb-inset, 0px)))` }}
          className="pointer-events-none absolute inset-x-0 z-20 mx-auto flex max-w-2xl justify-end px-3.5"
        >
          <button
            type="button"
            aria-label="Scroll to bottom"
            onClick={() => scrollToBottom(true, true)}
            className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface-elevated/95 text-foreground shadow-lg backdrop-blur-md active:scale-95"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Floating pill composer sitting ON TOP of the scroll stream with a subtle fade */}
      <footer
        ref={footerRef}
        style={{
          bottom: 0,
          transform: 'translateY(calc(-1 * max(env(safe-area-inset-bottom, 0px), var(--kb-inset, 0px))))',
          willChange: 'transform',
        }}
        className="pointer-events-none absolute inset-x-0 z-20 bg-gradient-to-t from-background via-background/85 to-transparent px-2.5 pt-3 pb-1.5"
      >
        {/* Solid cover below the footer (safe-area strip / area behind the keyboard) so chat content never shows through */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-full h-[60vh] bg-background" />
        <div
          role="button"
          aria-label="Open chats"
            ref={haptic}
          onClick={openChats}
          onTouchStart={handleGrabberTouchStart}
          onTouchMove={handleGrabberTouchMove}
          onTouchEnd={handleGrabberTouchEnd}
          className="pointer-events-auto mx-auto -mt-1.5 flex h-6 max-w-2xl touch-none items-center justify-center"
        >
          <span className="h-1 w-9 rounded-full bg-muted-foreground/35" />
        </div>

        {queued.length > 0 && (
          <div className="pointer-events-auto mx-auto mb-2 max-w-2xl">
            <div className="mb-1 flex items-center justify-between px-2 text-[11px] font-medium text-muted-foreground">
              <span className="flex items-center gap-1">
                <Hourglass className="h-3 w-3" />
                {queued.length} queued · sends after the current step
              </span>
              <button
                type="button"
                onClick={() => void handleClearQueue()}
            ref={haptic}
                className="rounded-full px-2 py-0.5 active:bg-surface"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-col-reverse gap-1.5">
              {queued.slice(0, 3).map((q, i) => (
                <div
                  key={q.id}
                  style={{ marginInline: `${i * 10}px`, opacity: 1 - i * 0.18 }}
                  className="animate-queue-in flex items-start gap-2 rounded-2xl border border-border/70 bg-surface-elevated/95 px-3 py-2 shadow-sm backdrop-blur-md"
                >
                  <span className="mt-px shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-primary uppercase">
                    {i === 0 ? 'Next' : `#${i + 1}`}
                  </span>
                  <p className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug break-words text-foreground/90">
                    {q.text || 'Image'}
                  </p>
                  {q.images > 0 && (
                    <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground">
                      <Paperclip className="h-3 w-3" />
                      {q.images}
                    </span>
                  )}
                </div>
              ))}
              {queued.length > 3 && (
                <div className="px-3 text-center text-[11px] text-muted-foreground">+{queued.length - 3} more</div>
              )}
            </div>
          </div>
        )}

        <div className="pointer-events-auto mx-auto max-w-2xl rounded-[24px] border border-border/80 bg-surface-elevated/95 p-1 shadow-lg backdrop-blur-xl">
          {attachments.length > 0 && (
            <div className="flex gap-2 overflow-x-auto px-2 pt-1.5 pb-1.5">
              {attachments.map((att) => (
                <div key={att.id} className="relative shrink-0">
                  <img
                    src={att.dataUrl}
                    alt=""
                    className="h-13 w-13 rounded-xl border border-border object-cover"
                  />
                  <button
                    type="button"
                    aria-label="Remove image"
                    onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                    className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-background shadow"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-1">
            <button
              type="button"
              aria-label="Attach image"
            ref={haptic}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => fileInputRef.current?.click()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-surface"
            >
              <ImagePlus className="h-[19px] w-[19px]" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
            />

            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={isStreaming ? 'Steer Pi...' : 'Message Pi...'}
              className="max-h-36 min-h-9 flex-1 resize-none bg-transparent py-1.5 text-[16px] leading-snug text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
            />

            {isStreaming && !canSend ? (
              <button
                type="button"
                aria-label="Stop generating"
            ref={haptic}
                onClick={handleAbort}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground active:opacity-85"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Send message"
            ref={haptic}
                disabled={!canSend}
                onClick={() => void handleSend()}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity active:opacity-85 disabled:opacity-30"
              >
                <ArrowUp className="h-[18px] w-[18px]" />
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* Toast */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-16 z-50 flex justify-center px-4">
          <div className="rounded-full border border-border bg-surface-elevated/95 px-4 py-2 text-xs font-medium text-foreground shadow-lg backdrop-blur-md">
            {toast}
          </div>
        </div>
      )}

      {/* Vaul spring bottom sheets */}
      <SessionsDrawer
        open={sessionsOpen}
        onOpenChange={setSessionsOpen}
        sessions={sessions}
        activeSessionId={activeSessionId}
        scheduleCount={schedules.length}
        onSelect={(id) => {
          haptics.selection();
          void selectSession(id);
        }}
        onNew={() => {
          haptics.light();
          void handleNewSession();
        }}
        onDelete={(id) => {
          haptics.warning();
          void handleDeleteSession(id);
        }}
        onOpenSchedules={() => {
          setSchedulesOpen(true);
          void refreshSchedules();
        }}
      />

      <SchedulesDrawer
        open={schedulesOpen}
        onOpenChange={setSchedulesOpen}
        schedules={schedules}
        activeSessionId={activeSessionId}
        onRefresh={refreshSchedules}
      />

      <ModelDrawer
        open={modelsOpen}
        onOpenChange={setModelsOpen}
        models={models}
        loading={loadingModels}
        currentModel={activeSession?.model || null}
        onSelect={(provider, modelId) => void handleSelectModel(provider, modelId)}
      />
    </div>
  );
}
