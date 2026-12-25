import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { Component, type ReactNode, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { Empty, Notice } from './components/ui.tsx';
import { ApiError, request } from './lib/api.ts';
import { ScopeProvider, useKeep, useScope } from './lib/scope.tsx';
import type { AuthState, Me } from './lib/types.ts';
import { AcceptInvite, NoAccess, ResetPassword, Setup, SignIn } from './pages/gate.tsx';
import { Audit, Integrations, Policies } from './pages/governance.tsx';
import { IncidentPage, Incidents, InvestigationPage, Investigations } from './pages/incidents.tsx';
import { EntityPage, Gpus, Infrastructure, Models, TopologyPage } from './pages/infrastructure.tsx';
import { Overview } from './pages/overview.tsx';
import { Agents, Run, Runs } from './pages/runs.tsx';
import { Settings } from './pages/settings.tsx';
import { Start } from './pages/start.tsx';
import { Shell } from './shell.tsx';

class Boundary extends Component<{ children: ReactNode; at: string }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidUpdate(p: { at: string }) { if (p.at !== this.props.at && this.state.error) this.setState({ error: null }); }
  override render() { return this.state.error ? <div className="page"><Notice tone="crit">This page could not be drawn: {this.state.error.message} <button type="button" className="btn" onClick={() => location.reload()}>Reload</button></Notice></div> : this.props.children; }
}

export const makeClient = () => {
  const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } } });
  // A session that ends while the console is open leads back to sign-in instead of to a page of errors.
  client.getQueryCache().subscribe((e) => { if (e.type === 'updated' && e.action.type === 'error' && e.action.error instanceof ApiError && e.action.error.status === 401) void client.invalidateQueries({ queryKey: ['auth'] }); });
  return client;
};

export function App({ client }: { client: QueryClient }) {
  return <QueryClientProvider client={client}><BrowserRouter><Root /></BrowserRouter></QueryClientProvider>;
}
function Root() {
  const auth = useQuery({ queryKey: ['auth'], queryFn: () => request<AuthState>('GET', '/auth/state') });
  const at = useLocation();
  const user = auth.data?.user?.subject;
  const me = useQuery({ queryKey: ['me', user], queryFn: () => request<Me>('GET', '/api/v1/me'), enabled: Boolean(user) });
  if (auth.error || me.error) return <div className="page"><Notice tone="crit">{(auth.error ?? me.error)!.message} <button type="button" className="btn" onClick={() => location.reload()}>Try again</button></Notice></div>;
  if (!auth.data || (user && !me.data)) return null;
  if (auth.data.needs_setup) return <Setup state={auth.data} />;
  if (at.pathname === '/invite') return <AcceptInvite state={auth.data} />;
  if (at.pathname === '/reset' && auth.data.mode === 'local') return <ResetPassword />;
  if (!user) return <SignIn mode={auth.data.mode} />;
  if (!me.data!.tenants.length) return <NoAccess subject={user} />;
  return <ScopeProvider me={me.data!} fallback={({ error }) => (error ? <div className="page"><Notice tone="crit">{error.message}</Notice></div> : null)}><Shell><Pages /></Shell></ScopeProvider>;
}
function Pages() {
  const at = useLocation();
  const { can } = useScope();
  const keep = useKeep();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts at the top
  useEffect(() => { scrollTo(0, 0); }, [at.pathname]);
  return <Boundary at={at.pathname}><Routes>
    <Route path="/" element={can('telemetry:read') ? <Overview /> : <Navigate to={keep('/audit')} replace />} />
    <Route path="/runs" element={<Runs />} /><Route path="/runs/:id" element={<Run key={at.pathname} />} /><Route path="/agents" element={<Agents />} />
    <Route path="/topology" element={<TopologyPage />} /><Route path="/infrastructure" element={<Infrastructure />} /><Route path="/infrastructure/:id" element={<EntityPage key={at.pathname} />} /><Route path="/gpus" element={<Gpus />} /><Route path="/models" element={<Models />} />
    <Route path="/incidents" element={<Incidents />} /><Route path="/incidents/:id" element={<IncidentPage key={at.pathname} />} /><Route path="/investigations" element={<Investigations />} /><Route path="/investigations/:id" element={<InvestigationPage key={at.pathname} />} />
    <Route path="/policies" element={<Policies />} /><Route path="/audit" element={<Audit />} /><Route path="/integrations" element={<Integrations />} /><Route path="/start" element={<Start />} /><Route path="/settings/:tab?" element={<Settings />} />
    <Route path="*" element={<div className="page"><Empty title="There is no page at this address">Check the link, or use the menu.</Empty></div>} />
  </Routes></Boundary>;
}
