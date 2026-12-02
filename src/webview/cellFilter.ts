export function cellFilter(column: string, value: unknown, missingCode?: string, exclude = false): string {
  const col = `"${column.replace(/"/g, '""')}"`;
  const op = exclude ? '^=' : '=';
  if (missingCode && /^\.(?:_|[A-Z])?$/.test(missingCode)) return `${col} ${op} ${missingCode}`;
  if (value == null || value === '') return `${exclude ? '^' : ''}missing(${col})`;
  if (typeof value === 'number' && Number.isFinite(value)) return `${col} ${op} ${value}`;
  return `${col} ${op} '${String(value).replace(/'/g, "''")}'`;
}
