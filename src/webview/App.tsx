import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ColumnDistinctResult,
  ColumnProfileResult,
  ExtToWebviewMessage,
  FilterRuleGroup,
  HeaderDisplayMode,
  SasDatasetMetadata,
  SasVariableMetadata,
  SortSpec,
  ValueDisplayMode,
} from '../protocol/messages';
import { vscode } from './vscodeApi';
import { ColumnsSidebar } from './components/ColumnsSidebar';
import { ViyaFilterBuilderModal } from './components/ViyaFilterBuilderModal';
import { ColumnFilterPopover } from './components/ColumnFilterPopover';
import { QuickFilterBar } from './components/QuickFilterBar';
import { SideInspectorDrawer } from './components/SideInspectorDrawer';
import { VariablesTabView } from './components/VariablesTabView';
import { columnWindow } from './gridWindow';
import { CanvasBody } from './components/CanvasBody';
import { catalogLabel } from './catalog';
import { cellFilter } from './cellFilter';
import { runCanvasProbe } from './canvasProbe';

const ROW_HEIGHT = 26;
const ROWNUM_COL_WIDTH = 62;

interface BlockEntry {
  rows: Record<string, unknown>[];
  rawRows?: Record<string, unknown>[];
  specialMissing?: Record<string, string>;
}

interface CellCoords {
  rowIdx: number;
  colIdx: number;
}

export const App: React.FC = () => {
  const saved = useMemo(() => vscode.getState() || {}, []);

  const [metadata, setMetadata] = useState<SasDatasetMetadata | null>(null);
  const [canvasProbe, setCanvasProbe] = useState(false);
  const [pageSize, setPageSize] = useState<number>(500);
  const [activeTab, setActiveTab] = useState<'table' | 'variables'>(saved.activeTab || 'table');

  // 左侧变量勾选侧边栏状态（严格支持一键关闭与窄屏自动收起）
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(saved.sidebarOpen ?? true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(saved.sidebarWidth || 235);
  const [selectedColumns, setSelectedColumns] = useState<string[]>(saved.selectedColumns || []);
  const [pinnedColumns, setPinnedColumns] = useState<string[]>(saved.pinnedColumns || []);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});

  // 表头与格式化显示状态
  const [headerMode, setHeaderMode] = useState<HeaderDisplayMode>(
    saved.headerMode || 'name-label-format'
  );
  const [valueMode, setValueMode] = useState<ValueDisplayMode>(saved.valueMode || 'formatted');

  // 筛选与排序状态
  const [whereInput, setWhereInput] = useState<string>(saved.whereInput || '');
  const [appliedWhere, setAppliedWhere] = useState<string>(saved.appliedWhere || '');
  const [filterTree, setFilterTree] = useState<FilterRuleGroup | undefined>(undefined);
  const [showBuilderModal, setShowBuilderModal] = useState(false);
  const [showQuickFilter, setShowQuickFilter] = useState(false);
  const [orderBy, setOrderBy] = useState<SortSpec[]>(saved.orderBy || []);
  const [queryError, setQueryError] = useState<string | null>(null);

  // 分页虚拟块缓存 (blockIndex -> BlockEntry)
  const [blocks, setBlocks] = useState<Record<number, BlockEntry>>({});
  const firstBlockReady = Boolean(blocks[0]?.rows.length);
  useEffect(() => {
    const grid = gridContainerRef.current;
    const canvas = grid?.querySelector('canvas');
    if (!canvasProbe || !firstBlockReady || !grid || !canvas) return;
    return runCanvasProbe(grid, canvas, result => vscode.postMessage({ type: 'CANVAS_PROBE',
      payload: { ...result, engine: metadata?.engineName ?? '', rows: metadata?.rowCount ?? 0 } }));
  }, [canvasProbe, firstBlockReady, metadata]);
  const pendingBlocksRef = useRef<Set<number>>(new Set());
  const queryVersionRef = useRef<number>(1);
  const [totalFilteredRows, setTotalFilteredRows] = useState<number>(0);
  const [lastExecMs, setLastExecMs] = useState<number>(0);

  // 虚拟滚动视口状态
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(900);
  const [viewportHeight, setViewportHeight] = useState<number>(600);

  // 矩形框选状态 (用于底部状态栏 Excel 风格实时汇总与 Ctrl+C TSV 复制)
  const [selStart, setSelStart] = useState<CellCoords | null>(null);
  const [selEnd, setSelEnd] = useState<CellCoords | null>(null);
  const isDraggingSelRef = useRef(false);

  // 列头漏斗弹窗与右键菜单
  const [funnelTarget, setFunnelTarget] = useState<{
    variable: SasVariableMetadata;
    rect: { left: number; bottom: number };
  } | null>(null);
  const [distinctData, setDistinctData] = useState<ColumnDistinctResult | null>(null);
  const distinctRequest = useRef(0);
  const profileRequest = useRef(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    colName: string;
    value: unknown;
    isNumeric: boolean;
    missingCode?: string;
  } | null>(null);

  // 右侧检视面板状态
  const [rightDrawerOpen, setRightDrawerOpen] = useState<boolean>(false);
  const [rightDrawerMode, setRightDrawerMode] = useState<'column' | 'record'>('column');
  const [activeColumnName, setActiveColumnName] = useState<string | null>(null);
  const [columnProfile, setColumnProfile] = useState<ColumnProfileResult | null>(null);
  const [activeRecordRowIdx, setActiveRecordRowIdx] = useState<number | null>(null);

  // 轻提示 Toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // 持久化轻量视口状态至 VS Code
  useEffect(() => {
    if (!metadata) {
      return;
    }
    vscode.setState({
      selectedColumns,
      pinnedColumns,
      sidebarOpen,
      sidebarWidth,
      whereInput,
      appliedWhere,
      orderBy,
      headerMode,
      valueMode,
      activeTab,
      scrollTop,
    });
  }, [
    metadata,
    selectedColumns,
    pinnedColumns,
    sidebarOpen,
    sidebarWidth,
    whereInput,
    appliedWhere,
    orderBy,
    headerMode,
    valueMode,
    activeTab,
    scrollTop,
  ]);

  // 发起块分页请求
  const fetchBlock = useCallback(
    (
      blockIdx: number,
      cols: string[],
      whereExpr: string,
      sorts: SortSpec[],
      pSize: number,
      version: number
    ) => {
      if (pendingBlocksRef.current.has(blockIdx)) {
        return;
      }
      pendingBlocksRef.current.add(blockIdx);
      const reqId = `${version}:${blockIdx}`;
      vscode.postMessage({
        type: 'FETCH_ROWS',
        payload: {
          requestId: reqId,
          offset: blockIdx * pSize,
          limit: pSize,
          columns: cols,
          whereExpr,
          orderBy: sorts,
        },
      });
    },
    []
  );

  // 重置块缓存并拉取首块或当前视口块
  const reloadBlocks = useCallback(
    (cols: string[], whereExpr: string, sorts: SortSpec[], pSize: number, keepScroll = false) => {
      queryVersionRef.current += 1;
      const ver = queryVersionRef.current;
      pendingBlocksRef.current.clear();
      setBlocks({});
      setQueryError(null);
      if (!keepScroll && gridContainerRef.current) {
        gridContainerRef.current.scrollTop = 0;
        setScrollTop(0);
      }
      const targetBlock = keepScroll ? Math.floor(scrollTop / (ROW_HEIGHT * pSize)) : 0;
      fetchBlock(targetBlock, cols, whereExpr, sorts, pSize, ver);
    },
    [fetchBlock, scrollTop]
  );

  // 订阅来自 Extension Host 的消息
  const latestMessageHandler = useRef<(event: MessageEvent<ExtToWebviewMessage>) => void>();
  latestMessageHandler.current = (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'INIT_METADATA': {
          const { metadata: meta, config } = msg.payload;
          setMetadata(meta);
          setCanvasProbe(Boolean(config.canvasProbe));
          if (meta.browseOnly) {
            setAppliedWhere('');
            setWhereInput('');
            setOrderBy([]);
          }
          setPageSize(config.pageSize || 500);
          setTotalFilteredRows(meta.rowCount);

          const allNames = meta.variables.map((v) => v.name);
          const initSelected =
            saved.selectedColumns && saved.selectedColumns.some((c) => allNames.includes(c))
              ? saved.selectedColumns.filter((c) => allNames.includes(c))
              : allNames;
          setSelectedColumns(initSelected);

          const initPinned =
            saved.pinnedColumns !== undefined
              ? saved.pinnedColumns.filter((c) => allNames.includes(c))
              : config.autoPinKeyColumns.filter((k) =>
                  allNames.some((n) => n.toUpperCase() === k.toUpperCase())
                );
          setPinnedColumns(initPinned);

          if (saved.headerMode === undefined) {
            setHeaderMode(config.headerDisplayMode);
          }

          if (saved.sidebarOpen === undefined) {
            if (config.defaultColumnsSidebarMode === 'collapsed') {
              setSidebarOpen(false);
            } else if (config.defaultColumnsSidebarMode === 'expanded') {
              setSidebarOpen(true);
            } else {
              // 'auto': 左右分屏窄窗口自动收起变量栏，宽屏默认展开
              setSidebarOpen(window.innerWidth >= 900);
            }
          }

          // 初始化默认自适应列宽
          const widths: Record<string, number> = {};
          for (const v of meta.variables) {
            const nameLen = Math.max(v.name.length * 9 + 46, Math.min(v.label.length * 7 + 24, 180));
            widths[v.name] = Math.min(260, Math.max(96, nameLen));
          }
          setColWidths(widths);

          queryVersionRef.current += 1;
          pendingBlocksRef.current.clear();
          fetchBlock(
            0,
            initSelected,
            meta.browseOnly ? '' : saved.appliedWhere || '',
            meta.browseOnly ? [] : saved.orderBy || [],
            config.pageSize || 500,
            queryVersionRef.current
          );
          break;
        }

        case 'DATASET_RELOADED': {
          const newMeta = msg.payload.metadata;
          setMetadata(newMeta);
          const validCols = selectedColumns.filter((c) =>
            newMeta.variables.some((v) => v.name === c)
          );
          const nextCols = validCols.length > 0 ? validCols : newMeta.variables.map((v) => v.name);
          setSelectedColumns(nextCols);
          const nextSort = orderBy.filter((sort) => newMeta.variables.some((v) => v.name === sort.column));
          setOrderBy(nextSort);
          reloadBlocks(nextCols, appliedWhere, nextSort, pageSize);
          break;
        }

        case 'ROWS_RESULT': {
          const res = msg.payload;
          const [verStr, blockStr] = res.requestId.split(':');
          if (Number(verStr) !== queryVersionRef.current) {
            return; // 丢弃过期的查询响应
          }
          const bIdx = Number(blockStr);
          pendingBlocksRef.current.delete(bIdx);
          setTotalFilteredRows(res.totalFilteredRows);
          setLastExecMs(res.executionTimeMs);
          setQueryError(null);

          setBlocks((prev) => {
            const next = {
              ...prev,
              [bIdx]: {
                rows: res.rows,
                rawRows: res.rawRows,
                specialMissing: res.specialMissing,
              },
            };
            // LRU 控制：最多保留距离当前视口最近的 20 个块 (10,000 行)
            const keys = Object.keys(next).map(Number);
            if (keys.length > 20) {
              keys.sort((a, b) => Math.abs(a - bIdx) - Math.abs(b - bIdx));
              for (const k of keys.slice(20)) {
                delete next[k];
              }
            }
            return next;
          });
          break;
        }

        case 'QUERY_ERROR': {
          if (msg.payload.requestId &&
            Number(msg.payload.requestId.split(':')[0]) !== queryVersionRef.current) return;
          pendingBlocksRef.current.clear();
          setQueryError(
            msg.payload.transpiledSql
              ? `${msg.payload.message}  [转译 SQL: ${msg.payload.transpiledSql}]`
              : msg.payload.message
          );
          break;
        }

        case 'DISTINCT_RESULT':
          if (msg.requestId === distinctRequest.current) setDistinctData(msg.payload);
          break;

        case 'COLUMN_PROFILE_RESULT':
          if (msg.requestId === profileRequest.current) setColumnProfile(msg.payload);
          break;

        case 'CATALOG_ATTACHED':
          setMetadata((prev) =>
            prev
              ? {
                  ...prev,
                  detectedCatalogPath: msg.payload.catalogPath,
                  catalogFormats: msg.payload.catalogFormats,
                  catalogWarnings: msg.payload.catalogWarnings,
                }
              : prev
          );
          setValueMode('code-and-label');
          break;

        case 'STATUS_TOAST':
          showToast(msg.payload.message);
          break;
      }
  };
  useEffect(() => {
    const handleMessage = (event: MessageEvent<ExtToWebviewMessage>) => latestMessageHandler.current?.(event);
    window.addEventListener('message', handleMessage);
    vscode.postMessage({ type: 'READY' });
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  useEffect(() => {
    const grid = gridContainerRef.current;
    if (!grid) return;
    const observer = new ResizeObserver(() => {
      setViewportWidth(grid.clientWidth);
      setViewportHeight(grid.clientHeight);
    });
    observer.observe(grid);
    return () => observer.disconnect();
  }, [Boolean(metadata), activeTab]);

  // 监测表格容器高度与全局快捷键 (Alt+V 开关左侧变量清单, Alt+L 切换表头模式, Ctrl+C 复制选区 TSV)
  useEffect(() => {
    const updateSize = () => {
      if (gridContainerRef.current) {
        setViewportHeight(gridContainerRef.current.clientHeight);
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    const upHandler = () => {
      isDraggingSelRef.current = false;
    };
    window.addEventListener('mouseup', upHandler);
    const closeMenus = () => setContextMenu(null);
    window.addEventListener('click', closeMenus);

    return () => {
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('mouseup', upHandler);
      window.removeEventListener('click', closeMenus);
    };
  }, []);

  // 显示列排序：冻结列排在最前，其余按已勾选顺序排列
  const displayedVariables = useMemo(() => {
    if (!metadata) {
      return [];
    }
    const varMap = new Map(metadata.variables.map((v) => [v.name, v]));
    const pinnedSet = new Set(pinnedColumns);
    const orderedNames = [
      ...pinnedColumns.filter((c) => selectedColumns.includes(c)),
      ...selectedColumns.filter((c) => !pinnedSet.has(c)),
    ];
    return orderedNames.map((n) => varMap.get(n)!).filter(Boolean);
  }, [metadata, selectedColumns, pinnedColumns]);

  // 计算冻结列 Sticky Left 像素偏移
  const stickyOffsets = useMemo(() => {
    const map: Record<string, number> = {};
    let acc = ROWNUM_COL_WIDTH;
    for (const v of displayedVariables) {
      if (pinnedColumns.includes(v.name)) {
        map[v.name] = acc;
        acc += colWidths[v.name] || 130;
      }
    }
    return map;
  }, [displayedVariables, pinnedColumns, colWidths]);

  const pinnedCount = displayedVariables.filter((v) => pinnedColumns.includes(v.name)).length;
  const pinnedWidth = displayedVariables.slice(0, pinnedCount)
    .reduce((width, v) => width + (colWidths[v.name] ?? 130), ROWNUM_COL_WIDTH);
  const windowedColumns = columnWindow(
    displayedVariables.slice(pinnedCount).map((v) => colWidths[v.name] ?? 130),
    scrollLeft, Math.max(0, viewportWidth - pinnedWidth)
  );
  const renderedColumns = [
    ...displayedVariables.slice(0, pinnedCount).map((variable, index) => ({ variable, index, gap: 0 })),
    { variable: null, index: -1, gap: windowedColumns.before },
    ...displayedVariables.slice(pinnedCount + windowedColumns.first, pinnedCount + windowedColumns.end)
      .map((variable, index) => ({ variable, index: pinnedCount + windowedColumns.first + index, gap: 0 })),
    { variable: null, index: -2, gap: windowedColumns.after },
  ].filter((column) => column.variable || column.gap > 0);

  // 根据虚拟滚动偏移自动拉取可视窗口与预取下一块
  const overscan = 16;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endRow = Math.min(
    totalFilteredRows - 1,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + overscan
  );

  useEffect(() => {
    if (!metadata || displayedVariables.length === 0 || totalFilteredRows === 0 || queryError) {
      return;
    }
    const startBlock = Math.floor(startRow / pageSize);
    const endBlock = Math.floor(Math.max(0, endRow) / pageSize);
    const colsToFetch = selectedColumns;
    for (let b = startBlock; b <= endBlock; b++) {
      if (!blocks[b]) {
        fetchBlock(b, colsToFetch, appliedWhere, orderBy, pageSize, queryVersionRef.current);
      }
    }
  }, [
    metadata,
    startRow,
    endRow,
    pageSize,
    blocks,
    appliedWhere,
    orderBy,
    displayedVariables.length,
    totalFilteredRows,
    selectedColumns,
    queryError,
    fetchBlock,
  ]);

  const getRowData = useCallback(
    (globalRowIdx: number) => {
      const bIdx = Math.floor(globalRowIdx / pageSize);
      const inBlockIdx = globalRowIdx % pageSize;
      const blk = blocks[bIdx];
      if (!blk || !blk.rows[inBlockIdx]) {
        return null;
      }
      return {
        row: blk.rows[inBlockIdx],
        rawRow: blk.rawRows?.[inBlockIdx] || null,
        inBlockIdx,
        specialMissing: blk.specialMissing,
      };
    },
    [blocks, pageSize]
  );

  // 计算矩形框选区域与底部状态栏 Excel 风格实时汇总统计
  const normSel = useMemo(() => {
    if (!selStart || !selEnd) {
      return null;
    }
    return {
      r1: Math.min(selStart.rowIdx, selEnd.rowIdx),
      r2: Math.max(selStart.rowIdx, selEnd.rowIdx),
      c1: Math.min(selStart.colIdx, selEnd.colIdx),
      c2: Math.max(selStart.colIdx, selEnd.colIdx),
    };
  }, [selStart, selEnd]);

  const selectionAgg = useMemo(() => {
    if (!normSel || displayedVariables.length === 0) {
      return null;
    }
    const rowSpan = normSel.r2 - normSel.r1 + 1;
    const colSpan = normSel.c2 - normSel.c1 + 1;
    const totalCells = rowSpan * colSpan;
    if (totalCells <= 1 && rowSpan === 1 && colSpan === 1) {
      return null;
    }

    let loadedCount = 0;
    let missingCount = 0;
    let numCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;

    if (totalCells > 5000) return { totalCells, loadedCount: 0, missingCount: 0, numCount: 0, sum: null, mean: null, min: null, max: null };
    const maxScanRows = normSel.r2;
    for (let r = normSel.r1; r <= maxScanRows; r++) {
      const data = getRowData(r);
      if (!data) {
        continue;
      }
      for (let c = normSel.c1; c <= normSel.c2; c++) {
        const colMeta = displayedVariables[c];
        if (!colMeta) {
          continue;
        }
        if (!Object.hasOwn(data.row, colMeta.name)) continue;
        loadedCount++;
        const v = data.row[colMeta.name];
        if (v === null || v === undefined || v === '') {
          missingCount++;
        } else if (typeof v === 'number' && !Number.isNaN(v)) {
          numCount++;
          sum += v;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }

    return {
      totalCells,
      loadedCount,
      missingCount,
      numCount,
      sum: numCount > 0 ? Number(sum.toFixed(4)) : null,
      mean: numCount > 0 ? Number((sum / numCount).toFixed(4)) : null,
      min: numCount > 0 ? min : null,
      max: numCount > 0 ? max : null,
    };
  }, [normSel, displayedVariables, getRowData]);

  // 全局快捷键监听 (Alt+V 开关左侧变量清单 / Alt+L 切换临床表头 / Ctrl+C 复制 TSV)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        setSidebarOpen((prev) => !prev);
        return;
      }
      if (e.altKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        const modes: HeaderDisplayMode[] = [
          'name-label-format',
          'name-label',
          'name-only',
          'label-only',
        ];
        setHeaderMode((prev) => modes[(modes.indexOf(prev) + 1) % modes.length]);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C') && normSel) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
          return;
        }
        e.preventDefault();
        if (selectionAgg && selectionAgg.loadedCount !== selectionAgg.totalCells) {
          showToast('选区尚未全部加载，或超过 5,000 格；请缩小选区后复制。');
          return;
        }
        const cols = displayedVariables.slice(normSel.c1, normSel.c2 + 1);
        const lines: string[] = [cols.map((c) => c.name).join('\t')];
        for (let r = normSel.r1; r <= Math.min(normSel.r2, normSel.r1 + 5000); r++) {
          const d = getRowData(r);
          if (!d) continue;
          lines.push(
            cols
              .map((c) => {
                const val = d.row[c.name] ?? (c.rawType === 'numeric' ? d.rawRow?.[c.name] ?? '.' : '');
                return val === null || val === undefined ? '' : String(val).replace(/\t|\r?\n/g, ' ');
              })
              .join('\t')
          );
        }
        vscode.postMessage({
          type: 'COPY_TEXT',
          payload: {
            text: lines.join('\n'),
            label: `${lines.length - 1} 行 × ${cols.length} 列 (TSV)`,
          },
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [normSel, displayedVariables, getRowData, selectionAgg, showToast]);

  // 应用筛选或排序变更
  const applyWhereAndSort = (nextWhere: string, nextOrder: SortSpec[]) => {
    setAppliedWhere(nextWhere);
    setOrderBy(nextOrder);
    if (metadata) {
      reloadBlocks(
        selectedColumns,
        nextWhere,
        nextOrder,
        pageSize,
        false
      );
    }
  };

  const changeSelectedColumns = (columns: string[]) => {
    if (columns.join('\0') === selectedColumns.join('\0')) return;
    setSelectedColumns(columns);
    reloadBlocks(columns, appliedWhere, orderBy, pageSize, true);
  };

  useEffect(() => {
    setSelStart(null);
    setSelEnd(null);
    setActiveRecordRowIdx(null);
  }, [metadata, selectedColumns, pinnedColumns, appliedWhere, orderBy]);

  const handleSortClick = (colName: string, shiftKey: boolean) => {
    if (metadata?.browseOnly) return;
    const existingIdx = orderBy.findIndex((o) => o.column === colName);
    let nextOrder: SortSpec[];

    if (!shiftKey) {
      if (existingIdx === -1) {
        nextOrder = [{ column: colName, direction: 'ASC' }];
      } else if (orderBy[existingIdx].direction === 'ASC') {
        nextOrder = [{ column: colName, direction: 'DESC' }];
      } else {
        nextOrder = [];
      }
    } else {
      nextOrder = [...orderBy];
      if (existingIdx === -1) {
        nextOrder.push({ column: colName, direction: 'ASC' });
      } else if (nextOrder[existingIdx].direction === 'ASC') {
        nextOrder[existingIdx] = { column: colName, direction: 'DESC' };
      } else {
        nextOrder.splice(existingIdx, 1);
      }
    }
    applyWhereAndSort(appliedWhere, nextOrder);
  };

  const appendFilterClause = (clause: string) => {
    const next = appliedWhere.trim() ? `(${appliedWhere}) and (${clause})` : clause;
    setWhereInput(next);
    applyWhereAndSort(next, orderBy);
  };

  const requestDistinctValues = useCallback((columnName: string, search?: string) => {
    if (metadata?.browseOnly) return;
    vscode.postMessage({
      type: 'FETCH_DISTINCT',
      payload: {
        requestId: ++distinctRequest.current,
        columnName,
        search,
        whereExpr: appliedWhere,
      },
    });
  }, [appliedWhere, metadata?.browseOnly]);

  const openColumnInspector = (colName: string) => {
    if (metadata?.browseOnly) return;
    setActiveColumnName(colName);
    setRightDrawerMode('column');
    setRightDrawerOpen(true);
  };

  useEffect(() => {
    const requestId = ++profileRequest.current;
    setColumnProfile(null);
    if (rightDrawerOpen && rightDrawerMode === 'column' && metadata?.variables.some(v => v.name === activeColumnName) && activeColumnName) {
      vscode.postMessage({ type: 'PROFILE_COLUMN', payload: { requestId, columnName: activeColumnName, whereExpr: appliedWhere } });
    }
  }, [rightDrawerOpen, rightDrawerMode, metadata, activeColumnName, appliedWhere]);

  const jumpToColumn = (colName: string) => {
    setActiveTab('table');
    if (!selectedColumns.includes(colName) && metadata) {
      const nextSet = new Set([...selectedColumns, colName]);
      changeSelectedColumns(metadata.variables.map((v) => v.name).filter((n) => nextSet.has(n)));
    }
    window.setTimeout(() => {
      const grid = gridContainerRef.current;
      if (grid && metadata && !pinnedColumns.includes(colName)) {
        const cols = metadata.variables.filter((v) => v.name === colName || selectedColumns.includes(v.name));
        let left = 0;
        for (const v of cols) {
          if (v.name === colName) break;
          if (!pinnedColumns.includes(v.name)) left += colWidths[v.name] ?? 130;
        }
        grid.scrollLeft = left;
      }
      openColumnInspector(colName);
    }, 50);
  };

  const startResizeCol = (e: React.MouseEvent, colName: string) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[colName] || 130;
    const onMove = (ev: MouseEvent) => {
      setColWidths((prev) => ({
        ...prev,
        [colName]: Math.max(64, Math.min(640, startW + (ev.clientX - startX))),
      }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const formatCellDisplay = (
    v: SasVariableMetadata,
    val: unknown,
    rawVal: unknown,
    specialTag?: string
  ): string => {
    if (valueMode !== 'raw') {
      const mapped = catalogLabel(metadata?.catalogFormats, v, specialTag ? `.${specialTag}` : rawVal ?? val);
      if (mapped !== undefined) return valueMode === 'code-and-label' ? `${specialTag ? `.${specialTag}` : String(rawVal ?? val ?? (v.rawType === 'numeric' ? '.' : ''))} | ${mapped}` : mapped;
    }
    if (specialTag) {
      return `.${specialTag}`;
    }
    if (val === null || val === undefined || (v.rawType === 'numeric' && val === '')) {
      return metadata?.missingValueDisplay ?? '.';
    }
    if (valueMode === 'raw' && rawVal !== undefined && rawVal !== null) {
      return String(rawVal);
    }

    if (typeof val === 'number') {
      // 解析如 8.2 格式的小数位数
      const decMatch = /\.(\d+)$/.exec(v.sasFormat);
      if (decMatch && valueMode === 'formatted') {
        const digits = Math.min(8, parseInt(decMatch[1], 10));
        return val.toFixed(digits);
      }
    }
    return String(val);
  };

  if (!metadata) {
    return (
      <div
        style={{
          display: 'flex',
          height: '100%',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600 }}>
          正在加载数据集...
        </div>
        {toast && <div style={{ color: '#f87171', maxWidth: 520, textAlign: 'center' }}>{toast}</div>}
      </div>
    );
  }

  const catalogWarnings = metadata.catalogWarnings ?? [];
  const catalogTitle = metadata.detectedCatalogPath
    ? [
        `已挂载: ${metadata.detectedCatalogPath}`,
        ...catalogWarnings.slice(0, 8),
        ...(catalogWarnings.length > 8 ? [`另有 ${catalogWarnings.length - 8} 项`] : []),
        ...(catalogWarnings.length ? ['复杂显示值请在 SAS 中生成。'] : []),
      ].join('\n')
    : '挂载外部 SAS 格式目录或 CNTLOUT CSV';

  const activeVarMeta =
    metadata.variables.find((v) => v.name === activeColumnName) || null;
  const activeRecordEntry =
    activeRecordRowIdx !== null ? getRowData(activeRecordRowIdx) : null;

  const canvasFirst = Math.floor(scrollTop / ROW_HEIGHT);
  const canvasCount = Math.max(0, Math.min(totalFilteredRows - canvasFirst, Math.ceil(viewportHeight / ROW_HEIGHT) + 1));
  const canvas = totalFilteredRows > 0 && <CanvasBody
    columns={[{ index: -3, width: ROWNUM_COL_WIDTH, pinned: true }, ...renderedColumns.map(({ variable, index, gap }) => ({
      index, width: variable ? colWidths[variable.name] ?? 130 : gap,
      pinned: Boolean(variable && pinnedColumns.includes(variable.name)), gap: !variable,
    }))]}
    width={viewportWidth} height={viewportHeight + ROW_HEIGHT} scrollLeft={scrollLeft}
    first={canvasFirst} count={canvasCount} rowHeight={ROW_HEIGHT}
    cell={(row, col) => {
      const entry = getRowData(row);
      if (col === -3) return { text: entry ? String(entry.row.__rowNum__ ?? row + 1) : '···', right: true };
      const v = displayedVariables[col];
      const tag = entry?.specialMissing?.[`${entry.inBlockIdx}:${v.name}`];
      return {
        text: entry ? formatCellDisplay(v, entry.row[v.name], entry.rawRow?.[v.name], tag) : '···',
        missing: Boolean(tag), right: v.type === 'number',
        selected: Boolean(normSel && row >= normSel.r1 && row <= normSel.r2 && col >= normSel.c1 && col <= normSel.c2),
      };
    }}
    navigate={(row, col, action, event) => {
      if (action === 'double' && col === -3) {
        setActiveRecordRowIdx(row); setRightDrawerMode('record'); setRightDrawerOpen(true);
      } else if (col >= 0 && action === 'down' && event.button === 0) {
        const next = { rowIdx: row, colIdx: col };
        if (!event.shiftKey || !selStart) setSelStart(next);
        setSelEnd(next); setActiveRecordRowIdx(row); isDraggingSelRef.current = true;
      } else if (col >= 0 && action === 'move' && isDraggingSelRef.current) {
        if (selEnd?.rowIdx !== row || selEnd.colIdx !== col) setSelEnd({ rowIdx: row, colIdx: col });
      } else if (col >= 0 && action === 'menu' && !metadata.browseOnly) {
        const entry = getRowData(row);
        if (!entry) return;
        event.preventDefault();
        const v = displayedVariables[col];
        const value = entry.row[v.name];
        const tag = entry.specialMissing?.[`${entry.inBlockIdx}:${v.name}`];
        setContextMenu({ x: event.clientX, y: event.clientY, colName: v.name,
          value, isNumeric: v.type === 'number',
          missingCode: value === null && v.rawType === 'numeric' ? `.${tag ?? ''}` : undefined });
      }
    }} />;

  return (
    <div className="sas-workbench">
      {/* 顶部双行 SAS Viya 风格临床工具栏 */}
      <header className="sas-toolbar">
        <div className="sas-toolbar-row">
          {/* 左侧变量清单侧边栏开关胶囊（关闭后依然清晰展示当前勾选比例） */}
          <button
            className={`sas-btn ${sidebarOpen ? 'active' : ''}`}
            onClick={() => setSidebarOpen((o) => !o)}
            title="展开/关闭左侧变量勾选清单侧边栏 (快捷键 Alt+V)"
          >
            ☷ 变量栏
            <span className="sas-btn-badge">
              {selectedColumns.length}/{metadata.columnCount}
            </span>
          </button>

          <button
            className={`sas-btn ${activeTab === 'table' ? 'active' : ''}`}
            onClick={() => setActiveTab('table')}
          >
            田 数据表格
          </button>
          <button
            className={`sas-btn ${activeTab === 'variables' ? 'active' : ''}`}
            onClick={() => setActiveTab('variables')}
          >
            📋 变量字典 ({metadata.columnCount})
          </button>
          {!metadata.browseOnly && activeTab === 'table' && (
            <button
              className={`sas-btn ${showQuickFilter ? 'active' : ''}`}
              onClick={() => setShowQuickFilter((visible) => !visible)}
              aria-expanded={showQuickFilter}
              title={showQuickFilter ? '收起快速筛选栏' : '展开快速筛选栏'}
            >
              ⚲ 快速筛选
            </button>
          )}

          {/* SAS Viya 双模智能 WHERE 筛选框 */}
          {metadata.browseOnly ? <span>{metadata.fileType === 'rds'
            ? 'RDS · R 完整恢复对象后另存入内存查询表；当前仅支持只读分页浏览'
            : metadata.fileType.startsWith('dataset-')
              ? 'CDISC Dataset-JSON v1.1 · 只读分页浏览（当前不支持筛选、排序、列统计、Catalog 和导出）'
              : 'ReadStat WASM · 原序浏览（筛选、排序、列统计、Catalog 和导出需使用 Python 引擎）'}</span> : <>
          <div className="sas-filter-bar">
            <span className="sas-filter-prefix">WHERE</span>
            <input
              className="sas-filter-input"
              placeholder='常用 SAS 语法: PARAMCD in ("ALT" "AST") and AVAL > 40 and ^missing(USUBJID)'
              value={whereInput}
              onChange={(e) => setWhereInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  applyWhereAndSort(whereInput, orderBy);
                }
              }}
            />
            {whereInput && (
              <button
                className="sas-icon-close"
                title="清除筛选表达式"
                onClick={() => {
                  setWhereInput('');
                  applyWhereAndSort('', orderBy);
                }}
              >
                ×
              </button>
            )}
          </div>

          <button
            className="sas-btn sas-btn-primary"
            onClick={() => applyWhereAndSort(whereInput, orderBy)}
          >
            筛选
          </button>
          <button
            className="sas-btn"
            onClick={() => setShowBuilderModal(true)}
            title="打开 SAS Viya 可视化条件树构建器"
          >
            🪄 条件构建器
          </button>

          {(appliedWhere || orderBy.length > 0) && (
            <button
              className="sas-btn"
              onClick={() => {
                setWhereInput('');
                applyWhereAndSort('', []);
              }}
              title="一键清除全部筛选与排序"
            >
              🧹 重置筛选/排序
            </button>
          )}
          </>}
        </div>

        {!metadata.browseOnly && activeTab === 'table' && showQuickFilter && (
          <QuickFilterBar
            variables={metadata.variables}
            distinctData={distinctData}
            onRequestDistinct={requestDistinctValues}
            onApply={appendFilterClause}
          />
        )}

        {/* 工具栏第二行：表头样式、值显示模式、Catalog、编码热切换、导出与代码生成 */}
        <div className="sas-toolbar-row" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <select
              className="sas-select"
              value={headerMode}
              onChange={(e) => setHeaderMode(e.target.value as HeaderDisplayMode)}
              title="切换表头变量名/Label/Format显示模式 (Alt+L)"
            >
              <option value="name-label-format">表头: Name + Label + Format</option>
              <option value="name-label">表头: Name + Label</option>
              <option value="name-only">表头: 仅变量名 (紧凑)</option>
              <option value="label-only">表头: 仅业务 Label</option>
            </select>

            <select
              className="sas-select"
              value={valueMode}
              onChange={(e) => setValueMode(e.target.value as ValueDisplayMode)}
              title="切换格式化日期/标签与 SAS 底层原始数值"
            >
              <option value="formatted">值显示: 格式化值 (Formatted)</option>
              <option value="raw">值显示: 原始底层值 (Raw Numeric)</option>
              <option value="code-and-label">值显示: 编码 | Catalog标签</option>
            </select>

            <button
              className={`sas-btn ${metadata.detectedCatalogPath ? 'active' : ''}`}
              disabled={metadata.browseOnly}
              onClick={() => vscode.postMessage({ type: 'ATTACH_CATALOG', payload: {} })}
              title={catalogTitle}
            >
              📑 {metadata.detectedCatalogPath
                ? (catalogWarnings.length ? 'Catalog 支持有限' : 'Catalog 已挂载 ✓')
                : '挂载 Catalog'}
            </button>

            <select
              className="sas-select"
              defaultValue="auto"
              disabled={metadata.browseOnly}
              onChange={(e) =>
                vscode.postMessage({
                  type: 'CHANGE_ENCODING',
                  payload: { encoding: e.target.value },
                })
              }
              title={`文件标记编码: ${metadata.encoding} — 若中文乱码可在此热切换`}
            >
              <option value="auto">🌐 编码: 自动 ({metadata.encoding})</option>
              <option value="UTF-8">UTF-8</option>
              <option value="GB18030">GB18030 / GBK (简体中文)</option>
              <option value="BIG5">Big5 (繁体中文)</option>
              <option value="SHIFT_JIS">Shift-JIS (日文)</option>
              <option value="WINDOWS-1252">Windows-1252 / Latin1</option>
            </select>

            <button
              className={`sas-btn ${rightDrawerOpen ? 'active' : ''}`}
              disabled={metadata.browseOnly}
              onClick={() => setRightDrawerOpen((o) => !o)}
            >
              📊 右侧检视栏
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {!metadata.fileType.startsWith('dataset-') && <button
              className="sas-btn"
              onClick={() => vscode.postMessage({ type: 'COPY_SNIPPET', payload: { lang: 'r' } })}
              title="复制 R haven 读取代码"
            >
              复制 R 代码
            </button>}
            {metadata.fileType !== 'rds' && <button
              className="sas-btn"
              onClick={() =>
                vscode.postMessage({ type: 'COPY_SNIPPET', payload: { lang: 'python' } })
              }
              title="复制 Python pyreadstat 读取代码"
            >
              复制 Py 代码
            </button>}
            <button
              className="sas-btn"
              disabled={metadata.browseOnly}
              onClick={() =>
                vscode.postMessage({
                  type: 'EXPORT_DATA',
                  payload: {
                    format: 'csv',
                    columns: selectedColumns,
                    whereExpr: appliedWhere,
                    orderBy,
                  },
                })
              }
            >
              ⬇ CSV
            </button>
            <button
              className="sas-btn"
              disabled={metadata.browseOnly}
              onClick={() =>
                vscode.postMessage({
                  type: 'EXPORT_DATA',
                  payload: {
                    format: 'parquet',
                    columns: selectedColumns,
                    whereExpr: appliedWhere,
                    orderBy,
                  },
                })
              }
            >
              ⬇ Parquet
            </button>
          </div>
        </div>
      </header>

      {queryError && (
        <div className="sas-error-banner">
          <span>⚠️ 筛选语法错误: {queryError}</span>
          <button className="sas-icon-close" onClick={() => setQueryError(null)}>
            ×
          </button>
        </div>
      )}

      {/* 中央主体：可关闭左侧变量勾选栏 + 数据网格/变量字典 + 可关闭右侧统计/单行转置抽屉 */}
      <div className="sas-body">
        {sidebarOpen && (
          <ColumnsSidebar
            variables={metadata.variables}
            selectedColumns={selectedColumns}
            pinnedColumns={pinnedColumns}
            width={sidebarWidth}
            onResize={setSidebarWidth}
            onClose={() => setSidebarOpen(false)}
            onChangeSelected={changeSelectedColumns}
            onTogglePin={(col) =>
              setPinnedColumns((prev) =>
                prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
              )
            }
            onJumpToColumn={jumpToColumn}
          />
        )}

        {activeTab === 'variables' ? (
          <VariablesTabView
            variables={metadata.variables}
            selectedColumns={selectedColumns}
            pinnedColumns={pinnedColumns}
            onToggleColumn={(col) => {
              if (selectedColumns.includes(col)) {
                if (selectedColumns.length > 1) {
                  changeSelectedColumns(selectedColumns.filter((c) => c !== col));
                }
              } else {
                const nextSet = new Set([...selectedColumns, col]);
                changeSelectedColumns(
                  metadata.variables.map((v) => v.name).filter((n) => nextSet.has(n))
                );
              }
            }}
            onTogglePin={(col) =>
              setPinnedColumns((prev) =>
                prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
              )
            }
            onJumpToGridColumn={jumpToColumn}
          />
        ) : (
          <div
            ref={gridContainerRef}
            className="sas-grid-container"
            onScroll={(e) => {
              setScrollTop(e.currentTarget.scrollTop);
              setScrollLeft(e.currentTarget.scrollLeft);
            }}
          >
            <table className="sas-grid-table" style={{ width: pinnedWidth + windowedColumns.total }}>
              <colgroup>
                <col style={{ width: ROWNUM_COL_WIDTH }} />
                {renderedColumns.map(({ variable, index, gap }) => (
                  <col key={index} style={{ width: variable ? colWidths[variable.name] ?? 130 : gap }} />
                ))}
              </colgroup>
              <thead className="sas-grid-thead">
                <tr>
                  <th
                    className="sas-th sticky-left"
                    style={{ width: ROWNUM_COL_WIDTH, left: 0, textAlign: 'right' }}
                    title="原始观测行号（双击任意行号可展开单行纵向转置视图）"
                  >
                    #Obs
                  </th>
                  {renderedColumns.map(({ variable: v, index }) => {
                    if (!v) return <th key={index} className="sas-grid-gap" aria-hidden="true" />;
                    const isPinned = pinnedColumns.includes(v.name);
                    const isLastPinned =
                      isPinned && pinnedColumns[pinnedColumns.length - 1] === v.name;
                    const sortIdx = orderBy.findIndex((o) => o.column === v.name);
                    const sortInfo = sortIdx >= 0 ? orderBy[sortIdx] : null;
                    const typeSym = v.type === 'string' ? 'A' : v.type === 'number' ? '#' : 'D';

                    return (
                      <th
                        id={`sas-th-${v.name}`}
                        key={v.name}
                        className={`sas-th ${isPinned ? 'sticky-left' : ''} ${
                          isLastPinned ? 'sas-sticky-shadow' : ''
                        } ${activeColumnName === v.name ? 'selected-col' : ''}`}
                        style={{
                          width: colWidths[v.name] || 130,
                          left: isPinned ? stickyOffsets[v.name] : undefined,
                        }}
                        onClick={() => openColumnInspector(v.name)}
                      >
                        <div className="sas-th-top">
                          <span
                            className="sas-th-title"
                            title={`${v.name}${v.label ? ' — ' + v.label : ''} (点击排序，按住 Shift 多列组合排序)`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSortClick(v.name, e.shiftKey);
                            }}
                          >
                            <span className={`sas-type-pill ${v.type}`} style={{ marginRight: 4 }}>
                              {typeSym}
                            </span>
                            {headerMode === 'label-only' ? v.label || v.name : v.name}
                          </span>

                          <span className="sas-th-icons">
                            {sortInfo && (
                              <span className="sas-sort-badge">
                                {sortInfo.direction === 'ASC' ? '▲' : '▼'}
                                {orderBy.length > 1 ? sortIdx + 1 : ''}
                              </span>
                            )}
                            <button
                              className="sas-funnel-btn"
                              disabled={metadata.browseOnly}
                              title="列头漏斗快速筛选"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setFunnelTarget({
                                  variable: v,
                                  rect: { left: rect.left, bottom: rect.bottom },
                                });
                              }}
                            >
                              ⧩
                            </button>
                          </span>
                        </div>

                        {(headerMode === 'name-label-format' || headerMode === 'name-label') && (
                          <div className="sas-th-label" title={v.label}>
                            {v.label || '\u00A0'}
                          </div>
                        )}

                        {headerMode === 'name-label-format' && (
                          <div className="sas-th-fmt">
                            {v.sasFormat || `${v.rawType === 'character' ? '$' : ''}${v.storageWidth}.`}
                          </div>
                        )}

                        <div
                          className="sas-col-resizer"
                          onMouseDown={(e) => startResizeCol(e, v.name)}
                        />
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody><tr><td className="sas-canvas-space" colSpan={renderedColumns.length + 1} style={{ height: totalFilteredRows * ROW_HEIGHT }}>{canvas}</td></tr></tbody>
            </table>
          </div>
        )}

        {rightDrawerOpen && (
          <SideInspectorDrawer
            mode={rightDrawerMode}
            onSwitchMode={setRightDrawerMode}
            onClose={() => setRightDrawerOpen(false)}
            activeVariable={activeVarMeta}
            columnProfile={columnProfile}
            onQuickFilterByValue={(colName, val, tag) => {
              appendFilterClause(cellFilter(colName, val, tag && (tag === '.' ? '.' : `.${tag}`)));
            }}
            variables={displayedVariables}
            activeRow={activeRecordEntry?.row || null}
            activeRawRow={activeRecordEntry?.rawRow || null}
            catalogFormats={metadata.catalogFormats}
            onNavigateRow={(delta) => {
              setActiveRecordRowIdx((prev) => {
                const base = prev ?? 0;
                return Math.min(totalFilteredRows - 1, Math.max(0, base + delta));
              });
            }}
          />
        )}
      </div>

      {/* 底部状态栏：左侧数据集无锁状态与行列计数 + 右侧 Excel 风格框选区域即时汇总 */}
      <footer className="sas-statusbar">
        <div className="sas-status-left">
          <span title="文件句柄已立即释放，外部 SAS / R 可随时重跑覆盖">🟢 无锁就绪</span>
          <span>
            📁 <strong>{metadata.datasetName}</strong>
            {metadata.datasetLabel ? ` (${metadata.datasetLabel})` : ''}
          </span>
          <span>
            观测:{' '}
            <strong>
              {totalFilteredRows.toLocaleString()}
              {totalFilteredRows !== metadata.rowCount
                ? ` / ${metadata.rowCount.toLocaleString()} (已筛选)`
                : ''}
            </strong>
          </span>
          <span>
            列: <strong>{selectedColumns.length}/{metadata.columnCount}</strong>
          </span>
          <span style={{ opacity: 0.75 }}>{metadata.engineName}</span>
          {metadata.datasetJsonMetadata && (
            <span title={JSON.stringify(metadata.datasetJsonMetadata, null, 2)}>Dataset-JSON metadata ⓘ</span>
          )}
          <span style={{ opacity: 0.75 }}>{lastExecMs} ms</span>
        </div>

        {selectionAgg && (
          <div className="sas-status-right" title="单击任意统计指标即可复制数值；按 Ctrl+C 可复制框选区域为 Excel TSV">
            <span>框选: {selectionAgg.totalCells} 格</span>
            {selectionAgg.loadedCount === selectionAgg.totalCells
              ? <span>缺失: {selectionAgg.missingCount}</span>
              : <span>{selectionAgg.totalCells > 5000 ? '超过 5,000 格，未汇总' : '选区尚未全部加载，未汇总'}</span>}
            {selectionAgg.loadedCount === selectionAgg.totalCells && selectionAgg.numCount > 0 && (
              <>
                <span
                  className="sas-agg-chip"
                  onClick={() =>
                    vscode.postMessage({
                      type: 'COPY_TEXT',
                      payload: { text: String(selectionAgg.numCount), label: `N = ${selectionAgg.numCount}` },
                    })
                  }
                >
                  N: {selectionAgg.numCount}
                </span>
                <span
                  className="sas-agg-chip"
                  onClick={() =>
                    vscode.postMessage({
                      type: 'COPY_TEXT',
                      payload: { text: String(selectionAgg.sum), label: `Sum = ${selectionAgg.sum}` },
                    })
                  }
                >
                  求和: {selectionAgg.sum}
                </span>
                <span
                  className="sas-agg-chip"
                  onClick={() =>
                    vscode.postMessage({
                      type: 'COPY_TEXT',
                      payload: { text: String(selectionAgg.mean), label: `Mean = ${selectionAgg.mean}` },
                    })
                  }
                >
                  均值: {selectionAgg.mean}
                </span>
                <span
                  className="sas-agg-chip"
                  onClick={() =>
                    vscode.postMessage({
                      type: 'COPY_TEXT',
                      payload: {
                        text: `${selectionAgg.min}, ${selectionAgg.max}`,
                        label: `Min/Max = ${selectionAgg.min} ~ ${selectionAgg.max}`,
                      },
                    })
                  }
                >
                  范围: [{selectionAgg.min}, {selectionAgg.max}]
                </span>
              </>
            )}
          </div>
        )}
      </footer>

      {/* 列头漏斗快速筛选浮层 */}
      {funnelTarget && (
        <ColumnFilterPopover
          key={funnelTarget.variable.name}
          variable={funnelTarget.variable}
          anchorRect={funnelTarget.rect}
          distinctData={distinctData}
          onRequestDistinct={requestDistinctValues}
          onApplyColumnExpr={appendFilterClause}
          onClose={() => { ++distinctRequest.current; setDistinctData(null); setFunnelTarget(null); }}
        />
      )}

      {/* 单元格右键极速筛选菜单 */}
      {contextMenu && (
        <div
          className="sas-popover"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 220),
            top: Math.min(contextMenu.y, window.innerHeight - 170),
            width: 215,
            padding: 4,
            gap: 2,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="sas-btn"
            style={{ justifyContent: 'flex-start', border: 'none' }}
            onClick={() => {
              const { colName, value, missingCode } = contextMenu;
              appendFilterClause(cellFilter(colName, value, missingCode));
              setContextMenu(null);
            }}
          >
            🔍 以此单元格值筛选 (=)
          </button>
          <button
            className="sas-btn"
            style={{ justifyContent: 'flex-start', border: 'none' }}
            onClick={() => {
              const { colName, value, missingCode } = contextMenu;
              appendFilterClause(cellFilter(colName, value, missingCode, true));
              setContextMenu(null);
            }}
          >
            🚫 排除此单元格值 (^=)
          </button>
          {contextMenu.isNumeric && typeof contextMenu.value === 'number' && (
            <>
              <button
                className="sas-btn"
                style={{ justifyContent: 'flex-start', border: 'none' }}
                onClick={() => {
                  appendFilterClause(`${contextMenu.colName} >= ${contextMenu.value}`);
                  setContextMenu(null);
                }}
              >
                📈 筛选大于等于 ({'>='} {contextMenu.value})
              </button>
              <button
                className="sas-btn"
                style={{ justifyContent: 'flex-start', border: 'none' }}
                onClick={() => {
                  appendFilterClause(`${contextMenu.colName} <= ${contextMenu.value}`);
                  setContextMenu(null);
                }}
              >
                📉 筛选小于等于 ({'<='} {contextMenu.value})
              </button>
            </>
          )}
          <button
            className="sas-btn"
            style={{ justifyContent: 'flex-start', border: 'none' }}
            onClick={() => {
              vscode.postMessage({
                type: 'COPY_TEXT',
                payload: {
                  text: contextMenu.missingCode ?? String(contextMenu.value ?? ''),
                  label: '单元格值',
                },
              });
              setContextMenu(null);
            }}
          >
            📋 复制此单元格内容
          </button>
        </div>
      )}

      {/* SAS Viya 可视化条件树构建器弹窗 */}
      {showBuilderModal && (
        <ViyaFilterBuilderModal
          variables={metadata.variables}
          initialGroup={filterTree}
          onApply={(expr, tree) => {
            setFilterTree(tree);
            setWhereInput(expr);
            applyWhereAndSort(expr, orderBy);
            setShowBuilderModal(false);
          }}
          onClose={() => setShowBuilderModal(false)}
        />
      )}

      {toast && <div className="sas-toast">{toast}</div>}
    </div>
  );
};
