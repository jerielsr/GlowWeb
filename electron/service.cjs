const express = require('express');
const cors = require('cors');
const { WebSocketServer, WebSocket } = require('ws');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const PORT = Number(process.env.GLOW_PORT || 8787);
const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const seedLook = {
  washL: { intensity: 78, color: '#f3a45f' },
  washR: { intensity: 78, color: '#f3a45f' },
  key: { intensity: 0, color: '#ffffff' },
  phone: { intensity: 100, color: '#f3a45f' },
  wled: { intensity: 55, color: '#e56aa8' },
};

function makeSeed() {
  const triggerToken = `glow-${crypto.randomBytes(4).toString('hex')}`;
  const fixtures = [
    { id: 'washL', name: 'Wash · Left', kind: 'dmx-rgb', address: 1, universe: 1, online: false },
    { id: 'washR', name: 'Wash · Right', kind: 'dmx-rgb', address: 5, universe: 1, online: false },
    { id: 'key', name: 'Key light', kind: 'dimmer', address: 9, universe: 1, online: false },
    { id: 'phone', name: 'Guest phone', kind: 'phone', joinCode: '4821', online: false },
    { id: 'wled', name: 'Pixel bar', kind: 'wled', ip: '192.168.1.42', segment: 0, online: false },
  ];
  const cues = [
    { id: 'warm-open', name: 'Warm open', kind: 'scene', color: '#f3a45f', fadeMs: 1400, snapshot: structuredClone(seedLook), steps: [], updatedAt: Date.now() },
    { id: 'deep-blue', name: 'Deep blue', kind: 'scene', color: '#6688ff', fadeMs: 900, snapshot: { washL: { intensity: 82, color: '#4568ff' }, washR: { intensity: 82, color: '#4568ff' }, key: { intensity: 0, color: '#ffffff' }, phone: { intensity: 100, color: '#4568ff' }, wled: { intensity: 75, color: '#4736d8' } }, steps: [], updatedAt: Date.now() },
    { id: 'blackout', name: 'Blackout', kind: 'scene', color: '#606873', fadeMs: 450, snapshot: Object.fromEntries(Object.keys(seedLook).map((id) => [id, { ...seedLook[id], intensity: 0 }])), steps: [], updatedAt: Date.now() },
    { id: 'prism-hit', name: 'Prism hit', kind: 'hit', color: '#bd78ff', fadeMs: 180, snapshot: {}, steps: [
      { id: 'step-a', name: 'Violet', look: { washL: { intensity: 100, color: '#8f55ff' }, washR: { intensity: 25, color: '#8f55ff' }, key: { intensity: 0, color: '#ffffff' }, phone: { intensity: 100, color: '#8f55ff' }, wled: { intensity: 100, color: '#c63dff' } }, fadeMs: 90, holdMs: 130 },
      { id: 'step-b', name: 'White', look: { washL: { intensity: 100, color: '#ffffff' }, washR: { intensity: 100, color: '#ffffff' }, key: { intensity: 100, color: '#ffffff' }, phone: { intensity: 100, color: '#ffffff' }, wled: { intensity: 100, color: '#ffffff' } }, fadeMs: 40, holdMs: 120 },
      { id: 'step-c', name: 'Rose', look: { washL: { intensity: 20, color: '#ff4d8d' }, washR: { intensity: 100, color: '#ff4d8d' }, key: { intensity: 0, color: '#ffffff' }, phone: { intensity: 100, color: '#ff4d8d' }, wled: { intensity: 88, color: '#ff288a' } }, fadeMs: 100, holdMs: 170 },
    ], updatedAt: Date.now() },
  ];
  return { fixtures, cues, look: structuredClone(seedLook), triggerToken, globalFadeMs: 800 };
}

let dataPath;
let state = makeSeed();
let server;
let wss;
let currentGeneration = 0;
let udmxOnline = false;
let tunnelProcess = null;
let tunnelUrl = '';
let currentFade = 800;
let lookPersistTimer = null;
let lastWledSend = new Map();
const phoneSockets = new Map();

function persist() {
  if (!dataPath) return;
  try {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    fs.writeFileSync(dataPath, JSON.stringify(state, null, 2));
  } catch (error) { console.error('Could not save GlowWeb state:', error); }
}

function loadState(file) {
  dataPath = file;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && Array.isArray(saved.fixtures) && Array.isArray(saved.cues)) state = { ...makeSeed(), ...saved };
  } catch { state = makeSeed(); persist(); }
  udmxOnline = false;
  state.fixtures = state.fixtures.map((fixture) => ({ ...fixture, online: false }));
  lastWledSend.clear();
}

function send(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function emit(payload) {
  if (!wss) return;
  for (const client of wss.clients) {
    if (client.role === 'console') send(client, payload);
    if (client.role === 'phone' && payload.type === 'look') {
      const fixture = state.fixtures.find((item) => item.kind === 'phone' && item.joinCode === client.joinCode);
      if (fixture) send(client, { type: 'phone:look', look: payload.look[fixture.id] || { intensity: 0, color: '#ffffff' } });
    }
  }
}

function toRgb(color = '#ffffff') {
  const hex = color.replace('#', '');
  const value = Number.parseInt(hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex, 16) || 0xffffff;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

async function updateWled(look) {
  const now = Date.now();
  for (const fixture of state.fixtures.filter((item) => item.kind === 'wled' && item.ip)) {
    if (now - (lastWledSend.get(fixture.id) || 0) < 90) continue;
    lastWledSend.set(fixture.id, now);
    const wasOnline = Boolean(fixture.online);
    const level = look[fixture.id] || { intensity: 0, color: '#ffffff' };
    const rgb = toRgb(level.color);
    try {
      const response = await fetch(`http://${fixture.ip}/json/state`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on: level.intensity > 0, bri: Math.max(0, Math.min(255, Math.round(level.intensity * 2.55))), seg: [{ id: Number(fixture.segment || 0), col: [rgb] }] }),
        signal: AbortSignal.timeout(1200),
      });
      fixture.online = response.ok;
    } catch { fixture.online = false; }
    if (wasOnline !== fixture.online) emit({ type: 'fixture:status', fixtureId: fixture.id, online: fixture.online });
  }
}

function setLook(look) {
  state.look = look;
  emit({ type: 'look', look });
  updateWled(look).catch(() => {});
  if (lookPersistTimer) clearTimeout(lookPersistTimer);
  lookPersistTimer = setTimeout(persist, 800);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const interpolate = (from, to, t) => {
  const out = {};
  for (const [id, next] of Object.entries(to || {})) {
    const prev = from?.[id] || { intensity: 0, color: '#000000' };
    const a = toRgb(prev.color); const b = toRgb(next.color);
    out[id] = { intensity: Math.round(prev.intensity + (next.intensity - prev.intensity) * t), color: `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('')}` };
  }
  return out;
};

async function transition(target, duration, generation) {
  const from = structuredClone(state.look);
  if (!duration) { if (generation === currentGeneration) setLook(target); return; }
  const start = Date.now();
  while (generation === currentGeneration) {
    const t = Math.min(1, (Date.now() - start) / duration);
    setLook(interpolate(from, target, t));
    if (t >= 1) break;
    await sleep(33);
  }
}

async function recallCue(cueId, fadeMs) {
  const cue = state.cues.find((item) => item.id === cueId);
  if (!cue) return false;
  const generation = ++currentGeneration;
  const hasFadeOverride = Number.isFinite(Number(fadeMs));
  emit({ type: 'cue:started', cueId, cueName: cue.name });
  if (cue.kind === 'scene') {
    await transition(cue.snapshot || {}, hasFadeOverride ? Math.max(0, Number(fadeMs)) : Number(cue.fadeMs ?? state.globalFadeMs), generation);
    return true;
  }
  for (const step of cue.steps || []) {
    if (generation !== currentGeneration) break;
    await transition(step.look || {}, Number(step.fadeMs ?? cue.fadeMs ?? currentFade), generation);
    await sleep(Math.max(0, Number(step.holdMs || 0)));
  }
  return true;
}

function getLanAddresses() {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) for (const net of list || []) {
    if (net.family === 'IPv4' && !net.internal) addresses.push(net.address);
  }
  return addresses;
}

function requireTrigger(req, res, next) {
  const supplied = req.params.triggerToken || req.query.triggerToken || req.body?.triggerToken;
  if (supplied !== state.triggerToken) return res.status(401).json({ ok: false, error: 'Invalid triggerToken' });
  next();
}

function requireLocal(req, res, next) {
  if (req.headers['cf-connecting-ip']) return res.status(403).json({ ok: false, error: 'This endpoint is only available on the local network.' });
  next();
}

app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'GlowWeb Console', version: '0.1.0' }));
app.get('/api/state', (req, res) => res.json({ ...state, triggerToken: req.headers['cf-connecting-ip'] ? undefined : state.triggerToken, networks: getLanAddresses(), tunnel: { running: Boolean(tunnelProcess), url: tunnelUrl } }));
app.put('/api/state', requireLocal, (req, res) => {
  const next = req.body || {};
  if (Array.isArray(next.fixtures)) state.fixtures = next.fixtures;
  if (Array.isArray(next.cues)) state.cues = next.cues;
  if (typeof next.triggerToken === 'string' && next.triggerToken.length >= 8) state.triggerToken = next.triggerToken;
  if (Number.isFinite(Number(next.globalFadeMs))) state.globalFadeMs = Math.max(0, Math.min(30000, Number(next.globalFadeMs)));
  persist();
  emit({ type: 'state', state });
  res.json({ ok: true });
});
app.post('/api/look', requireLocal, (req, res) => {
  if (!req.body?.look || typeof req.body.look !== 'object') return res.status(400).json({ ok: false, error: 'Missing look data' });
  currentGeneration += 1;
  setLook(req.body.look);
  res.json({ ok: true });
});
app.post('/api/output/udmx', requireLocal, (req, res) => {
  udmxOnline = Boolean(req.body?.online);
  for (const fixture of state.fixtures.filter((item) => ['dmx-rgb', 'dmx-rgbw', 'dimmer'].includes(item.kind))) {
    if (Boolean(fixture.online) !== udmxOnline) {
      fixture.online = udmxOnline;
      emit({ type: 'fixture:status', fixtureId: fixture.id, online: udmxOnline });
    }
  }
  res.json({ ok: true });
});
app.get('/api/cues', (_req, res) => res.json(state.cues));
app.post('/api/cues/:cueId/recall', async (req, res) => {
  if (req.headers['cf-connecting-ip'] && (req.body?.triggerToken || req.query.triggerToken) !== state.triggerToken) return res.status(401).json({ ok: false, error: 'Invalid triggerToken' });
  const ok = await recallCue(req.params.cueId, req.body?.fadeMs ?? req.query.fadeMs);
  res.status(ok ? 200 : 404).json({ ok, error: ok ? undefined : 'Cue not found' });
});
app.get('/api/trigger', requireTrigger, async (req, res) => {
  const cueId = req.query.cueId || req.query.cue || req.query.id;
  if (!cueId) return res.status(400).json({ ok: false, error: 'Missing cueId' });
  const ok = await recallCue(String(cueId), req.query.fadeMs);
  res.status(ok ? 200 : 404).json({ ok, cueId, error: ok ? undefined : 'Cue not found' });
});
app.all('/api/trigger/:triggerToken', requireTrigger, async (req, res) => {
  const cueId = req.query.cueId || req.query.cue || req.query.id || req.body?.cueId || req.body?.cue || req.body?.id;
  if (!cueId) return res.status(400).json({ ok: false, error: 'Missing cueId' });
  const ok = await recallCue(String(cueId), req.query.fadeMs ?? req.body?.fadeMs);
  res.status(ok ? 200 : 404).json({ ok, cueId, error: ok ? undefined : 'Cue not found' });
});
app.post('/api/trigger', requireTrigger, async (req, res) => {
  const cueId = req.body?.cueId || req.body?.cue || req.body?.id;
  if (!cueId) return res.status(400).json({ ok: false, error: 'Missing cueId' });
  const ok = await recallCue(String(cueId), req.body?.fadeMs);
  res.status(ok ? 200 : 404).json({ ok, cueId, error: ok ? undefined : 'Cue not found' });
});
app.all('/api/trigger/:triggerToken/:cueId', requireTrigger, async (req, res) => {
  const ok = await recallCue(req.params.cueId, req.query.fadeMs ?? req.body?.fadeMs);
  res.status(ok ? 200 : 404).json({ ok, cueId: req.params.cueId, error: ok ? undefined : 'Cue not found' });
});
app.post('/api/wled/test', requireLocal, async (req, res) => {
  const { ip } = req.body || {};
  if (!ip || !/^[a-zA-Z0-9.:-]+$/.test(ip)) return res.status(400).json({ ok: false, error: 'Enter a valid WLED host or IP' });
  try {
    const response = await fetch(`http://${ip}/json/info`, { signal: AbortSignal.timeout(2500) });
    const info = await response.json();
    res.json({ ok: response.ok, name: info.name || 'WLED', version: info.ver || 'WLED device' });
  } catch { res.status(502).json({ ok: false, error: 'WLED device did not respond. Check the host and network.' }); }
});

app.post('/api/tunnel/start', requireLocal, (_req, res) => {
  if (tunnelProcess) return res.json({ ok: true, running: true, url: tunnelUrl });
  let binary = process.env.CLOUDFLARED_PATH || ['/usr/local/bin/cloudflared', '/opt/homebrew/bin/cloudflared'].find((candidate) => fs.existsSync(candidate)) || 'cloudflared';
  try { execFileSync(binary, ['--version'], { stdio: 'ignore' }); }
  catch { return res.status(503).json({ ok: false, error: 'cloudflared is not installed. On this Mac, install it with: brew install cloudflare/cloudflare/cloudflared' }); }
  tunnelUrl = '';
  tunnelProcess = spawn(binary, ['tunnel', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const capture = (chunk) => {
    const output = chunk.toString();
    const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (match) { tunnelUrl = match[0]; emit({ type: 'tunnel', running: true, url: tunnelUrl }); }
  };
  tunnelProcess.stdout.on('data', capture); tunnelProcess.stderr.on('data', capture);
  tunnelProcess.on('exit', () => { tunnelProcess = null; tunnelUrl = ''; emit({ type: 'tunnel', running: false, url: '' }); });
  res.json({ ok: true, running: true, url: tunnelUrl, message: 'Tunnel is starting' });
});
app.post('/api/tunnel/stop', requireLocal, (_req, res) => {
  if (tunnelProcess) tunnelProcess.kill('SIGTERM');
  tunnelProcess = null; tunnelUrl = '';
  emit({ type: 'tunnel', running: false, url: '' });
  res.json({ ok: true, running: false });
});

if (process.env.NODE_ENV === 'production' || !process.env.GLOW_DEV_URL) {
  const distPath = path.join(__dirname, '..', 'dist');
  app.use(express.static(distPath));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

async function startService({ dataPath: file } = {}) {
  loadState(file || path.join(os.homedir(), '.glowweb', 'glow-state.json'));
  server = await new Promise((resolve) => {
    const instance = app.listen(PORT, '0.0.0.0', () => resolve(instance));
  });
  wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    if (new URL(request.url, `http://${request.headers.host}`).pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
  });
  wss.on('connection', (ws, request) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    ws.role = url.searchParams.get('role') === 'phone' ? 'phone' : 'console';
    ws.joinCode = url.searchParams.get('code') || '';
    if (ws.role === 'console') {
      send(ws, { type: 'state', state: { ...state, networks: getLanAddresses(), tunnel: { running: Boolean(tunnelProcess), url: tunnelUrl } } });
      send(ws, { type: 'look', look: state.look });
    } else {
      const fixture = state.fixtures.find((item) => item.kind === 'phone' && String(item.joinCode) === ws.joinCode);
      if (!fixture) { send(ws, { type: 'phone:error', message: 'That join code is not active. Ask the operator for a fresh code.' }); ws.close(); return; }
      phoneSockets.set(ws.joinCode, (phoneSockets.get(ws.joinCode) || 0) + 1);
      send(ws, { type: 'phone:joined', fixtureName: fixture.name });
      send(ws, { type: 'phone:look', look: state.look[fixture.id] || { intensity: 0, color: '#ffffff' } });
      emit({ type: 'phone:status', joinCode: ws.joinCode, online: true });
    }
    ws.on('close', () => {
      if (ws.role === 'phone') {
        const count = Math.max(0, (phoneSockets.get(ws.joinCode) || 1) - 1);
        if (count) phoneSockets.set(ws.joinCode, count); else phoneSockets.delete(ws.joinCode);
        emit({ type: 'phone:status', joinCode: ws.joinCode, online: count > 0 });
      }
    });
  });
  console.log(`GlowWeb API listening on ${PORT}`);
}

function stopService() {
  if (tunnelProcess) tunnelProcess.kill('SIGTERM');
  if (wss) wss.close();
  if (server) server.close();
}

module.exports = { startService, stopService };
