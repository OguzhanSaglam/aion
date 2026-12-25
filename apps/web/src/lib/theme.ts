export type Theme = 'light' | 'dark' | 'system';
const KEY = 'toagis.theme';
const device = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-color-scheme: dark)');
export const theme = (): Theme => { try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'system' ? v : 'light'; } catch { return 'light'; } };
export function applyTheme(t: Theme = theme()): void {
  const dark = t === 'dark' || (t === 'system' && device?.matches === true);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
export function setTheme(t: Theme): void { try { localStorage.setItem(KEY, t); } catch { /* private mode: lasts for this visit */ } applyTheme(t); }
device?.addEventListener('change', () => applyTheme());
