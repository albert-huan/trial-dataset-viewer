export function columnWindow(widths: number[], offset: number, viewport: number) {
  const edges = [0];
  for (const width of widths) edges.push(edges[edges.length - 1] + width);
  const total = edges[widths.length];
  const from = Math.max(0, offset - 240);
  const to = Math.max(from, offset + viewport + 240);
  let first = 0;
  let end = widths.length;
  while (first < end && edges[first + 1] <= from) first++;
  while (end > first && edges[end - 1] >= to) end--;
  return { first, end, before: edges[first], after: total - edges[end], total };
}
