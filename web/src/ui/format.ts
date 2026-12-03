/**
 * Formatting for measured values. Pure and tested: every number the UI shows
 * goes through these, and a missing value is always "n/a", never a guess.
 */

export const NA = 'n/a';

export function ms(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${value.toFixed(digits)} ms`;
}

export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

export function int(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return Math.round(value).toLocaleString('en-US');
}

/**
 * A whole number with a thousands separator in the page's language: 1,538,220 in English and 1.538.220 in Spanish. The groups are
 * built here, not by `toLocaleString`, because ICU's Spanish rule leaves four-digit numbers ungrouped (4096) and the result would
 * depend on the browser's data. `int` above stays en-US for the parts of the page that have not moved to this one.
 */
export function intIn(lang: 'en' | 'es', value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  const rounded = Math.round(value);
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'es' ? '.' : ',');
  return rounded < 0 ? `-${digits}` : digits;
}
/** Provider-reported cost; OpenRouter reports USD credits. */
export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toPrecision(3)}`;
  return `$${value.toFixed(4)}`;
}

export function range(min: number, max: number, format: (v: number) => string = v => ms(v)): string {
  return `${format(min)} – ${format(max)}`;
}

export function shortHash(hash: string, length = 8): string {
  return hash.length > length * 2 ? `${hash.slice(0, length)}…${hash.slice(-4)}` : hash;
}
