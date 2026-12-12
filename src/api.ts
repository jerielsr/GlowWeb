import type { GlowState, ServerMessage, Look } from './types';

export const API_ROOT = `${window.location.protocol}//${window.location.hostname}:8787`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}

export const api = {
  state: () => request<GlowState>('/api/state'),
  save: (state: GlowState) => request<{ ok: boolean }>('/api/state', { method: 'PUT', body: JSON.stringify(state) }),
  live: (look: Look) => request<{ ok: boolean }>('/api/look', { method: 'POST', body: JSON.stringify({ look }) }),
  udmxStatus: (online: boolean) => request<{ ok: boolean }>('/api/output/udmx', { method: 'POST', body: JSON.stringify({ online }) }),
  recall: (cueId: string, fadeMs?: number) => request<{ ok: boolean }>('/api/cues/' + encodeURIComponent(cueId) + '/recall', { method: 'POST', body: JSON.stringify({ fadeMs }) }),
  startTunnel: () => request<{ ok: boolean; running: boolean; url: string; error?: string }>('/api/tunnel/start', { method: 'POST', body: '{}' }),
  stopTunnel: () => request<{ ok: boolean }>('/api/tunnel/stop', { method: 'POST', body: '{}' }),
  testWled: (ip: string) => request<{ ok: boolean; name?: string; version?: string }>('/api/wled/test', { method: 'POST', body: JSON.stringify({ ip }) }),
};

export function connectSocket(onMessage: (message: ServerMessage) => void, role: 'console' | 'phone' = 'console', code?: string) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${window.location.hostname}:8787/ws?role=${role}${code ? `&code=${encodeURIComponent(code)}` : ''}`);
  socket.addEventListener('message', (event) => {
    try { onMessage(JSON.parse(event.data) as ServerMessage); } catch { /* Ignore malformed service messages. */ }
  });
  return socket;
}
