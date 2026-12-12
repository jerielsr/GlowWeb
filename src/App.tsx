import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDown, ArrowUp, Boxes, Cable, Check, ChevronDown, CircleAlert, Copy,
  ExternalLink, LayoutDashboard, Lightbulb, Link2, Monitor, Palette, Play,
  Plus, Radio, RefreshCw, Settings, Smartphone, Sparkles, Sun, Trash2,
  Wifi, WifiOff, X, Zap,
} from 'lucide-react';
import { api, connectSocket } from './api';
import type { Cue, CueKind, Fixture, FixtureKind, FixtureLook, GlowState, HitStep, Look, ServerMessage } from './types';
import { buildDmxFrame, UdmxOutput } from './udmx';

type View = 'live' | 'fixtures' | 'cues' | 'connect' | 'settings';
const defaultLook: FixtureLook = { intensity: 0, color: '#ffffff' };
const palettes = ['#f3a45f', '#ff5778', '#b66cff', '#586fff', '#3fd4c8', '#ffffff'];
const fixtureKinds: { value: FixtureKind; label: string }[] = [
  { value: 'dmx-rgb', label: 'DMX RGB wash · 4 ch' },
  { value: 'dmx-rgbw', label: 'DMX RGBW wash · 5 ch' },
  { value: 'dimmer', label: 'DMX dimmer · 1 ch' },
  { value: 'wled', label: 'WLED network fixture' },
  { value: 'phone', label: 'Phone screen fixture' },
];

const uid = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const fixtureType = (kind: FixtureKind) => fixtureKinds.find((item) => item.value === kind)?.label || kind;
const cueCountLabel = (count: number) => `${String(count).padStart(2, '0')} CUES`;

function App() {
  const isPhoneRoute = window.location.pathname === '/phone';
  if (isPhoneRoute) return <PhoneFixture />;
  return <Console />;
}

function Console() {
  const [view, setView] = useState<View>('live');
  const [state, setState] = useState<GlowState | null>(null);
  const [liveLook, setLiveLook] = useState<Look>({});
  const [selectedFixture, setSelectedFixture] = useState('');
  const [activeCue, setActiveCue] = useState('');
  const [socketOnline, setSocketOnline] = useState(false);
  const [udmxStatus, setUdmxStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'error'>('disconnected');
  const [udmxName, setUdmxName] = useState('uDMX interface not connected');
  const [udmxError, setUdmxError] = useState('');
  const [toast, setToast] = useState('');
  const [wledTest, setWledTest] = useState('');
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [copyState, setCopyState] = useState('');
  const [stateLoaded, setStateLoaded] = useState(false);
  const output = useRef(new UdmxOutput());
  const socketRef = useRef<WebSocket | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => {
    let active = true;
    api.state().then((next) => {
      if (!active) return;
      setState(next);
      setLiveLook(next.look || {});
      setSelectedFixture(next.fixtures[0]?.id || '');
      setStateLoaded(true);
    }).catch((error: Error) => notify(`Service unavailable: ${error.message}`));
    return () => { active = false; };
  }, [notify]);

  const consumeMessage = useCallback((message: ServerMessage) => {
    if (message.type === 'state') {
      setState(message.state);
      setLiveLook(message.state.look || {});
      setStateLoaded(true);
    } else if (message.type === 'look') {
      setLiveLook(message.look);
    } else if (message.type === 'cue:started') {
      setActiveCue(message.cueId);
    } else if (message.type === 'phone:status') {
      setState((current) => current ? ({ ...current, fixtures: current.fixtures.map((fixture) => fixture.kind === 'phone' && fixture.joinCode === message.joinCode ? { ...fixture, online: message.online } : fixture) }) : current);
    } else if (message.type === 'fixture:status') {
      setState((current) => current ? ({ ...current, fixtures: current.fixtures.map((fixture) => fixture.id === message.fixtureId ? { ...fixture, online: message.online } : fixture) }) : current);
    } else if (message.type === 'tunnel') {
      setState((current) => current ? ({ ...current, tunnel: { running: message.running, url: message.url } }) : current);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const open = () => {
      if (!active) return;
      const socket = connectSocket(consumeMessage);
      socketRef.current = socket;
      socket.onopen = () => setSocketOnline(true);
      socket.onclose = () => {
        setSocketOnline(false);
        if (active) reconnectTimer.current = setTimeout(open, 1400);
      };
      socket.onerror = () => setSocketOnline(false);
    };
    open();
    return () => {
      active = false;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      socketRef.current?.close();
    };
  }, [consumeMessage]);

  useEffect(() => {
    if (!state || !stateLoaded) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => api.save(state).catch((error: Error) => notify(`Could not save: ${error.message}`)), 350);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [state, stateLoaded, notify]);

  useEffect(() => {
    if (udmxStatus !== 'connected' || !state) return;
    output.current.send(buildDmxFrame(state.fixtures, liveLook)).catch((error: Error) => {
      setUdmxStatus('error'); setUdmxError(error.message); setUdmxName('uDMX output stopped');
      void api.udmxStatus(false).catch(() => {});
      void output.current.disconnect();
    });
  }, [liveLook, state?.fixtures, udmxStatus]);

  useEffect(() => () => {
    if (liveTimer.current) clearTimeout(liveTimer.current);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    void output.current.disconnect();
  }, []);

  const updateLook = useCallback((fixtureId: string, patch: Partial<FixtureLook>) => {
    setLiveLook((current) => {
      const next = { ...current, [fixtureId]: { ...(current[fixtureId] || defaultLook), ...patch } };
      if (liveTimer.current) clearTimeout(liveTimer.current);
      liveTimer.current = setTimeout(() => api.live(next).catch(() => {}), 55);
      return next;
    });
  }, []);

  const updateState = useCallback((updater: (current: GlowState) => GlowState) => {
    setState((current) => current ? updater(current) : current);
  }, []);

  const updateFixture = useCallback((fixtureId: string, patch: Partial<Fixture>) => {
    updateState((current) => ({ ...current, fixtures: current.fixtures.map((fixture) => fixture.id === fixtureId ? { ...fixture, ...patch } : fixture) }));
  }, [updateState]);

  const updateCue = useCallback((cueId: string, patch: Partial<Cue>) => {
    updateState((current) => ({ ...current, cues: current.cues.map((cue) => cue.id === cueId ? { ...cue, ...patch, updatedAt: Date.now() } : cue) }));
  }, [updateState]);

  const addCue = useCallback((kind: CueKind) => {
    const id = uid(kind);
    const look = clone(liveLook);
    const cue: Cue = {
      id,
      name: kind === 'scene' ? 'New scene' : 'New hit',
      kind,
      color: look[state?.fixtures[0]?.id || '']?.color || '#9a72ff',
      fadeMs: state?.globalFadeMs ?? 800,
      snapshot: look,
      steps: kind === 'hit' ? [{ id: uid('step'), name: 'Step 1', look, fadeMs: 120, holdMs: 140 }] : [],
      updatedAt: Date.now(),
    };
    updateState((current) => ({ ...current, cues: [...current.cues, cue] }));
    setActiveCue(id);
    notify(`${kind === 'scene' ? 'Scene' : 'Hit'} created from the live look`);
  }, [liveLook, notify, state?.fixtures, state?.globalFadeMs, updateState]);

  const addFixture = useCallback((kind: FixtureKind) => {
    const id = uid(kind);
    updateState((current) => {
      const lastAddress = current.fixtures.filter((item) => item.kind.startsWith('dmx-') || item.kind === 'dimmer').reduce((max, item) => Math.max(max, Number(item.address || 1) + (item.kind === 'dmx-rgbw' ? 5 : item.kind === 'dmx-rgb' ? 4 : 1)), 1);
      const fixture: Fixture = {
        id, name: kind === 'phone' ? 'Phone fixture' : kind === 'wled' ? 'WLED strip' : `Fixture ${current.fixtures.length + 1}`,
        kind, address: kind.startsWith('dmx-') || kind === 'dimmer' ? lastAddress : undefined,
        universe: kind.startsWith('dmx-') || kind === 'dimmer' ? 1 : undefined,
        ip: kind === 'wled' ? '192.168.1.100' : undefined,
        segment: kind === 'wled' ? 0 : undefined,
        joinCode: kind === 'phone' ? String(Math.floor(1000 + Math.random() * 9000)) : undefined,
        online: false,
      };
      return { ...current, fixtures: [...current.fixtures, fixture] };
    });
    setSelectedFixture(id);
    setLiveLook((current) => ({ ...current, [id]: { intensity: kind === 'phone' ? 100 : 0, color: '#ffffff' } }));
    notify(`${fixtureType(kind)} added`);
  }, [notify, updateState]);

  const removeFixture = (fixtureId: string) => {
    updateState((current) => ({ ...current, fixtures: current.fixtures.filter((fixture) => fixture.id !== fixtureId), cues: current.cues.map((cue) => ({ ...cue, snapshot: Object.fromEntries(Object.entries(cue.snapshot).filter(([id]) => id !== fixtureId)), steps: cue.steps.map((step) => ({ ...step, look: Object.fromEntries(Object.entries(step.look).filter(([id]) => id !== fixtureId)) })) })) }));
    setSelectedFixture((current) => current === fixtureId ? '' : current);
    notify('Fixture removed');
  };

  const removeCue = (cueId: string) => {
    updateState((current) => ({ ...current, cues: current.cues.filter((cue) => cue.id !== cueId) }));
    if (activeCue === cueId) setActiveCue('');
    notify('Cue removed');
  };

  const captureScene = (cueId: string) => {
    updateCue(cueId, { snapshot: clone(liveLook) });
    notify('Live look captured to scene');
  };

  const addHitStep = (cueId: string) => {
    const look = clone(liveLook);
    updateState((current) => ({ ...current, cues: current.cues.map((cue) => cue.id !== cueId ? cue : ({ ...cue, steps: [...cue.steps, { id: uid('step'), name: `Step ${cue.steps.length + 1}`, look, fadeMs: 100, holdMs: 150 }], updatedAt: Date.now() })) }));
    notify('Live look added as a hit step');
  };

  const patchHitStep = (cueId: string, stepId: string, patch: Partial<HitStep>) => {
    updateState((current) => ({ ...current, cues: current.cues.map((cue) => cue.id !== cueId ? cue : ({ ...cue, steps: cue.steps.map((step) => step.id === stepId ? { ...step, ...patch } : step), updatedAt: Date.now() })) }));
  };

  const moveHitStep = (cueId: string, index: number, delta: number) => {
    updateState((current) => ({ ...current, cues: current.cues.map((cue) => {
      if (cue.id !== cueId) return cue;
      const next = [...cue.steps]; const target = index + delta;
      if (target < 0 || target >= next.length) return cue;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...cue, steps: next, updatedAt: Date.now() };
    }) }));
  };

  const recall = useCallback(async (cue: Cue, fadeMs?: number) => {
    setActiveCue(cue.id);
    try { await api.recall(cue.id, fadeMs); }
    catch (error) { notify(`Could not recall cue: ${(error as Error).message}`); }
  }, [notify]);

  const connectUdmx = async () => {
    setUdmxStatus('connecting'); setUdmxError('');
    try {
      const name = await output.current.connect();
      setUdmxName(name); setUdmxStatus('connected'); notify('uDMX USB connected');
      void api.udmxStatus(true).catch(() => {});
      if (state) await output.current.send(buildDmxFrame(state.fixtures, liveLook));
    } catch (error) {
      const message = (error as Error).message;
      setUdmxError(message); setUdmxStatus('error'); notify(message);
    }
  };

  const disconnectUdmx = async () => {
    await output.current.disconnect(); setUdmxStatus('disconnected'); setUdmxName('uDMX interface not connected');
    void api.udmxStatus(false).catch(() => {});
    notify('uDMX disconnected');
  };

  const toggleTunnel = async () => {
    if (tunnelBusy) return;
    setTunnelBusy(true);
    try {
      if (state?.tunnel?.running) await api.stopTunnel();
      else await api.startTunnel();
      const next = await api.state(); setState(next);
      if (!next.tunnel?.running) notify('Cloudflare Tunnel stopped');
    } catch (error) { notify((error as Error).message); }
    finally { setTunnelBusy(false); }
  };

  const testWled = async (fixture: Fixture) => {
    setWledTest(fixture.id);
    try {
      const result = await api.testWled(fixture.ip || '');
      updateFixture(fixture.id, { online: result.ok });
      notify(`${result.name || 'WLED'} responded · ${result.version || 'connected'}`);
    } catch (error) { updateFixture(fixture.id, { online: false }); notify((error as Error).message); }
    finally { setWledTest(''); }
  };

  const copyText = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); setCopyState(label); setTimeout(() => setCopyState(''), 1400); }
    catch { notify('Clipboard is unavailable in this context'); }
  };

  if (!state) return <div className="boot-screen"><div className="brand-symbol"><Sparkles size={24} /></div><div className="boot-title">GlowWeb</div><div className="boot-caption">Waking up the console…</div></div>;

  const selected = state.fixtures.find((fixture) => fixture.id === selectedFixture) || state.fixtures[0];
  const lanHost = state.networks?.[0] || window.location.hostname;
  const phoneUrl = (fixture: Fixture) => `http://${lanHost}:8787/phone?code=${encodeURIComponent(fixture.joinCode || '')}`;
  const pageTitle: Record<View, string> = { live: 'Live programmer', fixtures: 'Fixtures', cues: 'Cues & hits', connect: 'Connect', settings: 'Settings' };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-symbol"><Sparkles size={17} strokeWidth={2.4} /></div>
          <div><div className="brand-name">glow<span>web</span></div><div className="brand-sub">LIGHTING CONSOLE</div></div>
        </div>
        <div className="sidebar-label">SHOW CONTROL</div>
        <nav className="nav-list">
          <NavItem active={view === 'live'} onClick={() => setView('live')} icon={<LayoutDashboard size={17} />} label="Live programmer" />
          <NavItem active={view === 'fixtures'} onClick={() => setView('fixtures')} icon={<Boxes size={17} />} label="Fixtures" count={String(state.fixtures.length).padStart(2, '0')} />
          <NavItem active={view === 'cues'} onClick={() => setView('cues')} icon={<Zap size={17} />} label="Cues & hits" count={String(state.cues.length).padStart(2, '0')} />
        </nav>
        <div className="sidebar-label sidebar-connect-label">CONNECTIONS</div>
        <nav className="nav-list">
          <NavItem active={view === 'connect'} onClick={() => setView('connect')} icon={<Cable size={17} />} label="Connect" />
          <NavItem active={view === 'settings'} onClick={() => setView('settings')} icon={<Settings size={17} />} label="Settings" />
        </nav>
        <div className="sidebar-spacer" />
        <div className="output-status-card">
          <div className="status-card-top"><span className={`status-dot ${udmxStatus === 'connected' ? 'green' : ''}`} /><span>{udmxStatus === 'connected' ? 'USB OUTPUT LIVE' : 'OUTPUT STANDBY'}</span><ChevronDown size={13} /></div>
          <div className="status-device">{udmxStatus === 'connected' ? udmxName : 'Connect a DMX interface'}</div>
          <button className="status-connect" onClick={() => setView('connect')}>{udmxStatus === 'connected' ? 'Manage output' : 'Set up output'} <span>↗</span></button>
        </div>
        <div className="sidebar-footer"><div className="profile-orb">JR</div><div className="profile-copy"><b>Local show</b><span>Saved on this Mac</span></div><span className="more-dots">···</span></div>
      </aside>

      <main className="main-shell">
        <header className="topbar">
          <div className="topbar-title"><div className="breadcrumbs">SHOW FILE <span>/</span> UNTITLED SESSION</div><h1>{pageTitle[view]}</h1></div>
          <div className="topbar-actions">
            <div className={`connection-pill ${socketOnline ? 'is-on' : ''}`}><span className="status-dot" />{socketOnline ? 'SERVICE CONNECTED' : 'CONNECTING'}</div>
            <button className="top-icon-btn" title="Open connections" onClick={() => setView('connect')}><Link2 size={16} /></button>
            <button className="blackout-btn" onClick={() => {
              const blackout = Object.fromEntries(state.fixtures.map((fixture) => [fixture.id, { ...(liveLook[fixture.id] || defaultLook), intensity: 0 }]));
              setLiveLook(blackout); void api.live(blackout).catch(() => {}); notify('Blackout');
            }}><span className="blackout-glyph">◼</span> Blackout</button>
          </div>
        </header>

        <div className="page-content">
          {view === 'live' && <LiveView state={state} look={liveLook} selected={selected} activeCue={activeCue} onSelect={setSelectedFixture} onLook={updateLook} onRecall={recall} onNavigate={setView} onAddScene={() => addCue('scene')} onAddHit={() => addCue('hit')} />}
          {view === 'fixtures' && <FixturesView state={state} onUpdate={updateFixture} onAdd={addFixture} onRemove={removeFixture} onWledTest={testWled} testingWled={wledTest} />}
          {view === 'cues' && <CuesView state={state} look={liveLook} activeCue={activeCue} onUpdate={updateCue} onAdd={addCue} onRemove={removeCue} onRecall={recall} onCapture={captureScene} onAddStep={addHitStep} onPatchStep={patchHitStep} onMoveStep={moveHitStep} />}
          {view === 'connect' && <ConnectView state={state} phoneUrl={phoneUrl} onUdmxConnect={connectUdmx} onUdmxDisconnect={disconnectUdmx} udmxStatus={udmxStatus} udmxName={udmxName} udmxError={udmxError} onTunnel={toggleTunnel} tunnelBusy={tunnelBusy} onCopy={copyText} copyState={copyState} onWledTest={testWled} testingWled={wledTest} />}
          {view === 'settings' && <SettingsView state={state} onGlobalFade={(value) => updateState((current) => ({ ...current, globalFadeMs: value }))} onToken={(value) => updateState((current) => ({ ...current, triggerToken: value }))} onCopy={copyText} copyState={copyState} onNotify={notify} />}
        </div>
      </main>
      {toast && <div className="toast"><Check size={16} />{toast}</div>}
    </div>
  );
}

function NavItem({ active, onClick, icon, label, count }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: string }) {
  return <button className={`nav-item ${active ? 'active' : ''}`} onClick={onClick}>{icon}<span>{label}</span>{count && <small>{count}</small>}</button>;
}

function PageIntro({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-intro"><div><div className="eyebrow">{eyebrow}</div><h2>{title}</h2><p>{description}</p></div>{action}</div>;
}

function LiveView({ state, look, selected, activeCue, onSelect, onLook, onRecall, onNavigate, onAddScene, onAddHit }: {
  state: GlowState; look: Look; selected?: Fixture; activeCue: string; onSelect: (id: string) => void;
  onLook: (id: string, patch: Partial<FixtureLook>) => void; onRecall: (cue: Cue) => void;
  onNavigate: (view: View) => void; onAddScene: () => void; onAddHit: () => void;
}) {
  const [allFixtures, setAllFixtures] = useState(false);
  const fixtureLook = selected ? look[selected.id] || defaultLook : defaultLook;
  const applyColor = (color: string) => {
    const targets = allFixtures ? state.fixtures : selected ? [selected] : [];
    for (const fixture of targets) onLook(fixture.id, { color });
  };
  const fixturesOnline = state.fixtures.filter((fixture) => fixture.online).length;

  return <div className="view-stack live-view">
    <div className="show-summary-row">
      <div className="show-identifier"><div className="show-chip">LIVE</div><div><div className="show-name">Main room</div><div className="show-sub">Standalone show · Mac local</div></div></div>
      <div className="summary-stats"><div><b>{String(state.fixtures.length).padStart(2, '0')}</b><span>FIXTURES</span></div><div><b>{cueCountLabel(state.cues.length)}</b><span>PROGRAMMED</span></div><div><b>{String(fixturesOnline).padStart(2, '0')}<i> / {String(state.fixtures.length).padStart(2, '0')}</i></b><span>CONNECTED</span></div></div>
    </div>

    <div className="live-grid">
      <section className="surface-panel stage-panel">
        <div className="panel-heading"><div><div className="eyebrow">OUTPUT PREVIEW</div><h3>Stage</h3></div><div className="panel-heading-actions"><span className="micro-status"><span className="status-dot green" /> LIVE LOOK</span><button className="icon-button" title="Fixtures" onClick={() => onNavigate('fixtures')}><Boxes size={16} /></button></div></div>
        <div className="stage-canvas">
          <div className="stage-topline"><span>FOH VIEW</span><span>UNIVERSE 01 · 512 CH</span></div>
          <div className="stage-fixture-grid">
            {state.fixtures.map((fixture, index) => {
              const value = look[fixture.id] || defaultLook;
              const active = value.intensity > 0;
              const isSelected = selected?.id === fixture.id;
              const glow = active ? `${value.color}48` : 'rgba(255,255,255,.025)';
              return <button key={fixture.id} className={`fixture-node ${isSelected ? 'selected' : ''} ${active ? 'lit' : ''}`} onClick={() => onSelect(fixture.id)}>
                <div className="node-light" style={{ background: `radial-gradient(circle, ${glow} 0%, transparent 68%)` }}><div className="node-lens" style={{ borderColor: active ? `${value.color}bb` : undefined, boxShadow: active ? `0 0 18px ${value.color}48, inset 0 0 12px ${value.color}20` : undefined }}><div style={{ background: active ? value.color : undefined, opacity: Math.max(.12, value.intensity / 100) }} /></div></div>
                <span className="node-name">{fixture.name}</span><span className="node-meta">{fixture.kind.startsWith('dmx') || fixture.kind === 'dimmer' ? `CH ${fixture.address || '—'}` : fixture.kind === 'phone' ? 'PHONE' : 'WLED'}</span>
                <span className="node-level">{Math.round(value.intensity)}<small>%</small></span>
              </button>;
            })}
            <button className="add-node" onClick={() => onNavigate('fixtures')}><Plus size={18} /><span>Add fixture</span></button>
          </div>
          <div className="stage-floor"><span>STAGE LEFT</span><div /><span>STAGE RIGHT</span></div>
        </div>
        <div className="stage-footer"><div className="stage-footer-note"><span className="live-orb" />Values follow cues, hits and the programmer</div><span>{state.fixtures.length} patched</span></div>
      </section>

      <section className="surface-panel programmer-panel">
        <div className="panel-heading"><div><div className="eyebrow">PROGRAMMER</div><h3>{selected?.name || 'Select a fixture'}</h3></div><div className="target-badge">{selected ? fixtureType(selected.kind).split(' · ')[0].toUpperCase() : 'NO TARGET'}</div></div>
        {selected ? <>
          <div className="selected-target-row"><div className="selected-target-mark" style={{ background: fixtureLook.color, boxShadow: `0 0 22px ${fixtureLook.color}55` }}><Lightbulb size={17} /></div><div><b>{selected.name}</b><span>{selected.kind.startsWith('dmx') || selected.kind === 'dimmer' ? `Universe ${selected.universe || 1} · Address ${selected.address || 1}` : selected.kind === 'phone' ? `Join code ${selected.joinCode}` : selected.ip}</span></div><span className={`online-pill ${selected.online ? 'online' : ''}`}><span />{selected.online ? 'ONLINE' : 'STANDBY'}</span></div>
          <div className="level-control"><div className="control-label-row"><label>Intensity</label><div className="level-value">{Math.round(fixtureLook.intensity)}<span>%</span></div></div><input type="range" min="0" max="100" value={fixtureLook.intensity} onChange={(event) => onLook(selected.id, { intensity: Number(event.target.value) })} style={{ '--range-fill': `${fixtureLook.intensity}%` } as React.CSSProperties} /><div className="range-ticks"><span>0</span><span>50</span><span>100</span></div></div>
          {selected.kind !== 'dimmer' && <div className="color-control"><div className="control-label-row"><label>Color</label><span className="hex-readout">{fixtureLook.color.toUpperCase()}</span></div><div className="color-swatch-row"><div className="color-picker-wrap" style={{ backgroundColor: fixtureLook.color }}><Palette size={15} /><input aria-label="Fixture color" type="color" value={fixtureLook.color} onChange={(event) => onLook(selected.id, { color: event.target.value })} /></div><div className="palette-row">{palettes.map((color) => <button key={color} className={`palette-swatch ${fixtureLook.color.toLowerCase() === color ? 'picked' : ''}`} style={{ backgroundColor: color }} onClick={() => onLook(selected.id, { color })} aria-label={`Set color ${color}`} />)}</div></div><button className={`apply-all-toggle ${allFixtures ? 'on' : ''}`} onClick={() => setAllFixtures((value) => !value)}><span className="check-box">{allFixtures && <Check size={12} />}</span>Apply color to all fixtures</button></div>}
          <div className="programmer-actions"><button className="secondary-button" onClick={() => onLook(selected.id, { intensity: 0 })}><Sun size={15} /> Clear target</button><button className="secondary-button" onClick={() => onLook(selected.id, { intensity: 100 })}><Sparkles size={15} /> Full</button></div>
        </> : <EmptyPanel icon={<Lightbulb />} title="No fixtures yet" action={<button className="primary-button" onClick={() => onNavigate('fixtures')}><Plus size={15} /> Patch fixture</button>} />}
      </section>
    </div>

    <section className="surface-panel cue-strip-panel">
      <div className="panel-heading cue-strip-heading"><div><div className="eyebrow">PLAYBACK</div><h3>Quick recall</h3></div><div className="cue-strip-right"><span className="fade-readout"><span>DEFAULT FADE</span><b>{(state.globalFadeMs / 1000).toFixed(1)}s</b></span><button className="text-button" onClick={() => onNavigate('cues')}>Open cue list <span>↗</span></button></div></div>
      {state.cues.length ? <div className="quick-cue-grid">{state.cues.slice(0, 6).map((cue, index) => <QuickCue key={cue.id} cue={cue} index={index} active={activeCue === cue.id} onRecall={() => onRecall(cue)} />)}<button className="quick-add" onClick={onAddScene}><Plus size={17} /><span>New scene</span></button></div> : <EmptyPanel icon={<Zap />} title="Your cue list is empty" action={<button className="primary-button" onClick={onAddScene}><Plus size={15} /> Capture first scene</button>} />}
      <div className="cue-strip-bottom"><span><b>{String(state.cues.filter((cue) => cue.kind === 'scene').length).padStart(2, '0')}</b> scenes <i>·</i> <b>{String(state.cues.filter((cue) => cue.kind === 'hit').length).padStart(2, '0')}</b> hits</span><div><button className="small-add" onClick={onAddScene}><Plus size={14} /> Scene</button><button className="small-add" onClick={onAddHit}><Plus size={14} /> Hit</button></div></div>
    </section>
  </div>;
}

function QuickCue({ cue, index, active, onRecall }: { cue: Cue; index: number; active: boolean; onRecall: () => void }) {
  return <button className={`quick-cue ${active ? 'playing' : ''}`} onClick={onRecall}>
    <div className="quick-cue-main"><span className="cue-index">{String(index + 1).padStart(2, '0')}</span><span className="cue-color" style={{ background: cue.color, boxShadow: `0 0 12px ${cue.color}66` }} /><span className="quick-cue-name">{cue.name}</span><span className={`cue-type ${cue.kind}`}>{cue.kind === 'scene' ? 'SCENE' : 'HIT'}</span></div><span className="quick-cue-go"><Play size={13} fill="currentColor" /></span>
  </button>;
}

function FixturesView({ state, onUpdate, onAdd, onRemove, onWledTest, testingWled }: {
  state: GlowState; onUpdate: (id: string, patch: Partial<Fixture>) => void; onAdd: (kind: FixtureKind) => void;
  onRemove: (id: string) => void; onWledTest: (fixture: Fixture) => void; testingWled: string;
}) {
  const [addKind, setAddKind] = useState<FixtureKind>('dmx-rgb');
  const dmxCount = state.fixtures.filter((fixture) => fixture.kind.startsWith('dmx-') || fixture.kind === 'dimmer').length;
  return <div className="view-stack">
    <PageIntro eyebrow="PATCH & DISCOVERY" title="Fixtures" description="Patch conventional DMX devices, WLED pixels and phone screens into one live rig." action={<div className="add-fixture-action"><select value={addKind} onChange={(event) => setAddKind(event.target.value as FixtureKind)}>{fixtureKinds.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select><button className="primary-button" onClick={() => onAdd(addKind)}><Plus size={15} /> Add fixture</button></div>} />
    <div className="fixture-summary-grid"><MetricCard label="PATCHED FIXTURES" value={String(state.fixtures.length).padStart(2, '0')} icon={<Boxes size={17} />} /><MetricCard label="DMX ADDRESSES" value={`${dmxCount} / 512`} icon={<Cable size={17} />} /><MetricCard label="ONLINE NOW" value={`${state.fixtures.filter((item) => item.online).length} / ${state.fixtures.length}`} icon={<Radio size={17} />} accent /></div>
    <section className="surface-panel fixture-manager-panel">
      <div className="panel-heading"><div><div className="eyebrow">CURRENT RIG</div><h3>Patched fixtures</h3></div><div className="table-caption">{state.fixtures.length} DEVICES</div></div>
      <div className="fixture-table-head"><span>FIXTURE</span><span>PROFILE</span><span>PATCH / ADDRESS</span><span>STATUS</span><span /></div>
      <div className="fixture-table-body">{state.fixtures.map((fixture, index) => <div className="fixture-row" key={fixture.id}>
        <div className="fixture-name-cell"><div className={`fixture-type-icon ${fixture.kind}`}><FixtureIcon kind={fixture.kind} /></div><div><input className="fixture-name-input" value={fixture.name} onChange={(event) => onUpdate(fixture.id, { name: event.target.value })} /><span className="fixture-sub-id">ID · {fixture.id.slice(0, 8).toUpperCase()}</span></div></div>
        <div className="fixture-profile-cell"><span className={`profile-pill ${fixture.kind}`}>{fixtureType(fixture.kind)}</span></div>
        <div className="fixture-patch-cell">{fixture.kind.startsWith('dmx-') || fixture.kind === 'dimmer' ? <><label>U <input type="number" min="1" max="16" value={fixture.universe || 1} onChange={(event) => onUpdate(fixture.id, { universe: Number(event.target.value) })} /></label><label>CH <input type="number" min="1" max="512" value={fixture.address || index + 1} onChange={(event) => onUpdate(fixture.id, { address: Number(event.target.value) })} /></label></> : fixture.kind === 'wled' ? <><input className="inline-address-input" value={fixture.ip || ''} placeholder="WLED host / IP" onChange={(event) => onUpdate(fixture.id, { ip: event.target.value })} /><button className="mini-link-button" disabled={testingWled === fixture.id} onClick={() => onWledTest(fixture)}>{testingWled === fixture.id ? <RefreshCw size={13} className="spin" /> : <Wifi size={13} />} Test</button></> : <span className="join-code-text">JOIN · {fixture.joinCode || '—'}</span>}</div>
        <div className="fixture-status-cell"><span className={`online-pill ${fixture.online ? 'online' : ''}`}><span />{fixture.online ? 'ONLINE' : 'STANDBY'}</span></div>
        <button className="row-remove" title={`Remove ${fixture.name}`} onClick={() => onRemove(fixture.id)}><Trash2 size={15} /></button>
      </div>)}</div>
      {!state.fixtures.length && <EmptyPanel icon={<Boxes />} title="No fixtures patched" description="Add a DMX, WLED or phone fixture to begin." />}
      <div className="fixture-table-footer"><span><span className="status-dot green" /> Addresses update live while output is connected.</span><span>DMX start address is 1-based</span></div>
    </section>
    <div className="helper-banner"><div className="helper-icon"><CircleAlert size={18} /></div><div><b>Fixture profiles are intentionally simple.</b><p>RGB fixtures use dimmer + R/G/B channels. RGBW adds a white channel. Patch the start address shown by your fixture manual.</p></div></div>
  </div>;
}

function FixtureIcon({ kind }: { kind: FixtureKind }) {
  if (kind === 'phone') return <Smartphone size={18} />;
  if (kind === 'wled') return <Wifi size={18} />;
  if (kind === 'dimmer') return <Sun size={18} />;
  return <Lightbulb size={18} />;
}

function CuesView({ state, look, activeCue, onUpdate, onAdd, onRemove, onRecall, onCapture, onAddStep, onPatchStep, onMoveStep }: {
  state: GlowState; look: Look; activeCue: string; onUpdate: (id: string, patch: Partial<Cue>) => void;
  onAdd: (kind: CueKind) => void; onRemove: (id: string) => void; onRecall: (cue: Cue, fadeMs?: number) => void;
  onCapture: (id: string) => void; onAddStep: (id: string) => void; onPatchStep: (cueId: string, stepId: string, patch: Partial<HitStep>) => void;
  onMoveStep: (cueId: string, index: number, delta: number) => void;
}) {
  const [selectedId, setSelectedId] = useState(state.cues[0]?.id || '');
  const cue = state.cues.find((item) => item.id === selectedId) || state.cues[0];
  useEffect(() => { if (!state.cues.some((item) => item.id === selectedId)) setSelectedId(state.cues[0]?.id || ''); }, [state.cues, selectedId]);
  useEffect(() => { if (activeCue && state.cues.some((item) => item.id === activeCue)) setSelectedId(activeCue); }, [activeCue, state.cues]);
  return <div className="view-stack">
    <PageIntro eyebrow="CUE STACK" title="Cues & hits" description="Capture live looks as scenes, then build one-shot hits from ordered lighting steps. No timeline required." action={<div className="button-row"><button className="secondary-button" onClick={() => onAdd('hit')}><Zap size={15} /> New hit</button><button className="primary-button" onClick={() => onAdd('scene')}><Plus size={15} /> New scene</button></div>} />
    <div className="cue-manager-layout">
      <section className="surface-panel cue-library-panel"><div className="panel-heading"><div><div className="eyebrow">LIBRARY</div><h3>Programmed cues</h3></div><span className="table-caption">{cueCountLabel(state.cues.length)}</span></div>
        <div className="cue-library-list">{state.cues.map((item, index) => <button key={item.id} className={`cue-library-item ${cue?.id === item.id ? 'selected' : ''} ${activeCue === item.id ? 'playing' : ''}`} onClick={() => setSelectedId(item.id)}><span className="library-color" style={{ background: item.color }} /><span className="library-index">{String(index + 1).padStart(2, '0')}</span><span className="library-copy"><b>{item.name}</b><small>{item.kind === 'scene' ? `${(item.fadeMs / 1000).toFixed(1)}s fade` : `${item.steps.length} steps · one-shot`}</small></span><span className={`cue-type ${item.kind}`}>{item.kind.toUpperCase()}</span></button>)}
          {!state.cues.length && <div className="empty-list">Add a scene to start programming.</div>}</div>
        <div className="cue-library-footer"><span>Scenes & one-shot hits</span><button className="small-add" onClick={() => onAdd('scene')}><Plus size={14} /> Add cue</button></div>
      </section>
      {cue ? <section className="surface-panel cue-editor-panel"><div className="panel-heading"><div><div className="eyebrow">{cue.kind === 'scene' ? 'SCENE EDITOR' : 'HIT EDITOR'}</div><h3>Program cue</h3></div><button className="row-remove" onClick={() => onRemove(cue.id)} title="Delete cue"><Trash2 size={16} /></button></div>
        <div className="cue-editor-title-row"><div className="cue-title-color" style={{ background: cue.color }} /><input className="cue-title-input" value={cue.name} onChange={(event) => onUpdate(cue.id, { name: event.target.value })} /><select className="cue-kind-select" value={cue.kind} onChange={(event) => onUpdate(cue.id, event.target.value === 'hit' ? { kind: 'hit', steps: cue.steps.length ? cue.steps : [{ id: uid('step'), name: 'Step 1', look: clone(look), fadeMs: 120, holdMs: 140 }] } : { kind: 'scene', snapshot: cue.snapshot, steps: [] })}><option value="scene">Scene</option><option value="hit">One-shot hit</option></select></div>
        {cue.kind === 'scene' ? <>
          <div className="editor-field-grid"><label className="field-label">Fade time <div className="input-with-unit"><input type="number" min="0" max="30000" step="50" value={cue.fadeMs} onChange={(event) => onUpdate(cue.id, { fadeMs: Number(event.target.value) })} /><span>ms</span></div></label><label className="field-label">Cue color <div className="input-with-unit color-field"><input type="color" value={cue.color} onChange={(event) => onUpdate(cue.id, { color: event.target.value })} /><span>{cue.color.toUpperCase()}</span></div></label></div>
          <div className="capture-card"><div><b>Scene look</b><span>Capture the current programmer values for every fixture.</span></div><button className="secondary-button" onClick={() => onCapture(cue.id)}><Copy size={14} /> Capture live</button></div>
          <LookSummary fixtures={state.fixtures} look={cue.snapshot} />
        </> : <>
          <div className="hit-intro"><div className="hit-shape"><Zap size={16} fill="currentColor" /></div><div><b>One-shot playback</b><span>Steps run once, in order, then hold the final look.</span></div><div className="hit-step-count">{cue.steps.length}<small>STEPS</small></div></div>
          <div className="hit-steps-header"><div><b>Playback steps</b><span>Capture the current live look into each step.</span></div><button className="secondary-button compact" onClick={() => onAddStep(cue.id)}><Plus size={14} /> Add current look</button></div>
          <div className="hit-step-list">{cue.steps.map((step, index) => <div className="hit-step-card" key={step.id}><div className="step-number">{String(index + 1).padStart(2, '0')}</div><div className="step-main"><div className="step-title-row"><input value={step.name} onChange={(event) => onPatchStep(cue.id, step.id, { name: event.target.value })} /><span className="step-fixture-count">{Object.keys(step.look).length} TARGETS</span></div><div className="step-settings"><label>Fade <input type="number" min="0" max="10000" step="10" value={step.fadeMs} onChange={(event) => onPatchStep(cue.id, step.id, { fadeMs: Number(event.target.value) })} /><small>ms</small></label><label>Hold <input type="number" min="0" max="10000" step="10" value={step.holdMs} onChange={(event) => onPatchStep(cue.id, step.id, { holdMs: Number(event.target.value) })} /><small>ms</small></label><button className="step-capture" onClick={() => onPatchStep(cue.id, step.id, { look: clone(look) })}><Copy size={12} /> Capture now</button></div></div><div className="step-actions"><button disabled={index === 0} title="Move up" onClick={() => onMoveStep(cue.id, index, -1)}><ArrowUp size={14} /></button><button disabled={index === cue.steps.length - 1} title="Move down" onClick={() => onMoveStep(cue.id, index, 1)}><ArrowDown size={14} /></button><button title="Remove step" onClick={() => onUpdate(cue.id, { steps: cue.steps.filter((candidate) => candidate.id !== step.id) })}><X size={14} /></button></div></div>)}
            {!cue.steps.length && <div className="empty-step">There are no steps yet. Set a look in the programmer and add it here.</div>}</div>
        </>}
        <div className="cue-editor-footer"><span className="save-status"><Check size={14} /> Saved on this Mac</span><button className="primary-button recall-wide" onClick={() => onRecall(cue)}><Play size={14} fill="currentColor" /> Recall {cue.kind === 'hit' ? 'hit' : 'scene'}</button></div>
      </section> : <section className="surface-panel cue-editor-panel"><EmptyPanel icon={<Zap />} title="Choose a cue to edit" /></section>}
    </div>
    <div className="helper-banner"><div className="helper-icon purple"><Sparkles size={18} /></div><div><b>Hits are not timeline playback.</b><p>A hit is a compact ordered list of looks with per-step fade and hold. It runs once when recalled, including from HTTP or FreeShow triggers.</p></div></div>
  </div>;
}

function LookSummary({ fixtures, look }: { fixtures: Fixture[]; look: Look }) {
  return <div className="look-summary"><div className="look-summary-head"><span>CAPTURED LOOK</span><span>{fixtures.length} FIXTURES</span></div><div className="look-summary-grid">{fixtures.slice(0, 8).map((fixture) => { const value = look[fixture.id] || defaultLook; return <div key={fixture.id} className="look-summary-item"><span style={{ background: value.color, opacity: Math.max(.15, value.intensity / 100) }} /><div><b>{fixture.name}</b><small>{Math.round(value.intensity)}%</small></div></div>; })}</div></div>;
}

function ConnectView({ state, phoneUrl, onUdmxConnect, onUdmxDisconnect, udmxStatus, udmxName, udmxError, onTunnel, tunnelBusy, onCopy, copyState, onWledTest, testingWled }: {
  state: GlowState; phoneUrl: (fixture: Fixture) => string; onUdmxConnect: () => void; onUdmxDisconnect: () => void;
  udmxStatus: string; udmxName: string; udmxError: string; onTunnel: () => void; tunnelBusy: boolean;
  onCopy: (value: string, label: string) => void; copyState: string; onWledTest: (fixture: Fixture) => void; testingWled: string;
}) {
  const dmxFixtures = state.fixtures.filter((fixture) => ['dmx-rgb', 'dmx-rgbw', 'dimmer'].includes(fixture.kind));
  const wledFixtures = state.fixtures.filter((fixture) => fixture.kind === 'wled');
  const phoneFixtures = state.fixtures.filter((fixture) => fixture.kind === 'phone');
  const host = state.networks?.[0] || window.location.hostname;
  const localBase = `http://${host}:8787`;
  const baseForApi = state.tunnel?.running && state.tunnel.url ? state.tunnel.url : localBase;
  const triggerUrl = (cueId: string) => `${baseForApi}/api/trigger?triggerToken=${encodeURIComponent(state.triggerToken)}&cueId=${encodeURIComponent(cueId)}`;
  return <div className="view-stack">
    <PageIntro eyebrow="NETWORK & HARDWARE" title="Connect" description="Bring fixtures online, invite phones, and expose a token-protected recall URL to show control." />
    <div className="connection-layout">
      <section className="surface-panel connection-main-panel"><div className="panel-heading"><div><div className="eyebrow">USB · DMX</div><h3>uDMX interface</h3></div><span className={`connection-state ${udmxStatus === 'connected' ? 'good' : udmxStatus === 'error' ? 'bad' : ''}`}><span />{udmxStatus === 'connected' ? 'CONNECTED' : udmxStatus === 'connecting' ? 'CONNECTING' : udmxStatus === 'error' ? 'NEEDS ATTENTION' : 'NOT CONNECTED'}</span></div>
        <div className="device-feature-row"><div className="feature-visual usb-visual"><Cable size={26} /><span className="usb-glow" /></div><div className="feature-copy"><b>{udmxStatus === 'connected' ? udmxName : 'Connect a uDMX USB DMX interface'}</b><p>Direct USB output from this Mac. Patched DMX fixtures are sent as a 512-channel universe.</p><div className="feature-meta"><span>USB · DMX512</span><span>{dmxFixtures.length} patched fixtures</span></div>{udmxError && <div className="inline-error"><CircleAlert size={14} />{udmxError}</div>}</div><div className="feature-action">{udmxStatus === 'connected' ? <button className="secondary-button" onClick={onUdmxDisconnect}><WifiOff size={15} /> Disconnect</button> : <button className="primary-button" disabled={udmxStatus === 'connecting'} onClick={onUdmxConnect}>{udmxStatus === 'connecting' ? <RefreshCw size={15} className="spin" /> : <Cable size={15} />}{udmxStatus === 'connecting' ? 'Waiting for USB…' : 'Connect uDMX'}</button>}</div></div>
        <div className="note-strip"><CircleAlert size={15} /><span>Connect the interface, then allow GlowWeb Console to access USB when macOS asks.</span><span className="note-count">01</span></div>
      </section>
      <section className="surface-panel cloud-panel"><div className="panel-heading"><div><div className="eyebrow">REMOTE ACCESS</div><h3>Cloudflare Tunnel</h3></div><div className={`tunnel-icon ${state.tunnel?.running ? 'active' : ''}`}><Link2 size={16} /></div></div>
        <p className="panel-description">Create a temporary HTTPS URL to trigger scenes and hits from outside your local network.</p>
        <div className={`tunnel-url-box ${state.tunnel?.url ? 'has-url' : ''}`}><span className="tunnel-dot" />{state.tunnel?.url || 'No public tunnel active'}{state.tunnel?.url && <button onClick={() => onCopy(state.tunnel!.url, 'tunnel')} aria-label="Copy tunnel URL">{copyState === 'tunnel' ? <Check size={14} /> : <Copy size={14} />}</button>}</div>
        <button className={`tunnel-button ${state.tunnel?.running ? 'stop' : ''}`} disabled={tunnelBusy} onClick={onTunnel}>{tunnelBusy ? <RefreshCw size={15} className="spin" /> : state.tunnel?.running ? <X size={15} /> : <ExternalLink size={15} />}{tunnelBusy ? 'Working…' : state.tunnel?.running ? 'Stop tunnel' : 'Start quick tunnel'}</button>
        {!state.tunnel?.running && <div className="tunnel-requirement">Requires <code>cloudflared</code> · <code>brew install cloudflare/cloudflare/cloudflared</code></div>}
      </section>
    </div>

    <div className="connect-lower-grid">
      <section className="surface-panel phone-connect-panel"><div className="panel-heading"><div><div className="eyebrow">GUEST FIXTURES</div><h3>Phone screens</h3></div><span className="active-count"><span className="status-dot green" />{phoneFixtures.filter((fixture) => fixture.online).length} ONLINE</span></div>
        <p className="panel-description">Scan a fixture QR code on any phone on the same network. The browser becomes a full-screen color fixture.</p>
        <div className="phone-fixture-list">{phoneFixtures.length ? phoneFixtures.map((fixture) => <div className="phone-fixture-card" key={fixture.id}><div className="phone-qr"><QRCodeSVG value={phoneUrl(fixture)} size={92} bgColor="#ffffff" fgColor="#15191e" level="M" /></div><div className="phone-fixture-info"><div className="phone-fixture-title"><Smartphone size={16} /><b>{fixture.name}</b><span className={`online-pill ${fixture.online ? 'online' : ''}`}><span />{fixture.online ? 'ONLINE' : 'READY'}</span></div><div className="join-code-label">JOIN CODE <b>{fixture.joinCode || '----'}</b></div><div className="phone-link-row"><code>{phoneUrl(fixture)}</code><button className="mini-link-button" onClick={() => onCopy(phoneUrl(fixture), fixture.id)}>{copyState === fixture.id ? <Check size={13} /> : <Copy size={13} />} Copy link</button><a className="mini-link-button" href={phoneUrl(fixture)} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open</a></div></div></div>) : <div className="empty-connect"><Smartphone size={20} /><span>Patch a phone fixture in Fixtures to create a join code.</span></div>}</div>
      </section>
      <section className="surface-panel wled-connect-panel"><div className="panel-heading"><div><div className="eyebrow">NETWORK FIXTURES</div><h3>WLED devices</h3></div><span className="protocol-badge">JSON API</span></div><p className="panel-description">Original WLED fixture integration over the built-in JSON API. Enter the device host under Fixtures.</p>
        <div className="wled-device-list">{wledFixtures.length ? wledFixtures.map((fixture) => <div className="wled-device-row" key={fixture.id}><div className="wled-icon"><Wifi size={16} /></div><div className="wled-device-info"><b>{fixture.name}</b><span>{fixture.ip || 'No host set'} · segment {fixture.segment || 0}</span></div><span className={`online-pill ${fixture.online ? 'online' : ''}`}><span />{fixture.online ? 'ONLINE' : 'OFFLINE'}</span><button className="mini-link-button" disabled={testingWled === fixture.id} onClick={() => onWledTest(fixture)}>{testingWled === fixture.id ? <RefreshCw size={13} className="spin" /> : <Wifi size={13} />} Test</button></div>) : <div className="empty-connect"><Wifi size={20} /><span>Patch a WLED fixture to configure its host and segment.</span></div>}</div>
      </section>
    </div>
    <section className="surface-panel api-quick-panel"><div className="api-quick-title"><div className="api-icon"><Monitor size={17} /></div><div><div className="eyebrow">HTTP API & FREESHOW</div><h3>Trigger a cue from your show-control system</h3></div></div><div className="api-quick-content"><div><span className="api-label">BASE URL</span><code>{baseForApi}</code></div><div><span className="api-label">TOKEN</span><code>{state.triggerToken}</code></div><button className="secondary-button" onClick={() => onCopy(`${baseForApi}/api/trigger?triggerToken=${encodeURIComponent(state.triggerToken)}&cueId=YOUR_CUE_ID`, 'api')}><Copy size={14} />{copyState === 'api' ? 'Copied' : 'Copy trigger URL'}</button></div><div className="api-quick-foot"><span>FreeShow-compatible GET trigger</span><button className="text-button" onClick={() => onCopy(`${baseForApi}/api/trigger?triggerToken=${encodeURIComponent(state.triggerToken)}&cueId=YOUR_CUE_ID`, 'api')}>View API details <span>↗</span></button></div></section>
    <div className="connection-footnote"><span><span className="status-dot green" /> Console service on this Mac</span><span>Phone fixtures require the phone and console to reach this Mac on the same network.</span></div>
  </div>;
}

function SettingsView({ state, onGlobalFade, onToken, onCopy, copyState, onNotify }: {
  state: GlowState; onGlobalFade: (value: number) => void; onToken: (value: string) => void;
  onCopy: (value: string, label: string) => void; copyState: string; onNotify: (message: string) => void;
}) {
  const makeToken = () => `glow-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}`;
  const host = state.networks?.[0] || window.location.hostname;
  const base = state.tunnel?.running && state.tunnel.url ? state.tunnel.url : `http://${host}:8787`;
  const triggerUrl = `${base}/api/trigger?triggerToken=${encodeURIComponent(state.triggerToken)}&cueId=YOUR_CUE_ID`;
  return <div className="view-stack">
    <PageIntro eyebrow="CONSOLE PREFERENCES" title="Settings" description="Set your default transition and manage the token used by external cue triggers." />
    <div className="settings-layout">
      <section className="surface-panel settings-card"><div className="panel-heading"><div><div className="eyebrow">PROGRAMMER DEFAULTS</div><h3>Fade behavior</h3></div><div className="settings-icon"><Sun size={17} /></div></div><p className="panel-description">New scenes use this transition unless the scene has its own fade time.</p><label className="field-label settings-fade-field">Default scene fade <div className="input-with-unit"><input type="number" min="0" max="30000" step="100" value={state.globalFadeMs} onChange={(event) => onGlobalFade(Math.max(0, Number(event.target.value)))} /><span>ms</span></div></label><div className="fade-presets">{[0, 500, 1000, 2500].map((value) => <button key={value} className={state.globalFadeMs === value ? 'selected' : ''} onClick={() => onGlobalFade(value)}>{value === 0 ? 'Cut' : `${(value / 1000).toFixed(value % 1000 ? 1 : 0)}s`}</button>)}</div></section>
      <section className="surface-panel settings-card api-settings-card"><div className="panel-heading"><div><div className="eyebrow">HTTP API</div><h3>FreeShow triggerToken</h3></div><div className="api-icon"><Link2 size={17} /></div></div><p className="panel-description">Use this token in a trigger URL to recall a scene or hit. Treat it like a password when a public tunnel is active.</p><div className="token-field"><code>{state.triggerToken}</code><button className="icon-button" onClick={() => onCopy(state.triggerToken, 'token')} title="Copy token">{copyState === 'token' ? <Check size={15} /> : <Copy size={15} />}</button><button className="icon-button" onClick={() => { onToken(makeToken()); onNotify('Trigger token rotated'); }} title="Generate new token"><RefreshCw size={15} /></button></div><div className="api-endpoint-list"><div><span>GET trigger URL</span><code>{triggerUrl}</code></div><div><span>POST trigger</span><code>{base}/api/trigger</code></div><div><span>Recall endpoint</span><code>{base}/api/cues/:cueId/recall</code></div></div></section>
    </div>
    <section className="surface-panel api-docs-panel"><div className="panel-heading"><div><div className="eyebrow">QUICK REFERENCE</div><h3>HTTP API</h3></div><span className="protocol-badge">LOCAL · PORT 8787</span></div><div className="api-doc-cards"><ApiDoc method="GET" endpoint="/api/health" description="Check that the local service is running." example={`curl ${base}/api/health`} onCopy={() => onCopy(`curl ${base}/api/health`, 'health')} copied={copyState === 'health'} /><ApiDoc method="GET" endpoint="/api/cues" description="List available scenes and hits." example={`curl ${base}/api/cues`} onCopy={() => onCopy(`curl ${base}/api/cues`, 'cues')} copied={copyState === 'cues'} /><ApiDoc method="GET" endpoint="/api/trigger?triggerToken=…&cueId=…" description="FreeShow-friendly trigger URL. Returns JSON; scene fade comes from the cue." example={`curl '${triggerUrl}'`} onCopy={() => onCopy(`curl '${triggerUrl}'`, 'trigger')} copied={copyState === 'trigger'} /><ApiDoc method="POST" endpoint="/api/trigger" description="Trigger a cue with a JSON body; optional fadeMs overrides a scene fade." example={`curl -X POST ${base}/api/trigger -H 'content-type: application/json' -d '{"triggerToken":"${state.triggerToken}","cueId":"YOUR_CUE_ID","fadeMs":700}'`} onCopy={() => onCopy(`curl -X POST ${base}/api/trigger -H 'content-type: application/json' -d '{"triggerToken":"${state.triggerToken}","cueId":"YOUR_CUE_ID","fadeMs":700}'`, 'post')} copied={copyState === 'post'} /></div><div className="api-doc-note"><CircleAlert size={15} /><span>Replace <code>YOUR_CUE_ID</code> with a cue ID from <code>GET /api/cues</code>. The service is available on your LAN; the token is required for trigger routes.</span></div></section>
    <div className="settings-footer"><span><Check size={14} /> Settings save automatically to this Mac</span><button className="secondary-button" onClick={() => onCopy(triggerUrl, 'full-trigger')}><Copy size={14} />{copyState === 'full-trigger' ? 'Copied trigger URL' : 'Copy sample trigger URL'}</button></div>
  </div>;
}

function ApiDoc({ method, endpoint, description, example, onCopy, copied }: { method: string; endpoint: string; description: string; example: string; onCopy: () => void; copied: boolean }) {
  return <div className="api-doc-card"><div className="api-doc-heading"><span className={`method-pill ${method.toLowerCase()}`}>{method}</span><code>{endpoint}</code><button className="icon-button" onClick={onCopy} title="Copy example">{copied ? <Check size={14} /> : <Copy size={14} />}</button></div><p>{description}</p><pre>{example}</pre></div>;
}

function MetricCard({ label, value, icon, accent }: { label: string; value: string; icon: React.ReactNode; accent?: boolean }) {
  return <div className="metric-card"><div className={`metric-icon ${accent ? 'accent' : ''}`}>{icon}</div><div><span>{label}</span><b>{value}</b></div></div>;
}

function EmptyPanel({ icon, title, description, action }: { icon: React.ReactNode; title: string; description?: string; action?: React.ReactNode }) {
  return <div className="empty-panel"><div className="empty-icon">{icon}</div><b>{title}</b>{description && <p>{description}</p>}{action}</div>;
}

function PhoneFixture() {
  const code = new URLSearchParams(window.location.search).get('code') || '';
  const [look, setLook] = useState<FixtureLook>({ intensity: 0, color: '#ffffff' });
  const [fixtureName, setFixtureName] = useState('Phone fixture');
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [tapToWake, setTapToWake] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  useEffect(() => {
    let active = true;
    const join = () => {
      if (!active || !code) return;
      const socket = connectSocket((message) => {
        if (message.type === 'phone:joined') { setFixtureName(message.fixtureName); setConnected(true); setError(''); }
        if (message.type === 'phone:look') setLook(message.look);
        if (message.type === 'phone:error') setError(message.message);
      }, 'phone', code);
      socketRef.current = socket;
      socket.onclose = () => { setConnected(false); if (active) setTimeout(join, 1800); };
      socket.onerror = () => setConnected(false);
    };
    join();
    let wakeLock: { release: () => Promise<void> } | null = null;
    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
        if (nav.wakeLock) wakeLock = await nav.wakeLock.request('screen');
        else setTapToWake(true);
      } catch { setTapToWake(true); }
    };
    void requestWakeLock();
    return () => { active = false; socketRef.current?.close(); void wakeLock?.release(); };
  }, [code]);
  const requestFullscreen = () => { void document.documentElement.requestFullscreen?.(); setTapToWake(false); };
  const brightness = Math.max(0, Math.min(100, look.intensity)) / 100;
  return <div className="phone-view" style={{ backgroundColor: look.color, opacity: Math.max(.015, brightness) }} onClick={requestFullscreen}>
    {brightness < .03 && <div className="phone-blackout-overlay" />}
    <div className={`phone-hud ${brightness > .2 ? 'visible' : ''}`}><div className="phone-hud-top"><span className={`phone-connection-dot ${connected ? 'on' : ''}`} />{connected ? fixtureName : 'CONNECTING FIXTURE'}</div><div className="phone-hud-bottom">GLOWWEB SCREEN FIXTURE</div></div>
    {error && <div className="phone-error"><CircleAlert size={18} /><span>{error}</span><small>Check the code and Wi-Fi, then reopen this link.</small></div>}
    {!code && <div className="phone-error"><CircleAlert size={18} /><span>Missing join code</span><small>Open the fixture link or scan its QR code again.</small></div>}
    {tapToWake && connected && <button className="wake-hint" onClick={(event) => { event.stopPropagation(); requestFullscreen(); }}>Tap to keep screen awake</button>}
  </div>;
}

export default App;
