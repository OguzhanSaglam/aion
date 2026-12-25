import type { AttrValue, Attrs } from './decode.ts';

/** Attributes that carry prompt, response or tool payloads. Dropped at ingestion; there is no opt-in in this release. */
const PAYLOAD_KEYS = [
  /^gen_ai\.(prompt|completion)(\.\d|$)/, /^gen_ai\.prompt\.variables/, /^gen_ai\.(input|output)\.messages/, /^gen_ai\.system_instructions/,
  /^gen_ai\.tool\.(call\.(arguments|result)|definitions)/, /^gen_ai\.(retrieval\.(documents|query)|memory\.(records|query))/,
  /^gen_ai\.evaluation\.explanation/, /^(llm|traceloop|openinference|input|output)\.(prompts?|completions?|entity|value|input_messages|output_messages)/,
  /^db\.(statement|query\.(text|parameter))/, /^http\.(request|response)\.(body|header)/, /^url\.query$/,
];
const SECRET_KEYS = /(^|[._-])(authorization|password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|cookie|credential|(access|refresh|id|auth|bearer|session)[_-]?token)s?($|[._-])/i;

const SECRET_VALUES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted private key]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[redacted jwt]'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[redacted key]'],
  [/\b(ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g, '[redacted token]'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted key id]'],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s/@]+@/gi, '$1:[redacted]@'],
  [/\b(password|passwd|secret|api[_-]?key|access[_-]?token|token)(["']?\s*[=:]\s*["']?)[^\s"',;&]{4,}/gi, '$1$2[redacted]'],
];

export function redactText(s: string, max = 2048): string {
  let out = s.length > max * 4 ? s.slice(0, max * 4) : s;
  for (const [re, to] of SECRET_VALUES) out = out.replace(re, to);
  // Control characters could forge terminal output or log lines downstream.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  out = out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

const redactValue = (v: AttrValue): AttrValue => {
  if (typeof v === 'string') return redactText(v, 512);
  if (Array.isArray(v)) return v.map(redactValue);
  if (v && typeof v === 'object') return redactAttributes(v).attributes;
  return v;
};

export function redactAttributes(input: Attrs, maxAttributes = 64): { attributes: Attrs; dropped: number } {
  const attributes: Attrs = {};
  let dropped = 0;
  let kept = 0;
  for (const [key, value] of Object.entries(input)) {
    if (PAYLOAD_KEYS.some((re) => re.test(key)) || key.length > 200 || kept >= maxAttributes) { dropped++; continue; }
    attributes[key] = SECRET_KEYS.test(key) ? '[redacted]' : redactValue(value);
    kept++;
  }
  return { attributes, dropped };
}
