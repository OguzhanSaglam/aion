import { Menu, Search } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { Field, Modal, Toasts } from './components/ui.tsx';
import { request } from './lib/api.ts';
import { KIND, RUN_STATUS, shortName, when } from './lib/format.ts';
import { RANGES, useApi, useKeep, useLiveUpdates, useScope } from './lib/scope.tsx';
import { setTheme, type Theme, theme } from './lib/theme.ts';
import type { EntityKind, Incident, Permission, RunStatus } from './lib/types.ts';
import { Mark } from './pages/gate.tsx';
import { useDebounced } from './pages/runs.tsx';

type Item = [path: string, label: string, permission: Permission];
const NAV: [group: string | null, items: Item[]][] = [
  [null, [['/', 'Overview', 'telemetry:read'], ['/incidents', 'Incidents', 'incidents:read'], ['/investigations', 'Investigations', 'incidents:read']]],
  ['Agents', [['/runs', 'Runs', 'telemetry:read'], ['/agents', 'Agents', 'telemetry:read'], ['/models', 'Model serving', 'telemetry:read']]],
  ['Infrastructure', [['/topology', 'Topology', 'telemetry:read'], ['/infrastructure', 'Resources', 'telemetry:read'], ['/gpus', 'GPUs', 'telemetry:read']]],
  ['Governance', [['/policies', 'Policies and approvals', 'policies:read'], ['/audit', 'Audit log', 'audit:read']]],
  ['Administration', [['/integrations', 'Integrations', 'telemetry:read'], ['/start', 'Get started', 'integrations:manage'], ['/settings', 'Settings', 'policies:read']]],
];
const ITEMS = NAV.flatMap(([, items]) => items);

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
  useEffect(() => { document.title = `${n ? `(${n}) ` : ''}${ITEMS.find(([to]) => to !== '/' && at.pathname.startsWith(to))?.[1] ?? 'Overview'} | AION`; }, [n, at.pathname]);
  const projects = (cls: string) => s.ctx.projects.length > 1 && <select className={cls} aria-label="Project" value={s.project} onChange={(e) => s.setProject(e.target.value)}><option value="">All projects</option>{s.ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="mast">
        <button type="button" className="btn icon menu-btn" aria-label="Open menu" aria-expanded={menu} onClick={() => setMenu(true)}><Menu aria-hidden /></button>
        <Link className="brand" to={keep('/')} aria-label="AION, overview"><Mark /><span className="hide-sm">AION</span></Link>
        <OrgPicker />
        {projects('select compact hide-sm')}
        {s.ctx.simulated && <span className="sim hide-sm" title="Infrastructure and metrics come from a simulator">Simulated data</span>}
        <span className="grow hide-sm" />
        {s.can('telemetry:read') && <><button type="button" className="btn find" onClick={() => setFind(true)} aria-label="Search"><span className="hide-sm">Search</span><span className="hide-sm">{/Mac|iP(hone|ad)/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'}</span><Search className="only-sm" aria-hidden /></button><RangePicker /></>}
        <UserMenu />
      </header>
      <button type="button" className={`scrim ${menu ? 'open' : ''}`} aria-label="Close menu" tabIndex={menu ? 0 : -1} onClick={() => setMenu(false)} />
      <nav className={`rail ${menu ? 'open' : ''}`} aria-label="Main">
        <div className="project only-sm">{projects('select')}</div>
        {NAV.map(([group, items]) => { const mine = items.filter(([, , p]) => s.can(p)); return mine.length > 0 && <div key={group}>{group && <h2>{group}</h2>}{mine.map(([to, label]) => <NavLink key={to} end={to === '/'} to={keep(to)}>{label}{to === '/incidents' && n > 0 && <span className="count" title={`${n} open`}>{n}</span>}</NavLink>)}</div>; })}
      </nav>
      <main id="main" className="main" tabIndex={-1} style={{ outline: 'none' }}>{children}</main>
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
  if (s.me.tenants.length < 2) return <span className="org truncate">{s.ctx.tenant.name}</span>;
  return <div ref={p.ref} className="org" style={{ position: 'relative', minWidth: 0, padding: 0 }}><button type="button" className="btn" style={{ maxWidth: '100%', padding: '0 10px' }} aria-label={`Organization: ${s.ctx.tenant.name}`} aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}><span className="truncate">{s.ctx.tenant.name}</span><svg width="10" height="6" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden style={{ width: 10, height: 6 }}><path d="m1 1 4 4 4-4" /></svg></button>{p.open && <div className="popover" style={{ left: 0, right: 'auto' }}>{s.me.tenants.map((t) => <button type="button" key={t.id} className="item" aria-current={t.id === s.tenant} onClick={() => { s.setTenant(t.id); p.setOpen(false); }}>{t.name}</button>)}</div>}</div>;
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
  return <div ref={p.ref} style={{ position: 'relative' }}><button type="button" className="btn" aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}>{label}</button>{p.open && <div className="popover">{RANGES.map(([id, l]) => <button type="button" key={id} className="item" aria-current={!custom && r.preset === id} onClick={() => { s.setRange(id); p.setOpen(false); }}>Last {l}</button>)}<hr /><form className="stack pad" onSubmit={(e) => { e.preventDefault(); if (ok) { s.setRange({ from: new Date(from).toISOString(), to: new Date(to).toISOString() }); p.setOpen(false); } }}><Field label="From"><input className="input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To" hint="At most 7 days."><input className="input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></Field><button type="submit" className="btn primary" disabled={!ok}>Show this range</button></form></div>}</div>;
}
const THEMES: [Theme, string][] = [['light', 'Light'], ['dark', 'Dark'], ['system', 'Same as this device']];
function UserMenu() {
  const s = useScope();
  const keep = useKeep();
  const p = usePopover();
  const [look, setLook] = useState<Theme>(theme);
  const initials = s.me.user.name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map((w) => w[0]?.toLocaleUpperCase() ?? '').join('');
  return <div ref={p.ref} style={{ position: 'relative' }}><button type="button" className="btn icon" aria-label={`Account of ${s.me.user.name}`} aria-expanded={p.open} onClick={() => p.setOpen(!p.open)}><span className="avatar" aria-hidden>{initials}</span></button>{p.open && <div className="popover">
    <div className="pad"><div className="strong">{s.me.user.name}</div><div className="small muted cap">{[...new Set(s.ctx.roles.map((r) => r.role))].join(', ')}</div></div><hr />
    <div className="pad"><Field label="Appearance"><select className="select" value={look} onChange={(e) => { const t = e.target.value as Theme; setLook(t); setTheme(t); }}>{THEMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field></div><hr />
    <Link className="item" to={keep('/settings/account')} onClick={() => p.setOpen(false)}>Your account</Link><button type="button" className="item" onClick={() => void request('POST', '/auth/logout').then(() => location.assign('/'))}>Sign out</button></div>}</div>;
}

function Finder({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const term = useDebounced(text.trim(), 200);
  const q = useApi<{ entities: { id: string; kind: EntityKind; name: string }[]; runs: { id: string; agent: string; status: RunStatus }[] }>(open && term.length > 1 ? `/search?q=${encodeURIComponent(term)}` : null);
  const go = useNavigate();
  const keep = useKeep();
  const s = useScope();
  const [i, setI] = useState(0);
  const pages = ITEMS.filter(([, label, p]) => s.can(p) && (!term || label.toLowerCase().includes(term.toLowerCase()))).slice(0, term ? 4 : 8);
  const items = [...(term.length > 1 ? [...(q.data?.entities ?? []).map((e) => ({ to: `/infrastructure/${e.id}`, label: shortName(e.kind, e.name), hint: KIND[e.kind] })), ...(q.data?.runs ?? []).map((r) => ({ to: `/runs/${encodeURIComponent(r.id)}`, label: r.id, hint: `Run of ${r.agent}, ${RUN_STATUS[r.status].toLowerCase()}` }))] : []), ...pages.map(([to, label]) => ({ to, label, hint: 'Page' }))];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new term starts from the first result
  useEffect(() => setI(0), [term]);
  const pick = (to: string) => { onClose(); setText(''); void go(keep(to)); };
  return <Modal open={open} onClose={onClose} title="Search"><div role="search"><input className="input" autoFocus placeholder="Agent, run, pod, node, GPU or page" aria-label="Search" role="combobox" aria-expanded aria-controls="finder" aria-activedescendant={items[i] ? `find-${i}` : undefined} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(items.length - 1, x + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); } if (e.key === 'Enter' && items[i]) pick(items[i].to); }} />
    <div id="finder" role="listbox" aria-label="Results" className="popover finder">{items.map((x, k) => <button type="button" id={`find-${k}`} role="option" aria-selected={k === i} key={x.to} className="item" onMouseEnter={() => setI(k)} onClick={() => pick(x.to)}><span className="grow truncate">{x.label}</span><span className="small faint nowrap">{x.hint}</span></button>)}</div>{!items.length && <p className="muted" style={{ paddingTop: 14 }}>{q.isFetching ? 'Searching' : 'Nothing found.'}</p>}</div></Modal>;
}
