import type { SasVariableMetadata } from '../protocol/messages';

type ColumnType = SasVariableMetadata['type'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const MISSING = /^\.(?:_|[a-z])?$/i;

export function sasColumnName(column: string): string {
  return `'${column.replace(/'/g, "''")}'n`;
}

export function sasString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Use typed SAS constants so dates and times can be compared alongside missing codes. */
export function sasFilterValue(value: string, type: ColumnType = 'string', fromInput = false): string {
  const text = fromInput ? value.trim() : value;
  const suffix = type === 'date' ? 'd' : type === 'datetime' ? 'dt' : type === 'time' ? 't' : '';
  if (fromInput && type !== 'string' && MISSING.test(text)) return text.toUpperCase();
  if (type === 'number' && NUMBER.test(text)) return text.replace(/^\+/, '');

  if (suffix) {
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/.exec(text);
    const month = iso && MONTHS[Number(iso[2]) - 1];
    if (iso && month && (type === 'date' && !iso[4] || type === 'datetime' && iso[4])) {
      const date = `${iso[3]}${month}${iso[1]}`;
      return `${sasString(iso[4] ? `${date}:${iso[4]}` : date)}${suffix}`;
    }
    const sasDate = /^\d{1,2}[a-z]{3}(?:\d{2}|\d{4})$/i;
    const sasDatetime = /^\d{1,2}[a-z]{3}(?:\d{2}|\d{4}):\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/i;
    const sasTime = /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
    if ((type === 'date' ? sasDate : type === 'datetime' ? sasDatetime : sasTime).test(text)) {
      return `${sasString(text)}${suffix}`;
    }
    const explicit = /^(?:'(?:''|[^'])*'|"(?:""|[^"])*")(dt|d|t)$/i.exec(text);
    if (fromInput && explicit?.[1].toLowerCase() === suffix) return text;
  }

  if (fromInput && /^(?:'(?:''|[^'])*'|"(?:""|[^"])*")$/.test(text)) return text;
  return sasString(text);
}

export function sasFilterList(input: string): string[] {
  // Whitespace and commas delimit list items only outside quoted literals.
  return input.match(/(?:'(?:''|[^'])*'|"(?:""|[^"])*")(?:dt|d|t)?(?=[,\s]|$)|[^,\s]+/gi) ?? [];
}

export function cellFilter(column: string, value: unknown, missingCode?: string, exclude = false, type?: ColumnType): string {
  const col = sasColumnName(column);
  const op = exclude ? '^=' : '=';
  if (missingCode && /^\.(?:_|[A-Z])?$/.test(missingCode)) return `${col} ${op} ${missingCode}`;
  if (value == null || value === '') return `${exclude ? '^' : ''}missing(${col})`;
  if (typeof value === 'number' && Number.isFinite(value)) return `${col} ${op} ${value}`;
  return `${col} ${op} ${sasFilterValue(String(value), type)}`;
}
