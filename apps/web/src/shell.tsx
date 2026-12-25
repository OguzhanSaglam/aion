import { Activity, Bot, Box, BrainCircuit, CalendarClock, ChevronsUpDown, Command, FileClock, Gauge, LogOut, Menu, Microchip, Network, Plug, Rocket, Search, Settings as Cog, ShieldCheck, Siren, Sparkles, UserRound, Workflow } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { Field, KindIcon, Modal, Toasts } from './components/ui.tsx';
import { request } from './lib/api.ts';
import { KIND, RUN_STATUS, shortName, when } from './lib/format.ts';
import { RANGES, useApi, useKeep, useLiveUpdates, useScope } from './lib/scope.tsx';
import type { EntityKind, Incident, Permission, RunStatus } from './lib/types.ts';
import { Mark } from './pages/gate.tsx';
import { useDebounced } from './pages/runs.tsx';

const NAV: ([string, string, typeof Box, Permission] | null)[] = [
  ['/', 'Overview', Gauge, 'telemetry:read'], ['/incidents', 'Incidents', Siren, 'incidents:read'], ['/investigations', 'Investigations', Sparkles, 'incidents:read'], null,
  ['/runs', 'Agent runs', Workflow, 'telemetry:read'], ['/agents', 'Agents', Bot, 'telemetry:read'], ['/models', 'Model serving', BrainCircuit, 'telemetry:read'], null,
  ['/topology', 'Topology', Network, 'telemetry:read'], ['/infrastructure', 'Infrastructure', Box, 'telemetry:read'], ['/gpus', 'GPUs', Microchip, 'telemetry:read'], null,
  ['/policies', 'Policies and approvals', ShieldCheck, 'policies:read'], ['/audit', 'Audit log', FileClock, 'audit:read'], ['/integrations', 'Integrations', Plug, 'telemetry:read'], ['/start', 'Get started', Rocket, 'integrations:manage'], ['/settings', 'Settings', Cog, 'policies:read'],
];

export function Shell({ children }: { children: ReactNode }) {
  const s = useScope();
  const keep = useKeep();
  const at = useLocation();
  const [menu, setMenu] = useState(false);
  const [find, setFind] = useState(false);
  useLiveUpdates();
  const open = useApi<Incident[]>(s.can('incidents:read') ? '/incidents?state=open,acknowledged' : null, { every: 20_000 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the menu whenever the page changes
  useEffect(() => { setMenu(false); }, [at.pathname]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); setFind(true); } if (e.key === 'Escape') setMenu(false); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const n = open.data?.length ?? 0;
  useEffect(() => { document.title = `${n ? `(${n}) ` : ''}${NAV.find((x) => x && x[0] !== '/' && at.pathname.startsWith(x[0]))?.[1] ?? 'Overview'} | AION`; }, [n, at.pathname]);
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <button type="button" className={`scrim ${menu ? 'open' : ''}`} aria-label="Close menu" tabIndex={menu ? 0 : -1} onClick={() => setMenu(false)} />
      <nav className={`rail ${menu ? 'open' : ''}`} aria-label="Main">
        <Link className="brand" to={keep('/')}><Mark />AION</Link>
        {NAV.map((item, i) => { if (!item) return <span key={i} className="gap" />; const [to, label, I, p] = item; return s.can(p) ? <NavLink key={to} className="nav" end={to === '/'} to={keep(to)}><I aria-hidden />{label}{to === '/incidents' && n > 0 && <span className="badge" title={`${n} open`}>{n}</span>}</NavLink> : null; })}
      </nav>
      <div className="main">
        <header className="topbar">
          <button type="button" className="btn icon menu-btn" aria-label="Open menu" aria-expanded={menu} onClick={() => setMenu(true)}><Menu aria-hidden /></button>
          <OrgPicker />
          {s.ctx.projects.length > 1 && <select className="select compact" aria-label="Project" value={s.project} onChange={(e) => s.setProject(e.target.value)}><option value="">All projects</option>{s.ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
          {s.ctx.simulated && <span className="tag sim" title="Infrastructure and metrics come from a simulator">Simulated data</span>}
          <span className="grow" />
          {s.can('telemetry:read') && <><button type="button" className="btn" onClick={() => setFind(true)} aria-label="Search"><Search aria-hidden /><span className="hide-sm">Search</span><span className="faint tiny hide-sm row" style={{ gap: 1 }}><Command size={12} aria-hidden />K</span></button><RangePicker /></>}
          <UserMenu />
        </header>
        <main id="main" tabIndex={-1} style={{ outline: 'none' }}>{children}</main>
      </div>
      <Finder open={find} onClose={() => setFind(false)} />
      <Toasts />
    </div>
  );
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const off = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; document.addEventListener('pointerdown', off); document.addEventListener('keydown', esc); return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc); }; }, [open]);
  return { open, setOpen, ref };
}
function OrgPicker() {
  const s = useScope();
  const p = usePopover();
  if (s.me.tenants.length < 2) return <span className="truncate" style={{ fontWeight: 600 }}>{s.ctx.tenant.name}</span>;
  return <div ref={p.ref} style={{ position: 'relative', minWidth: 0 }}><button type="button" className="btn quiet" style={{ color: 'var(--text)', maxWidth: 220 }} aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}><span className="truncate">{s.ctx.tenant.name}</span><ChevronsUpDown aria-hidden /></button>{p.open && <div className="popover" style={{ left: 0, right: 'auto' }}>{s.me.tenants.map((t) => <button type="button" key={t.id} className="item" aria-current={t.id === s.tenant} onClick={() => { s.setTenant(t.id); p.setOpen(false); }}>{t.name}</button>)}</div>}</div>;
}
const local = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
function RangePicker() {
  const s = useScope();
  const p = usePopover();
  const r = s.range;
  const custom = 'from' in r;
  const label = custom ? `${when(r.from)} to ${when(r.to)}` : `Last ${RANGES.find((x) => x[0] === r.preset)?.[1] ?? '3 hours'}`;
  const [from, setFrom] = useState(() => local(custom ? r.from : new Date(Date.now() - 3_600_000).toISOString()));
  const [to, setTo] = useState(() => local(custom ? r.to : new Date().toISOString()));
  const ok = from && to && new Date(from) < new Date(to) && +new Date(to) - +new Date(from) <= 7 * 86_400_000;
  return <div ref={p.ref} style={{ position: 'relative' }}><button type="button" className="btn" aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}><CalendarClock aria-hidden />{label}</button>{p.open && <div className="popover">{RANGES.map(([id, l]) => <button type="button" key={id} className="item" aria-selected={!custom && r.preset === id} role="option" onClick={() => { s.setRange(id); p.setOpen(false); }}>Last {l}</button>)}<hr /><form className="stack" style={{ padding: 8 }} onSubmit={(e) => { e.preventDefault(); if (ok) { s.setRange({ from: new Date(from).toISOString(), to: new Date(to).toISOString() }); p.setOpen(false); } }}><Field label="From"><input className="input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To" hint="At most 7 days."><input className="input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></Field><button type="submit" className="btn primary" disabled={!ok}>Show this range</button></form></div>}</div>;
}
function UserMenu() {
  const s = useScope();
  const keep = useKeep();
  const p = usePopover();
  return <div ref={p.ref} style={{ position: 'relative' }}><button type="button" className="btn quiet icon" aria-label={`Account of ${s.me.user.name}`} aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}><UserRound aria-hidden /></button>{p.open && <div className="popover"><div style={{ padding: '6px 10px' }}><div style={{ fontWeight: 600 }}>{s.me.user.name}</div><div className="small muted">{[...new Set(s.ctx.roles.map((r) => r.role))].join(', ')}</div></div><hr /><Link className="item" to={keep('/settings/account')} onClick={() => p.setOpen(false)}><UserRound aria-hidden />Your account</Link><button type="button" className="item" onClick={() => void request('POST', '/auth/logout').then(() => location.assign('/'))}><LogOut aria-hidden />Sign out</button></div>}</div>;
}

function Finder({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const term = useDebounced(text.trim(), 200);
  const q = useApi<{ entities: { id: string; kind: EntityKind; name: string }[]; runs: { id: string; agent: string; status: RunStatus }[] }>(open && term.length > 1 ? `/search?q=${encodeURIComponent(term)}` : null);
  const go = useNavigate();
  const keep = useKeep();
  const s = useScope();
  const [i, setI] = useState(0);
  const pages = NAV.filter((x) => x !== null && s.can(x[3]) && (!term || x[1].toLowerCase().includes(term.toLowerCase()))).slice(0, term ? 4 : 8) as [string, string, typeof Box, Permission][];
  const items = [...(term.length > 1 ? [...(q.data?.entities ?? []).map((e) => ({ to: `/infrastructure/${e.id}`, label: shortName(e.kind, e.name), hint: KIND[e.kind], icon: <KindIcon kind={e.kind} /> })), ...(q.data?.runs ?? []).map((r) => ({ to: `/runs/${encodeURIComponent(r.id)}`, label: r.id, hint: `${r.agent}, ${RUN_STATUS[r.status].toLowerCase()}`, icon: <Activity aria-hidden /> }))] : []), ...pages.map(([to, label, I]) => ({ to, label, hint: 'Page', icon: <I aria-hidden /> }))];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new term starts from the first result
  useEffect(() => setI(0), [term]);
  const pick = (to: string) => { onClose(); setText(''); void go(keep(to)); };
  return <Modal open={open} onClose={onClose} title="Search"><div role="search"><input className="input" autoFocus placeholder="Agent, run, pod, node, GPU or page" aria-label="Search" role="combobox" aria-expanded aria-controls="finder" aria-activedescendant={items[i] ? `find-${i}` : undefined} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(items.length - 1, x + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); } if (e.key === 'Enter' && items[i]) pick(items[i].to); }} />
    <div id="finder" role="listbox" className="popover" style={{ position: 'static', border: 0, boxShadow: 'none', padding: '8px 0 0', background: 'none' }}>{items.map((x, k) => <button type="button" id={`find-${k}`} role="option" aria-selected={k === i} key={x.to} className="item" onMouseEnter={() => setI(k)} onClick={() => pick(x.to)}>{x.icon}<span className="grow truncate">{x.label}</span><span className="small faint nowrap">{x.hint}</span></button>)}{!items.length && <p className="muted" style={{ padding: 10 }}>{q.isFetching ? 'Searching' : 'Nothing found.'}</p>}</div></div></Modal>;
}
