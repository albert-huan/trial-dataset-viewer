import { useVirtualBlocks } from './useVirtualBlocks';
import { useCellSelection, type CellCoords } from './useCellSelection';
import { StatusBar } from './components/StatusBar';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  ViewerTheme,
  isViewerTheme,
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
import { cellFilter, sasColumnName } from './cellFilter';
import { numericCellValue } from './numericCell';
import { runCanvasProbe } from './canvasProbe';

const ROW_HEIGHT = 26;
const ROWNUM_COL_WIDTH = 62;

export const App: React.FC = () => {
  const saved = useMemo(() => vscode.getState() || {}, []);
  const [theme, setTheme] = useState<ViewerTheme>(() => {
    const initial = document.body.dataset.viewerTheme;
    return isViewerTheme(initial) ? initial : 'auto';
  });
  useLayoutEffect(() => {
    document.body.dataset.viewerTheme = theme;
  }, [theme]);

  const [metadata, setMetadata] = useState<SasDatasetMetadata | null>(null);
  const [initError, setInitError] = useState<{ message: string; cancelled?: boolean } | null>(null);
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
  const [selectedEncoding, setSelectedEncoding] = useState<string>(saved.selectedEncoding || 'auto');
  const pendingEncodingRef = useRef<string | null>(null);

  // 筛选与排序状态
  const [whereInput, setWhereInput] = useState<string>(saved.whereInput || '');
  const [appliedWhere, setAppliedWhere] = useState<string>(saved.appliedWhere || '');
  const [filterTree, setFilterTree] = useState<FilterRuleGroup | undefined>(undefined);
  const [showBuilderModal, setShowBuilderModal] = useState(false);
  const [showQuickFilter, setShowQuickFilter] = useState(false);
  const [orderBy, setOrderBy] = useState<SortSpec[]>(saved.orderBy || []);
  const { blocks, queryError, setQueryError, totalFilteredRows, setTotalFilteredRows, fetchBlock, resetBlocks, acceptRows, acceptQueryError } = useVirtualBlocks();
  const firstBlockReady = Boolean(blocks[0]?.rows.length);
  useEffect(() => {
    const grid = gridContainerRef.current;
    const canvas = grid?.querySelector('canvas');
    if (!canvasProbe || !firstBlockReady || !grid || !canvas) return;
    return runCanvasProbe(grid, canvas, result => vscode.postMessage({ type: 'CANVAS_PROBE',
      payload: { ...result, engine: metadata?.engineName ?? '', rows: metadata?.rowCount ?? 0 } }));
  }, [canvasProbe, firstBlockReady, metadata]);

  // 虚拟滚动视口状态
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollFrame = useRef<number | null>(null);
  useEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
  }, []);
  const [scrollTop, setScrollTop] = useState<number>(saved.scrollTop || 0);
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
      selectedEncoding,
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
    selectedEncoding,
    activeTab,
    scrollTop,
  ]);

  // 发起块分页请求
  const reloadBlocks = useCallback(
    (cols: string[], whereExpr: string, sorts: SortSpec[], pSize: number, keepScroll = false) => {
      resetBlocks();
      if (!keepScroll) {
        if (gridContainerRef.current) gridContainerRef.current.scrollTop = 0;
        setScrollTop(0);
      }
      const targetBlock = keepScroll ? Math.floor(scrollTop / (ROW_HEIGHT * pSize)) : 0;
      fetchBlock(targetBlock, cols, whereExpr, sorts, pSize);
    },
    [fetchBlock, scrollTop, resetBlocks]
  );

  // 订阅来自 Extension Host 的消息
  const latestMessageHandler = useRef<(event: MessageEvent<ExtToWebviewMessage>) => void>();
  latestMessageHandler.current = (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'THEME_CHANGED':
          setTheme(msg.payload.theme);
          break;
        case 'INIT_METADATA': {
          const { metadata: meta, config } = msg.payload;
          setInitError(null);
          setMetadata(meta);
          setCanvasProbe(Boolean(config.canvasProbe));
          const configuredPageSize = Number.isFinite(config.pageSize) ? Math.trunc(config.pageSize) : 500;
          const initialPageSize = Math.max(1, Math.min(1000, configuredPageSize || 500));
          if (meta.browseOnly) {
            setAppliedWhere('');
            setWhereInput('');
            setOrderBy([]);
          }
          setPageSize(initialPageSize);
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

          resetBlocks();
          const restoredTop = Math.min(Math.max(0, saved.scrollTop || 0), Math.max(0, meta.rowCount - 1) * ROW_HEIGHT);
          setScrollTop(restoredTop);
          fetchBlock(
            Math.floor(restoredTop / (ROW_HEIGHT * initialPageSize)),
            initSelected,
            meta.browseOnly ? '' : saved.appliedWhere || '',
            meta.browseOnly ? [] : saved.orderBy || [],
            initialPageSize
          );
          break;
        }

        case 'INIT_ERROR':
          setInitError(msg.payload);
          break;

        case 'DATASET_RELOADED': {
          const newMeta = msg.payload.metadata;
          setMetadata(newMeta);
          setTotalFilteredRows(newMeta.rowCount);
          if (pendingEncodingRef.current !== null) {
            setSelectedEncoding(pendingEncodingRef.current);
            pendingEncodingRef.current = null;
          }
          const validCols = selectedColumns.filter((c) =>
            newMeta.variables.some((v) => v.name === c)
          );
          const nextCols = validCols.length > 0 ? validCols : newMeta.variables.map((v) => v.name);
          setSelectedColumns(nextCols);
          setPinnedColumns((prev) => prev.filter((c) => newMeta.variables.some((v) => v.name === c)));
          const nextSort = orderBy.filter((sort) => newMeta.variables.some((v) => v.name === sort.column));
          setOrderBy(nextSort);
          reloadBlocks(nextCols, appliedWhere, nextSort, pageSize);
          break;
        }

        case 'ROWS_RESULT':
          acceptRows(msg.payload);
          break;
        case 'QUERY_ERROR':
          acceptQueryError(msg.payload);
          break;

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
          if (msg.payload.level === 'error') {
            pendingEncodingRef.current = null;
          }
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

  useLayoutEffect(() => {
    const grid = gridContainerRef.current;
    if (!grid) return;
    grid.scrollTop = scrollTop;
    if (grid.scrollTop !== scrollTop) setScrollTop(grid.scrollTop);
    grid.scrollLeft = scrollLeft;
    if (grid.scrollLeft !== scrollLeft) setScrollLeft(grid.scrollLeft);
  }, [Boolean(metadata), activeTab, totalFilteredRows]);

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
  const windowedColumns = useMemo(() => columnWindow(
    displayedVariables.slice(pinnedCount).map((v) => colWidths[v.name] ?? 130),
    scrollLeft, Math.max(0, viewportWidth - pinnedWidth)
  ), [displayedVariables, colWidths, pinnedCount, pinnedWidth, scrollLeft, viewportWidth]);
  const renderedColumns = useMemo(() => [
    ...displayedVariables.slice(0, pinnedCount).map((variable, index) => ({ variable, index, gap: 0 })),
    { variable: null, index: -1, gap: windowedColumns.before },
    ...displayedVariables.slice(pinnedCount + windowedColumns.first, pinnedCount + windowedColumns.end)
      .map((variable, index) => ({ variable, index: pinnedCount + windowedColumns.first + index, gap: 0 })),
    { variable: null, index: -2, gap: windowedColumns.after },
  ].filter((column) => column.variable || column.gap > 0), [displayedVariables, pinnedCount, windowedColumns]);
  const canvasColumns = useMemo(() => [{ index: -3, width: ROWNUM_COL_WIDTH, pinned: true },
    ...renderedColumns.map(({ variable, index, gap }) => ({
      index, width: variable ? colWidths[variable.name] ?? 130 : gap,
      pinned: Boolean(variable && index < pinnedCount), gap: !variable,
    }))], [renderedColumns, colWidths, pinnedCount]);

  // 根据虚拟滚动偏移自动拉取可视窗口与预取下一块
  const overscan = 16;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endRow = Math.min(
    totalFilteredRows - 1,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + overscan
  );

  const recordBlock = rightDrawerOpen && rightDrawerMode === 'record' &&
    activeRecordRowIdx !== null && activeRecordRowIdx >= 0 && activeRecordRowIdx < totalFilteredRows
    ? Math.floor(activeRecordRowIdx / pageSize) : null;

  useEffect(() => {
    if (!metadata || displayedVariables.length === 0 || totalFilteredRows === 0 || queryError) {
      return;
    }
    const startBlock = Math.floor(startRow / pageSize);
    const endBlock = Math.floor(Math.max(0, endRow) / pageSize);
    const colsToFetch = selectedColumns;
    if (recordBlock !== null && !blocks[recordBlock]) {
      fetchBlock(recordBlock, colsToFetch, appliedWhere, orderBy, pageSize);
    }
    for (let b = startBlock; b <= endBlock; b++) {
      if (!blocks[b]) {
        fetchBlock(b, colsToFetch, appliedWhere, orderBy, pageSize);
      }
    }
  }, [
    metadata,
    startRow,
    endRow,
    recordBlock,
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
  const { normSel, selectionAgg } = useCellSelection(selStart, selEnd, displayedVariables, getRowData);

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
                const val = d.row[c.name] ?? d.rawRow?.[c.name] ?? metadata?.missingValueDisplay ?? (c.rawType === 'numeric' ? '.' : '');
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
  }, [normSel, displayedVariables, getRowData, selectionAgg, showToast, metadata?.missingValueDisplay]);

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

  const formatCellDisplay = useCallback((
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
      return metadata?.missingValueDisplay ?? (v.rawType === 'numeric' ? '.' : '');
    }
    if (valueMode === 'raw' && rawVal !== undefined && rawVal !== null) {
      return String(rawVal);
    }

    if (valueMode === 'formatted') {
      // 解析如 8.2 格式的小数位数
      const decMatch = /\.(\d+)$/.exec(v.sasFormat);
      const numeric = decMatch ? numericCellValue(val, v.type) : undefined;
      if (decMatch && numeric !== undefined) {
        const digits = Math.min(8, parseInt(decMatch[1], 10));
        return numeric.toFixed(digits);
      }
    }
    return String(val);
  }, [metadata?.catalogFormats, metadata?.missingValueDisplay, valueMode]);

  const readCanvasCell = useCallback((row: number, col: number) => {
    const entry = getRowData(row);
    if (col === -3) return { text: entry ? String(entry.row.__rowNum__ ?? row + 1) : '···', right: true };
    const v = displayedVariables[col];
    const tag = entry?.specialMissing?.[`${entry.inBlockIdx}:${v.name}`];
    return {
      text: entry ? formatCellDisplay(v, entry.row[v.name], entry.rawRow?.[v.name], tag) : '···',
      missing: Boolean(tag), right: v.type === 'number',
      selected: Boolean(normSel && row >= normSel.r1 && row <= normSel.r2 && col >= normSel.c1 && col <= normSel.c2),
    };
  }, [getRowData, displayedVariables, formatCellDisplay, normSel]);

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
          {initError ? initError.cancelled ? '已取消打开' : '数据集加载失败' : '正在加载数据集...'}
        </div>
        {initError && <div role="alert" style={{ maxWidth: 520, textAlign: 'center' }}>{initError.message}</div>}
        {initError && !initError.cancelled && <button className="sas-btn" onClick={() => {
          setInitError(null);
          vscode.postMessage({ type: 'READY' });
        }}>重试</button>}
        {toast && <div style={{ color: 'var(--vscode-errorForeground)', maxWidth: 520, textAlign: 'center' }}>{toast}</div>}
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
    columns={canvasColumns}
    width={viewportWidth} height={viewportHeight + ROW_HEIGHT} scrollLeft={scrollLeft}
    first={canvasFirst} count={canvasCount} rowHeight={ROW_HEIGHT}
    cell={readCanvasCell}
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

            <select
              className="sas-select"
              aria-label="查看器主题"
              title="切换所有数据集查看器的主题"
              value={theme}
              onChange={(e) => {
                const next = e.target.value;
                if (!isViewerTheme(next)) return;
                setTheme(next);
                vscode.postMessage({ type: 'SET_THEME', payload: { theme: next } });
              }}
            >
              <option value="auto">主题 · 跟随 VS Code</option>
              <option value="light">主题 · 明亮</option>
              <option value="dark">主题 · 暗黑</option>
              <option value="sepia">主题 · 暖纸</option>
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
              value={selectedEncoding}
              disabled={metadata.browseOnly}
              onChange={(e) => {
                pendingEncodingRef.current = e.target.value;
                vscode.postMessage({
                  type: 'CHANGE_ENCODING',
                  payload: { encoding: e.target.value },
                });
              }}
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
              title="复制 R 读取代码"
            >
              复制 R 代码
            </button>}
            {metadata.fileType !== 'rds' && <button
              className="sas-btn"
              onClick={() =>
                vscode.postMessage({ type: 'COPY_SNIPPET', payload: { lang: 'python' } })
              }
              title="复制 Python 读取代码"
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
            <button
              className="sas-btn"
              disabled={metadata.browseOnly}
              onClick={() => vscode.postMessage({
                type: 'EXPORT_DATA',
                payload: { format: 'xlsx', columns: selectedColumns, whereExpr: appliedWhere, orderBy },
              })}
            >
              ⬇ Excel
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
            onScroll={() => {
              if (scrollFrame.current !== null) return;
              scrollFrame.current = requestAnimationFrame(() => {
                scrollFrame.current = null;
                const grid = gridContainerRef.current;
                if (!grid) return;
                setScrollTop(grid.scrollTop);
                setScrollLeft(grid.scrollLeft);
              });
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
                      isPinned && displayedVariables[pinnedCount - 1]?.name === v.name;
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
              const type = metadata.variables.find((v) => v.name === colName)?.type;
              appendFilterClause(cellFilter(colName, val, tag && (tag === '.' ? '.' : `.${tag}`), false, type));
            }}
            variables={displayedVariables}
            activeRow={activeRecordEntry?.row || null}
            activeRawRow={activeRecordEntry?.rawRow || null}
            recordStatus={recordBlock !== null && !activeRecordEntry
              ? queryError ? '无法加载当前观测行。' : '正在加载当前观测行…'
              : undefined}
            canNavigatePrevious={activeRecordRowIdx !== null && activeRecordRowIdx > 0}
            canNavigateNext={activeRecordRowIdx !== null && activeRecordRowIdx + 1 < totalFilteredRows}
            catalogFormats={metadata.catalogFormats}
            missingValueDisplay={metadata.missingValueDisplay}
            onNavigateRow={(delta) => {
              setActiveRecordRowIdx((prev) => {
                if (prev === null || totalFilteredRows <= 0) return null;
                return Math.min(totalFilteredRows - 1, Math.max(0, prev + delta));
              });
            }}
          />
        )}
      </div>

      {/* 底部状态栏：左侧数据集无锁状态与行列计数 + 右侧 Excel 风格框选区域即时汇总 */}
      <StatusBar metadata={metadata} totalFilteredRows={totalFilteredRows} selectedColumnCount={selectedColumns.length}
        selectionAgg={selectionAgg} />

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
              const type = metadata.variables.find((v) => v.name === colName)?.type;
              appendFilterClause(cellFilter(colName, value, missingCode, false, type));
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
              const type = metadata.variables.find((v) => v.name === colName)?.type;
              appendFilterClause(cellFilter(colName, value, missingCode, true, type));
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
                  appendFilterClause(`${sasColumnName(contextMenu.colName)} >= ${contextMenu.value}`);
                  setContextMenu(null);
                }}
              >
                📈 筛选大于等于 ({'>='} {contextMenu.value})
              </button>
              <button
                className="sas-btn"
                style={{ justifyContent: 'flex-start', border: 'none' }}
                onClick={() => {
                  appendFilterClause(`${sasColumnName(contextMenu.colName)} <= ${contextMenu.value}`);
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
