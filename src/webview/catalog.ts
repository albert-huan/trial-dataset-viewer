import type { FormatCatalogMap, SasVariableMetadata } from '../protocol/messages';

function numericKey(value: string | number): [number, number] | undefined {
  const s = String(value).trim();
  if (/^\.(?:_|[A-Z])?$/i.test(s)) {
    return [0, s === '._' ? 0 : s === '.' ? 1 : s.toUpperCase().charCodeAt(1) - 63];
  }
  return s && Number.isFinite(Number(s)) ? [1, Number(s)] : undefined;
}

export function catalogLabel(catalog: FormatCatalogMap | undefined, column: SasVariableMetadata, raw: unknown): string | undefined {
  if (!catalog || !column.sasFormat) return;
  const exact = column.sasFormat.trim().toUpperCase().replace(/\.$/, '');
  const widthless = column.sasFormat.trim().toUpperCase().replace(/\d+\.(?:\d+)?$/, '');
  // Prefer the exact format name, including any digit that belongs to it.
  const candidates = [exact, widthless, exact.replace(/\d+$/, '')];
  const key = candidates.find(k => Object.hasOwn(catalog, k));
  if (!key) return;
  const format = catalog[key];
  if (format === null) return;
  const character = column.rawType === 'character';
  const value = raw == null ? (character ? '' : '.') : raw;
  if (typeof value !== 'string' && typeof value !== 'number') return;
  if (!Array.isArray(format)) {
    const s = String(value);
    if (Object.hasOwn(format, s)) return format[s];
    if (!character && typeof value === 'number' && Object.hasOwn(format, `${value}.0`)) return format[`${value}.0`];
    return;
  }
  const a = character ? undefined : numericKey(value);
  const compare = (bound: string, fuzz: number) => {
    if (character) {
      const x = String(value).replace(/ +$/, ''), y = bound.replace(/ +$/, '');
      return x === y ? 0 : x < y ? -1 : 1;
    }
    const b = numericKey(bound);
    if (!a || !b) return NaN;
    if (a[0] !== b[0]) return a[0] - b[0];
    const delta = a[1] - b[1];
    return a[0] === 1 && Math.abs(delta) <= fuzz ? 0 : delta;
  };
  let other: string | undefined;
  for (const rule of format) {
    if (rule.flags.includes('O')) { other = rule.label; continue; }
    const lower = rule.flags.includes('L') ? (a?.[0] === 0 ? NaN : Infinity) : compare(rule.start, rule.fuzz ?? 0);
    const upper = rule.flags.includes('H') ? -Infinity : compare(rule.end, rule.fuzz ?? 0);
    if ((rule.excludeStart ? lower > 0 : lower >= 0) && (rule.excludeEnd ? upper < 0 : upper <= 0)) return rule.label;
  }
  return other;
}
