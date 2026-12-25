import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Field, Load, Notice } from '../components/ui.tsx';
import { request } from '../lib/api.ts';
import type { AuthState } from '../lib/types.ts';
import { useQuery } from '@tanstack/react-query';

export const Mark = () => <svg viewBox="0 0 32 32" fill="none" aria-hidden><rect width="32" height="32" rx="7" fill="var(--surface-2)" /><path d="M6 9h20M6 16h20M6 23h20" stroke="#3c5075" strokeWidth="2" strokeLinecap="round" /><path d="M11 9v3.5c0 2 1.5 3.5 3.5 3.500h3c2 0 3.5 1.5 3.5 3.500V23" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" /><circle cx="11" cy="9" r="2.8" fill="var(--accent)" /><circle cx="21" cy="23" r="2.8" fill="var(--accent)" /></svg>;

/** The product's idea as a drawing: one traced path through the layers, among many that are fine. */
const Art = () => (
  <div className="gate-art" aria-hidden><svg viewBox="0 0 560 470" fill="none">
    {[60, 190, 330].map((y, k) => <g key={y}>{[0, 1, 2, 3].map((i) => <rect key={i} x={12 + i * 138} y={y} width={122} height={k === 2 ? 108 : 40} rx={k === 2 ? 10 : 7} fill="var(--surface-1)" stroke={k === 0 && i === 1 ? 'var(--accent)' : k === 1 && i === 2 ? 'var(--accent)' : 'var(--hair)'} strokeWidth="1.5" />)}</g>)}
    {[0, 1, 2, 3].flatMap((i) => [0, 1].map((r) => <rect key={`${i}${r}`} x={26 + i * 138} y={346 + r * 42} width={94} height={30} rx={5} fill="var(--surface-2)" stroke={i === 3 && r === 1 ? 'var(--accent)' : 'none'} strokeWidth="1.5" />))}
    <g stroke="var(--wire)" strokeWidth="1.5" strokeLinecap="round"><path d="M73 100C73 145 211 145 211 190" /><path d="M349 100C349 145 73 145 73 190" strokeDasharray="9 4" /><path d="M487 100C487 145 487 145 487 190" /><path d="M73 230C73 280 73 280 73 330" /><path d="M211 230C211 280 211 280 211 330" strokeDasharray="9 4" /><path d="M487 230C487 280 349 280 349 330" strokeDasharray=".1 5.5" strokeWidth="2.2" /></g>
    <path d="M211 100C211 145 349 145 349 190M349 230C349 285 419 275 419 330V398Q419 403 424 403H440" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" />
  </svg></div>
);
const Gate = ({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) => <main className="gate"><div className="gate-form"><div className="stack" style={{ gap: 22 }}><div style={{ width: 40 }}><Mark /></div><div className="stack tight"><h1>{title}</h1>{intro && <p className="muted">{intro}</p>}</div>{children}</div></div><Art /></main>;

function useForm(path: string, done: () => void, extra: Record<string, unknown> = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); setBusy(true); setError(null); request('POST', path, { body: { ...Object.fromEntries(new FormData(e.currentTarget)), ...extra } }).then(done, (x: Error) => { setError(x.message); setBusy(false); }); };
  return { busy, error, onSubmit };
}
const reload = () => location.assign('/');

export function SignIn({ mode }: { mode: AuthState['mode'] }) {
  const f = useForm('/auth/login', () => location.reload());
  if (mode === 'oidc') return <Gate title="Sign in to AION"><a className="btn primary" href="/auth/login">Continue with your identity provider</a></Gate>;
  if (mode === 'dev') return <DevSignIn />;
  return <Gate title="Sign in to AION"><form className="stack" onSubmit={f.onSubmit}><Field label="Email"><input className="input" type="email" name="email" required autoComplete="username" autoFocus /></Field><Field label="Password"><input className="input" type="password" name="password" required autoComplete="current-password" /></Field>{f.error && <Notice tone="crit">{f.error}</Notice>}<button type="submit" className="btn primary" disabled={f.busy}>{f.busy ? 'Signing in' : 'Sign in'}</button><p className="small faint">Forgot your password? The person who runs this server can reset it.</p></form></Gate>;
}
function DevSignIn() {
  const q = useQuery({ queryKey: ['dev-users'], queryFn: () => request<{ subject: string; name: string }[]>('GET', '/auth/dev/users') });
  return <Gate title="Test sign-in" intro="This server runs with simulated data and without passwords. Pick a role."><Load q={q}>{(l) => <div className="stack tight">{l.map((u) => <button type="button" key={u.subject} className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void request('POST', '/auth/dev/login', { body: { subject: u.subject } }).then(reload)}>{u.name}</button>)}</div>}</Load></Gate>;
}
export function Setup({ state }: { state: AuthState }) {
  const f = useForm('/auth/setup', () => location.assign('/start'));
  if (state.mode === 'oidc' && !state.user) return <SignIn mode="oidc" />;
  return <Gate title="Set up AION" intro="The setup token is in the server log, from the first start."><form className="stack" onSubmit={f.onSubmit}>
    <Field label="Setup token"><input className="input mono" name="setup_token" required autoComplete="off" autoFocus /></Field><Field label="Organization"><input className="input" name="organization" required maxLength={100} /></Field>
    <div className="row"><Field label="First project"><input className="input" name="project" required maxLength={100} placeholder="Assistant" /></Field><Field label="Environment"><input className="input" name="environment" required maxLength={100} defaultValue="production" /></Field></div>
    {!state.user && <><Field label="Your name"><input className="input" name="name" required maxLength={100} autoComplete="name" /></Field><Field label="Email"><input className="input" type="email" name="email" required autoComplete="username" /></Field><Field label="Password" hint="At least 12 characters."><input className="input" type="password" name="password" required minLength={12} maxLength={200} autoComplete="new-password" /></Field></>}
    {f.error && <Notice tone="crit">{f.error}</Notice>}<button type="submit" className="btn primary" disabled={f.busy}>{f.busy ? 'Setting up' : 'Create organization'}</button></form></Gate>;
}
export function AcceptInvite({ state }: { state: AuthState }) {
  const [token] = useState(() => location.hash.slice(1));
  const [info, setInfo] = useState<{ organization: string; email: string; role: string } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => { history.replaceState(null, '', '/invite'); request<NonNullable<typeof info>>('POST', '/auth/invite', { body: { token } }).then(setInfo, (e: Error) => setBad(e.message)); }, [token]);
  const f = useForm('/auth/invite/accept', reload, { token });
  if (bad) return <Gate title="This invitation cannot be used" intro={`${bad}. Ask the person who invited you for a new link.`}><a className="btn" href="/">Go to sign-in</a></Gate>;
  if (!info) return <Gate title="Checking your invitation"><span /></Gate>;
  if (state.mode === 'oidc' && !state.user) return <Gate title={`Join ${info.organization}`} intro={`Sign in as ${info.email}, then open the invitation link again.`}><a className="btn primary" href="/auth/login">Continue with your identity provider</a></Gate>;
  return <Gate title={`Join ${info.organization}`} intro={`You were invited as ${info.role}, with ${info.email}.`}><form className="stack" onSubmit={f.onSubmit}>{!state.user && <><Field label="Your name"><input className="input" name="name" required maxLength={100} autoComplete="name" /></Field><Field label="Choose a password" hint="At least 12 characters."><input className="input" type="password" name="password" required minLength={12} maxLength={200} autoComplete="new-password" /></Field></>}{f.error && <Notice tone="crit">{f.error}</Notice>}<button type="submit" className="btn primary" disabled={f.busy}>{f.busy ? 'Joining' : 'Join'}</button></form></Gate>;
}
export function NoAccess({ subject }: { subject: string }) {
  return <Gate title="You are signed in, but not a member yet" intro="Ask an admin of your organization for an invitation link."><p className="small muted">Your sign-in ID is <span className="mono wrap-any">{subject}</span></p><button type="button" className="btn" onClick={() => void request('POST', '/auth/logout').then(reload)}>Sign out</button></Gate>;
}
