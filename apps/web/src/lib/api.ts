export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

export async function request<T>(method: string, path: string, o: { tenant?: string | undefined; body?: unknown; signal?: AbortSignal | undefined } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, credentials: 'same-origin', signal: o.signal ?? null, ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      headers: { accept: 'application/json', 'x-toagis-request': '1', ...(o.tenant ? { 'x-toagis-tenant': o.tenant } : {}), ...(o.body === undefined ? {} : { 'content-type': 'application/json' }) } });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'The Toagis XV server cannot be reached. Check your connection.');
  }
  const data = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `The server answered ${res.status}`);
  return data as T;
}
