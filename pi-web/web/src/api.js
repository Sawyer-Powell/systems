async function request(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const listSessions = () => request('/api/sessions');
export const createSession = (opts = {}) =>
  request('/api/sessions', { method: 'POST', body: JSON.stringify(opts) });
export const fetchSession = (id) => request(`/api/sessions/${encodeURIComponent(id)}`);
export const renameSession = (id, title) =>
  request(`/api/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
export const deleteSession = (id) =>
  request(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const sendPrompt = (id, message, streamingBehavior = 'steer', images = []) =>
  request(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
    method: 'POST',
    body: JSON.stringify({ message, streamingBehavior, images }),
  });
export const abortSession = (id) =>
  request(`/api/sessions/${encodeURIComponent(id)}/abort`, { method: 'POST' });

export const listSchedules = (all = false) =>
  request(`/api/schedules${all ? '?all=1' : ''}`);
export const createSchedule = (payload) =>
  request('/api/schedules', { method: 'POST', body: JSON.stringify(payload) });
export const cancelSchedule = (id) =>
  request(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const getVapidKey = () => request('/api/push/vapid-key');
export const sendTestPush = () => request('/api/push/test', { method: 'POST' });

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function getCurrentPushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function enablePushNotifications() {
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

export async function disablePushNotifications() {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await request('/api/push/subscribe', {
    method: 'DELETE',
    body: JSON.stringify({ endpoint }),
  });
}
