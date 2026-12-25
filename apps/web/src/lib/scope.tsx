import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ApiError, request } from './api.ts';
import type { Context, Me, Permission } from './types.ts';

export const RANGES = [['15m', '15 minutes', 900], ['1h', '1 hour', 3600], ['3h', '3 hours', 10_800], ['12h', '12 hours', 43_200], ['24h', '24 hours', 86_400], ['7d', '7 days', 604_800]] as const;

interface Toast { id: number; tone: 'ok' | 'crit'; text: string }
interface Scope {
  me: Me; ctx: Context; tenant: string; setTenant: (id: string) => void; project: string; setProject: (id: string) => void;
  range: { from: string; to: string } | { preset: string; seconds: number }; setRange: (r: string | { from: string; to: string }) => void; windowParams: () => string; live: boolean; can: (p: Permission) => boolean;
  toast: (tone: Toast['tone'], text: string) => void; toasts: Toast[]; dismiss: (id: number) => void;
}
const Ctx = createContext<Scope | null>(null);
export const useScope = () => { const c = useContext(Ctx); if (!c) throw new Error('No scope'); return c; };

const KEY = 'toagis.view';
const saved = (): { tenant?: string; range?: string } => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as { tenant?: string; range?: string }; } catch { return {}; } };
const save = (o: object) => { try { localStorage.setItem(KEY, JSON.stringify({ ...saved(), ...o })); } catch { /* private mode: the choice lasts for this visit */ } };

/** Organization, project and time range live in the URL, so a link shows someone else the same view. */
export function ScopeProvider({ me, fallback, children }: { me: Me; fallback: (ctx: { error: Error | null }) => ReactNode; children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('org') ?? saved().tenant;
  const tenant = me.tenants.find((t) => t.id === wanted)?.id ?? me.tenants[0]!.id;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback((tone: Toast['tone'], text: string) => { const id = Date.now() + Math.random(); setToasts((t) => [...t.slice(-2), { id, tone, text }]); setTimeout(() => dismiss(id), tone === 'ok' ? 4000 : 9000); }, [dismiss]);
  const ctx = useQuery({ queryKey: [tenant, 'context'], queryFn: ({ signal }) => request<Context>('GET', '/api/v1/context', { tenant, signal }) });

  const set = useCallback((changes: Record<string, string | null>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(changes)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true }), [setParams]);
  const preset = params.get('range') ?? saved().range ?? '3h';
  const [from, to] = [params.get('from'), params.get('to')];
  const range = useMemo<Scope['range']>(() => (from && to ? { from, to } : { preset, seconds: RANGES.find((r) => r[0] === preset)?.[2] ?? 10_800 }), [from, to, preset]);
  const value = useMemo<Scope | null>(() => (ctx.data ? {
    me, ctx: ctx.data, tenant, setTenant: (id) => { save({ tenant: id }); set({ org: id, project: null }); }, project: params.get('project') ?? '', setProject: (id) => set({ project: id || null }), range,
    setRange: (r) => { if (typeof r === 'string') { save({ range: r }); set({ range: r, from: null, to: null }); } else set({ from: r.from, to: r.to, range: null }); },
    windowParams: () => { if ('from' in range) return `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`; const now = Date.now(); return `from=${new Date(now - range.seconds * 1000).toISOString()}&to=${new Date(now).toISOString()}`; },
    live: !('from' in range), can: (p) => ctx.data.permissions.includes(p), toast, toasts, dismiss,
  } : null), [ctx.data, me, tenant, params, range, set, toast, toasts, dismiss]);
  if (!value) return fallback({ error: ctx.error });
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Search parameters that should survive navigation between pages. */
export function useKeep() {
  const [params] = useSearchParams();
  return (path: string) => {
    const [base, own] = path.split('?') as [string, string?];
    const n = new URLSearchParams(own);
    for (const k of ['org', 'project', 'range', 'from', 'to']) { const v = params.get(k); if (v && !n.has(k)) n.set(k, v); }
    const s = n.toString();
    return s ? `${base}?${s}` : base;
  };
}

const retry = (n: number, e: Error) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500);
/** Reads an API path. With `timed`, the header's time range is added and the data keeps itself current. */
export function useApi<T>(path: string | null, o: { timed?: boolean; every?: number } = {}) {
  const { tenant, windowParams, range, live } = useScope();
  return useQuery({
    queryKey: [tenant, path, o.timed ? range : null], enabled: path !== null, retry, placeholderData: keepPreviousData, staleTime: 5000, refetchInterval: o.every ?? (o.timed && live ? 30_000 : false),
    queryFn: ({ signal }) => request<T>('GET', `/api/v1${path}${o.timed ? `${path!.includes('?') ? '&' : '?'}${windowParams()}` : ''}`, { tenant, signal }),
  });
}
export function useSend<B = unknown, R = unknown>(method: string, path: string | ((b: B) => string), o: { done?: string; body?: (b: B) => unknown; onDone?: (r: R) => void; quiet?: boolean } = {}) {
  const { tenant, toast } = useScope();
  const qc = useQueryClient();
  return useMutation<R, Error, B>({
    mutationFn: (b) => { const body = o.body ? o.body(b) : b; return request<R>(method, `/api/v1${typeof path === 'string' ? path : path(b)}`, { tenant, body: body === undefined ? undefined : body }); },
    onSuccess: (r) => { if (o.done) toast('ok', o.done); void qc.invalidateQueries({ queryKey: [tenant] }); o.onDone?.(r); },
    onError: (e) => { if (!o.quiet) toast('crit', e.message); },
  });
}

/** Refreshes open views when the server says something changed. */
export function useLiveUpdates() {
  const { tenant, live, can } = useScope();
  const qc = useQueryClient();
  const allowed = can('telemetry:read');
  useEffect(() => {
    if (!live || !allowed || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/v1/stream?tenant=${encodeURIComponent(tenant)}`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    es.addEventListener('change', () => { timer ??= setTimeout(() => { timer = null; void qc.invalidateQueries({ queryKey: [tenant], refetchType: 'active' }); }, 4000); });
    return () => { es.close(); if (timer) clearTimeout(timer); };
  }, [tenant, live, allowed, qc]);
}
