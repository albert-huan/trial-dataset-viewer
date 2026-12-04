import { useCallback, useRef, useState } from 'react';
import type { DataQueryResult, ExtToWebviewMessage, SortSpec } from '../protocol/messages';
import { vscode } from './vscodeApi';

interface BlockEntry {
  rows: Record<string, unknown>[];
  rawRows?: Record<string, unknown>[];
  specialMissing?: Record<string, string>;
}

export function useVirtualBlocks() {
  const [blocks, setBlocks] = useState<Record<number, BlockEntry>>({});
  const [queryError, setQueryError] = useState<string | null>(null);
  const pendingBlocksRef = useRef<Set<number>>(new Set());
  const queryVersionRef = useRef<number>(1);
  const [totalFilteredRows, setTotalFilteredRows] = useState<number>(0);
  const [lastExecMs, setLastExecMs] = useState<number>(0);

  const fetchBlock = useCallback(
    (
      blockIdx: number,
      cols: string[],
      whereExpr: string,
      sorts: SortSpec[],
      pSize: number
    ) => {
      if (pendingBlocksRef.current.has(blockIdx)) {
        return;
      }
      pendingBlocksRef.current.add(blockIdx);
      const reqId = `${queryVersionRef.current}:${blockIdx}`;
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

  const resetBlocks = useCallback(() => {
    queryVersionRef.current += 1;
    pendingBlocksRef.current.clear();
    setBlocks({});
    setQueryError(null);
    vscode.postMessage({
      type: 'CANCEL_PENDING',
      payload: { queryVersion: queryVersionRef.current },
    });
  }, []);

  const acceptRows = useCallback((res: DataQueryResult) => {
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
  }, []);

  const acceptQueryError = useCallback((payload: Extract<ExtToWebviewMessage, { type: 'QUERY_ERROR' }>['payload']) => {
    if (payload.requestId &&
      Number(payload.requestId.split(':')[0]) !== queryVersionRef.current) return;
    pendingBlocksRef.current.clear();
    setQueryError(
      payload.transpiledSql
        ? `${payload.message}  [转译 SQL: ${payload.transpiledSql}]`
        : payload.message
    );
  }, []);

  return { blocks, queryError, setQueryError, totalFilteredRows, setTotalFilteredRows, lastExecMs, fetchBlock, resetBlocks, acceptRows, acceptQueryError };
}
