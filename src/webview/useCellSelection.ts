import { useMemo } from 'react';
import type { SasVariableMetadata } from '../protocol/messages';
import { numericCellValue } from './numericCell';

export interface CellCoords {
  rowIdx: number;
  colIdx: number;
}

export function useCellSelection(
  selStart: CellCoords | null,
  selEnd: CellCoords | null,
  displayedVariables: SasVariableMetadata[],
  getRowData: (index: number) => { row: Record<string, unknown> } | null,
) {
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
        } else {
          const numeric = numericCellValue(v, colMeta.type);
          if (numeric === undefined) continue;
          numCount++;
          sum += numeric;
          if (numeric < min) min = numeric;
          if (numeric > max) max = numeric;
        }
      }
    }

    return {
      totalCells,
      loadedCount,
      missingCount,
      numCount,
      sum: numCount > 0 ? Number(sum.toPrecision(15)) : null,
      mean: numCount > 0 ? Number((sum / numCount).toPrecision(15)) : null,
      min: numCount > 0 ? min : null,
      max: numCount > 0 ? max : null,
    };
  }, [normSel, displayedVariables, getRowData]);

  return { normSel, selectionAgg };
}
