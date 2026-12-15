import type { ModelInfo, Schedule, Session } from './types';

async function request<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    // X-Pi-Web: required by the server on every write; cross-site pages can't send it without CORS.
    headers: { 'Content-Type': 'application/json', 'X-Pi-Web': '1', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const listSessions = () => request<{ sessions: Session[] }>('/api/sessions');

export const createSession = (opts: { title?: string; cwd?: string } = {}) =>
  request<{ session: Session }>('/api/sessions', { method: 'POST', body: JSON.stringify(opts) });

export const fetchSession = (id: string) =>
  request<{ session: Session; messages: unknown[]; state: Record<string, unknown> }>(
    `/api/sessions/${encodeURIComponent(id)}`,
  );

export const renameSession = (id: string, title: string) =>
  request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });

export const deleteSession = (id: string) =>
  request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const sendPrompt = (
  id: string,
  message: string,
  streamingBehavior: 'steer' | 'followUp' = 'steer',
  images: { type: 'image'; mimeType: string; data: string }[] = [],
) =>
  request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    body: JSON.stringify({ message, streamingBehavior, images }),
  });

export const clearQueue = (id: string) =>
  request<{ ok: boolean; data?: { steering?: unknown[]; followUp?: unknown[] } }>(
    `/api/sessions/${encodeURIComponent(id)}/clear-queue`,
    { method: 'POST' },
  );

export const abortSession = (id: string) =>
  request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/abort`, { method: 'POST' });

export const listModels = (id: string) =>
  request<{ models: ModelInfo[] }>(`/api/sessions/${encodeURIComponent(id)}/models`);

export const setSessionModel = (id: string, provider: string, modelId: string) =>
  request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/model`, {
    method: 'POST',
    body: JSON.stringify({ provider, modelId }),
  });

export const listSchedules = (all = false) =>
  request<{ schedules: Schedule[] }>(`/api/schedules${all ? '?all=1' : ''}`);

export const createSchedule = (payload: {
  kind: 'once' | 'cron';
  session_id?: string | null;
  delay_seconds?: number;
  cron_expr?: string;
  label?: string;
  prompt: string;
  notify?: boolean;
}) => request<{ schedule: Schedule }>('/api/schedules', { method: 'POST', body: JSON.stringify(payload) });

export const cancelSchedule = (id: string) =>
  request<{ ok: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const getVapidKey = () =>
  request<{ publicKey: string; subscriptions: number }>('/api/push/vapid-key');

export const sendTestPush = () => request<{ ok: boolean }>('/api/push/test', { method: 'POST' });

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function enablePushNotifications(): Promise<PushSubscription> {
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Web Push requires iOS 16.4+ installed to Home Screen over HTTPS.');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }
  const { publicKey } = await getVapidKey();
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  await request('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(sub.toJSON()),
  });
  return sub;
}

export async function disablePushNotifications(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await request('/api/push/subscribe', {
    method: 'DELETE',
    body: JSON.stringify({ endpoint }),
  });
}
