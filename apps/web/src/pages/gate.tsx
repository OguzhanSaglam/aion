import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Field, Load, Notice } from '../components/ui.tsx';
import { request } from '../lib/api.ts';
import type { AuthState } from '../lib/types.ts';
import { useQuery } from '@tanstack/react-query';

/** XV between two rules, the way Roman numerals are drawn: two layers, and the links between them. */
export const Mark = () => <svg viewBox="0 0 34 28" fill="currentColor" aria-hidden><path d="M0 0H34V2.6H0zM0 25.4H34V28H0zM1.6 2.6H7.4L17 25.4H11.2zM13.9 2.6H16.7L4.6 25.4H1.8zM17.6 2.6H23.4L27 15.6 30.3 2.6H33L27.2 25.4H24.3z" /></svg>;
/** The numerals of the name are the mark, so the word stands in front of it. */
export const Logo = () => <><span>Toagis</span><Mark /></>;

/** The console's section drawing at rest, with one path traced from an agent down to a machine. */
const Art = () => (
  <div className="gate-art" aria-hidden><svg viewBox="0 0 620 500" fill="none" stroke="#fff">
    <g opacity=".34">{[0, 1, 2, 3].map((i) => <rect key={i} x={1 + i * 158} y="20" width="142" height="44" />)}{[0, 1, 2].map((i) => <rect key={i} x={40 + i * 200} y="176" width="140" height="38" />)}{[0, 1, 2].map((i) => <g key={i}><rect x={1 + i * 212} y="330" width="192" height="132" /><path d={`M${1 + i * 212} 466h192`} strokeWidth="6" /><rect x={23 + i * 212} y="366" width="150" height="28" /><rect x={23 + i * 212} y="404" width="150" height="28" /></g>)}
      <path d="M72 64C72 120 110 120 110 176M388 64C388 120 110 120 110 176M546 64C546 120 510 120 510 176M110 214C110 272 13 272 13 330V375Q13 380 18 380H23" /><path d="M510 214C510 272 437 272 437 330V413Q437 418 442 418H447" strokeDasharray="8 4" /></g>
    <g strokeWidth="3"><path d="M230 64C230 120 310 120 310 176M310 214C310 272 225 272 225 330V413Q225 418 230 418H235" /><rect x="159" y="20" width="142" height="44" fill="#fff" /><rect x="240" y="176" width="140" height="38" fill="var(--mast)" /><rect x="235" y="404" width="150" height="28" fill="var(--mast)" /></g>
  </svg></div>
);
const Gate = ({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) => <main className="gate"><div className="gate-form"><div className="stack loose"><div className="brand" role="img" aria-label="Toagis XV"><Logo /></div><div><h1>{title}</h1>{intro && <p className="muted" style={{ marginTop: 8 }}>{intro}</p>}</div>{children}</div></div><Art /></main>;

function useForm(path: string, done: () => void, extra: Record<string, unknown> = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); setBusy(true); setError(null); request('POST', path, { body: { ...Object.fromEntries(new FormData(e.currentTarget)), ...extra } }).then(done, (x: Error) => { setError(x.message); setBusy(false); }); };
  return { busy, error, onSubmit };
}
const reload = () => location.assign('/');

export function SignIn({ mode }: { mode: AuthState['mode'] }) {
  const f = useForm('/auth/login', () => location.reload());
  if (mode === 'oidc') return <Gate title="Sign in to Toagis XV"><a className="btn primary" href="/auth/login">Continue with your identity provider</a></Gate>;
  if (mode === 'dev') return <DevSignIn />;
  return <Gate title="Sign in to Toagis XV"><form className="stack" onSubmit={f.onSubmit}><Field label="Email"><input className="input" type="email" name="email" required autoComplete="username" autoFocus /></Field><Field label="Password"><input className="input" type="password" name="password" required autoComplete="current-password" /></Field>{f.error && <Notice tone="crit">{f.error}</Notice>}<button type="submit" className="btn primary" disabled={f.busy}>{f.busy ? 'Signing in' : 'Sign in'}</button><p className="small faint">Forgot your password? An admin of your organization can send you a link to choose a new one.</p></form></Gate>;
}
function DevSignIn() {
  const q = useQuery({ queryKey: ['dev-users'], queryFn: () => request<{ subject: string; name: string }[]>('GET', '/auth/dev/users') });
  return <Gate title="Test sign-in" intro="This server runs with simulated data and without passwords. Pick a role."><Load q={q}>{(l) => <div className="stack tight">{l.map((u) => <button type="button" key={u.subject} className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void request('POST', '/auth/dev/login', { body: { subject: u.subject } }).then(reload)}>{u.name}</button>)}</div>}</Load></Gate>;
}
export function Setup({ state }: { state: AuthState }) {
  const f = useForm('/auth/setup', () => location.assign('/start'));
  if (state.mode === 'oidc' && !state.user) return <SignIn mode="oidc" />;
  return <Gate title="Set up Toagis XV" intro="The setup token is in the server log, from the first start."><form className="stack" onSubmit={f.onSubmit}>
    <Field label="Setup token"><input className="input mono" name="setup_token" required autoComplete="off" autoFocus /></Field><Field label="Organization"><input className="input" name="organization" required maxLength={100} /></Field>
    <div className="pair"><Field label="First project"><input className="input" name="project" required maxLength={100} placeholder="Assistant" /></Field><Field label="Environment"><input className="input" name="environment" required maxLength={100} defaultValue="production" /></Field></div>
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
export function ResetPassword() {
  const [token] = useState(() => location.hash.slice(1));
  const [email, setEmail] = useState<string | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => { history.replaceState(null, '', '/reset'); request<{ email: string }>('POST', '/auth/reset', { body: { token } }).then((r) => setEmail(r.email), (e: Error) => setBad(e.message)); }, [token]);
  const f = useForm('/auth/reset/complete', reload, { token });
  if (bad) return <Gate title="This link cannot be used" intro={`${bad}. Ask an admin of your organization for a new one.`}><a className="btn" href="/">Go to sign-in</a></Gate>;
  if (!email) return <Gate title="Checking your link"><span /></Gate>;
  return <Gate title="Choose a new password" intro={`For ${email}. You will be signed out on every other device.`}><form className="stack" onSubmit={f.onSubmit}><input type="hidden" autoComplete="username" value={email} readOnly /><Field label="New password" hint="At least 12 characters."><input className="input" type="password" name="password" required minLength={12} maxLength={200} autoComplete="new-password" autoFocus /></Field>{f.error && <Notice tone="crit">{f.error}</Notice>}<button type="submit" className="btn primary" disabled={f.busy}>{f.busy ? 'Saving' : 'Save password'}</button></form></Gate>;
}
export function NoAccess({ subject }: { subject: string }) {
  return <Gate title="You are signed in, but not a member yet" intro="Ask an admin of your organization for an invitation link."><p className="small muted">Your sign-in ID is <span className="mono wrap-any">{subject}</span></p><button type="button" className="btn" onClick={() => void request('POST', '/auth/logout').then(reload)}>Sign out</button></Gate>;
}
