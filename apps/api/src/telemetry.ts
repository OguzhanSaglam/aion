import { createServer } from 'node:http';

/** Toagis XV's own metrics, in Prometheus text format. Labels are fixed sets, so cardinality stays bounded. */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const counters = new Map<string, number>();
const histograms = new Map<string, { counts: number[]; sum: number; n: number }>();
const label = (l: Record<string, string>) => Object.entries(l).map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`).join(',');

export const count = (name: string, labels: Record<string, string>, by = 1) => { const k = `${name}{${label(labels)}}`; counters.set(k, (counters.get(k) ?? 0) + by); };
export function observe(name: string, labels: Record<string, string>, seconds: number) {
  const k = `${name}|${label(labels)}`;
  const h = histograms.get(k) ?? { counts: BUCKETS.map(() => 0), sum: 0, n: 0 };
  BUCKETS.forEach((b, i) => { if (seconds <= b) h.counts[i]!++; });
  h.sum += seconds;
  h.n++;
  histograms.set(k, h);
}
export function exposition(): string {
  const out = [...counters].map(([k, v]) => `${k} ${v}`);
  for (const [k, h] of histograms) {
    const [name, l] = k.split('|') as [string, string];
    const sep = l ? ',' : '';
    BUCKETS.forEach((b, i) => { out.push(`${name}_bucket{${l}${sep}le="${b}"} ${h.counts[i]}`); });
    out.push(`${name}_bucket{${l}${sep}le="+Inf"} ${h.n}`, `${name}_sum{${l}} ${h.sum}`, `${name}_count{${l}} ${h.n}`);
  }
  const m = process.memoryUsage();
  out.push(`process_resident_memory_bytes ${m.rss}`, `process_uptime_seconds ${process.uptime()}`);
  return `${out.join('\n')}\n`;
}
/** Separate port, so the numbers are not exposed next to the console. */
export const serveMetrics = (port: number) => createServer((req, res) => {
  if (req.url !== '/metrics') { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(exposition());
}).listen(port);
