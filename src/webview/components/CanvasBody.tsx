import { useLayoutEffect, useMemo, useRef, type MouseEvent } from 'react';

type Column = { index: number; width: number; pinned?: boolean; gap?: boolean };
type Cell = { text: string; right?: boolean; missing?: boolean; selected?: boolean };
interface Props {
  columns: Column[];
  width: number;
  height: number;
  scrollLeft: number;
  first: number;
  count: number;
  rowHeight: number;
  cell: (row: number, col: number) => Cell;
  navigate: (row: number, col: number, action: 'down' | 'move' | 'menu' | 'double', event: MouseEvent<HTMLCanvasElement>) => void;
}

export function CanvasBody(p: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { visible, frozen } = useMemo(() => {
    let x = 0;
    let frozen = 0;
    const columns = p.columns.map((c) => {
      const positioned = { ...c, x: x - (c.pinned ? 0 : p.scrollLeft) };
      x += c.width;
      if (c.pinned) frozen += c.width;
      return positioned;
    });
    return { frozen, visible: columns.filter(c => !c.gap && c.x < p.width && c.x + c.width > (c.pinned ? 0 : frozen)) };
  }, [p.columns, p.scrollLeft, p.width]);
  const height = Math.min(p.height, p.count * p.rowHeight);
  const theme = useRef<ReturnType<typeof readTheme>>();
  const paintRef = useRef<() => void>();
  const scheduleRef = useRef<() => void>();
  const hover = useRef<{ row: number; col: number; cell: Props['cell'] }>();

  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; paintRef.current?.(); });
    };
    const refreshTheme = () => { theme.current = readTheme(canvas); schedule(); };
    scheduleRef.current = schedule;
    const observer = new MutationObserver(refreshTheme);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-vscode-theme-id', 'data-viewer-theme'] });
    window.addEventListener('resize', schedule);
    refreshTheme();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, []);

  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    paintRef.current = () => {
      if (!theme.current) return;
      const { background, foreground, selected, missing, border, font } = theme.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.ceil(p.width * dpr), h = Math.ceil(height * dpr);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = border;
      ctx.setLineDash([]);
      ctx.clearRect(0, 0, p.width, height);
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, p.width, height);
      ctx.font = font;
      ctx.textBaseline = 'middle';
      for (const col of visible) {
        const left = Math.max(col.x, col.pinned ? 0 : frozen);
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, 0, col.x + col.width - left, height);
        ctx.clip();
        for (let i = 0; i < p.count && i * p.rowHeight < height; i++) {
          const y = i * p.rowHeight;
          const cell = p.cell(p.first + i, col.index);
          if (cell.selected) {
            ctx.fillStyle = selected;
            ctx.fillRect(col.x, y, col.width, p.rowHeight);
          }
          ctx.fillStyle = cell.missing ? missing : foreground;
          ctx.textAlign = cell.right ? 'right' : 'left';
          ctx.fillText(cell.text, col.x + (cell.right ? col.width - 7 : 7), y + p.rowHeight / 2);
          ctx.strokeRect(col.x + 0.5, y + 0.5, col.width, p.rowHeight);
        }
        ctx.restore();
      }
      if (canvas.dataset.probe) canvas.dispatchEvent(new Event('sas-canvas-paint', { bubbles: true }));
    };
    scheduleRef.current?.();
  }, [p.width, height, p.count, p.rowHeight, p.first, p.cell, frozen, visible]);
  const hit = (action: Parameters<Props['navigate']>[2], event: MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const row = Math.floor((event.clientY - rect.top) / p.rowHeight);
    const col = visible.find(c => px >= Math.max(c.x, c.pinned ? 0 : frozen) && px < c.x + c.width);
    if (row < 0 || row >= p.count || !col) {
      if (hover.current) { hover.current = undefined; event.currentTarget.removeAttribute('title'); }
      return;
    }
    const previous = hover.current;
    if (action === 'move' && (previous?.row !== p.first + row || previous.col !== col.index || previous.cell !== p.cell)) {
      hover.current = { row: p.first + row, col: col.index, cell: p.cell };
      const title = p.cell(p.first + row, col.index).text;
      if (event.currentTarget.title !== title) event.currentTarget.title = title;
    }
    p.navigate(p.first + row, col.index, action, event);
  };
  return <canvas ref={ref} aria-label="数据表格（Canvas）" style={{ position: 'absolute', display: 'block', left: p.scrollLeft,
    top: p.first * p.rowHeight, width: p.width, height }}
    onMouseDown={e => hit('down', e)} onMouseMove={e => hit('move', e)}
    onDoubleClick={e => hit('double', e)} onContextMenu={e => hit('menu', e)} />;
}

function readTheme(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const color = (key: string, fallback: string) => style.getPropertyValue(`--vscode-${key}`).trim() || fallback;
  const foreground = color('editor-foreground', '#eee');
  return {
    background: color('editor-background', '#222'), foreground,
    selected: color('editor-selectionBackground', '#336699'),
    missing: color('editorWarning-foreground', foreground),
    border: color('panel-border', 'rgba(128,128,128,0.25)'),
    font: `12px ${color('editor-font-family', 'monospace')}`,
  };
}
