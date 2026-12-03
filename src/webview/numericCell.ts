/** Numeric text is kept intact for display and copying; only calculations use doubles. */
export function numericCellValue(value: unknown, columnType: string): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (columnType !== 'number' || typeof value !== 'string' ||
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
