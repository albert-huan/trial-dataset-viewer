import React, { useEffect, useRef, useState } from 'react';
import {
  ColumnDistinctResult,
  SasVariableMetadata,
} from '../../protocol/messages';

interface ColumnFilterPopoverProps {
  variable: SasVariableMetadata;
  anchorRect: { left: number; bottom: number };
  distinctData: ColumnDistinctResult | null;
  onRequestDistinct: (columnName: string, search?: string) => void;
  onApplyColumnExpr: (exprSnippet: string) => void;
  onClose: () => void;
}

export const ColumnFilterPopover: React.FC<ColumnFilterPopoverProps> = ({
  variable,
  anchorRect,
  distinctData,
  onRequestDistinct,
  onApplyColumnExpr,
  onClose,
}) => {
  const [search, setSearch] = useState('');
  const [checkedValues, setCheckedValues] = useState<Set<string>>(new Set());
  const [includeMissing, setIncludeMissing] = useState(false);
  const [missingCodes, setMissingCodes] = useState<string[]>([]);
  const [minVal, setMinVal] = useState('');
  const [maxVal, setMaxVal] = useState('');

  const request = useRef(onRequestDistinct);
  request.current = onRequestDistinct;
  useEffect(() => {
    const timer = window.setTimeout(() => request.current(variable.name, search), search ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [variable.name, search]);

  const handleSearchChange = (v: string) => {
    setSearch(v);
  };

  const items = distinctData?.columnName === variable.name ? distinctData.items : [];
  const isNumericOrDate = variable.rawType === 'numeric';

  const toggleVal = (key: string) => {
    const next = new Set(checkedValues);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setCheckedValues(next);
  };

  const applyFilter = () => {
    const clauses: string[] = [];
    const col = variable.name;

    // 1. 数值/日期范围输入
    if (minVal.trim()) {
      const v = isNumericOrDate && /^-?\d+(\.\d+)?$/.test(minVal.trim())
        ? minVal.trim()
        : `'${minVal.trim().replace(/'/g, "''")}'`;
      clauses.push(`${col} >= ${v}`);
    }
    if (maxVal.trim()) {
      const v = isNumericOrDate && /^-?\d+(\.\d+)?$/.test(maxVal.trim())
        ? maxVal.trim()
        : `'${maxVal.trim().replace(/'/g, "''")}'`;
      clauses.push(`${col} <= ${v}`);
    }

    // 2. 勾选列表 + 缺失值
    const valueOrParts: string[] = [];
    if (checkedValues.size > 0) {
      const formattedList = Array.from(checkedValues).map((val) => {
        if (variable.rawType === 'numeric' && variable.type === 'number' && /^-?\d+(\.\d+)?$/.test(val)) {
          return val;
        }
        return `'${val.replace(/'/g, "''")}'`;
      });
      if (formattedList.length === 1) {
        valueOrParts.push(`${col} = ${formattedList[0]}`);
      } else {
        valueOrParts.push(`${col} in (${formattedList.join(', ')})`);
      }
    }
    if (includeMissing) {
      valueOrParts.push(`missing(${col})`);
    } else {
      for (const tag of missingCodes) valueOrParts.push(`${col} = ${tag === '.' ? '.' : `.${tag}`}`);
    }
    if (valueOrParts.length === 1) {
      clauses.push(valueOrParts[0]);
    } else if (valueOrParts.length > 1) {
      clauses.push(`(${valueOrParts.join(' or ')})`);
    }

    if (clauses.length > 0) {
      onApplyColumnExpr(clauses.join(' and '));
    }
    onClose();
  };

  const left = Math.min(anchorRect.left, window.innerWidth - 285);
  const top = Math.min(anchorRect.bottom + 4, window.innerHeight - 390);

  return (
    <div
      className="sas-popover"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 12 }}>⧩ 快速筛选: {variable.name}</strong>
        <button className="sas-icon-close" onClick={onClose}>
          ×
        </button>
      </div>

      {isNumericOrDate && (
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            className="sas-input-sm"
            placeholder={variable.type === 'number' ? '最小值 >=' : '起始日期'}
            value={minVal}
            onChange={(e) => setMinVal(e.target.value)}
          />
          <span>~</span>
          <input
            className="sas-input-sm"
            placeholder={variable.type === 'number' ? '最大值 <=' : '结束日期'}
            value={maxVal}
            onChange={(e) => setMaxVal(e.target.value)}
          />
        </div>
      )}

      <input
        className="sas-input-sm"
        placeholder="搜索唯一值..."
        value={search}
        onChange={(e) => handleSearchChange(e.target.value)}
      />

      <div style={{ display: 'flex', gap: 4 }}>
        <button
          className="sas-mini-btn"
          onClick={() => {
            const allNonNull = items
              .filter((it) => it.value !== null && it.value !== '')
              .map((it) => String(it.value));
            setCheckedValues(new Set(allNonNull));
          }}
        >
          全选当前
        </button>
        <button
          className="sas-mini-btn"
          onClick={() => {
            setCheckedValues(new Set());
            setIncludeMissing(false);
            setMissingCodes([]);
            setMinVal('');
            setMaxVal('');
          }}
        >
          清空勾选
        </button>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 130,
          maxHeight: 200,
          overflowY: 'auto',
          border: '1px solid rgba(128,128,128,0.2)',
          borderRadius: 3,
          padding: 4,
        }}
      >
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 4px',
            cursor: 'pointer',
            borderBottom: '1px dashed rgba(128,128,128,0.2)',
          }}
        >
          <input
            type="checkbox"
            checked={includeMissing}
            onChange={(e) => setIncludeMissing(e.target.checked)}
          />
          <span style={{ fontStyle: 'italic', opacity: 0.85 }}>(缺失值 / 空值 Missing)</span>
        </label>

        {items.filter((item) => item.missingTag).map(({ missingTag, count }) => {
          const tag = missingTag!;
          return <label key={`missing-${tag}`} style={{ display: 'flex', gap: 6, padding: '2px 4px' }}>
            <input type="checkbox" disabled={includeMissing} checked={missingCodes.includes(tag)}
              onChange={() => setMissingCodes(codes => codes.includes(tag) ? codes.filter(c => c !== tag) : [...codes, tag])} />
            {tag === '.' ? '.' : `.${tag}`} ({count})
          </label>;
        })}
        {items
          .filter((it) => it.value !== null && it.value !== '')
          .map((it) => {
            const key = String(it.value);
            return (
              <label
                key={key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '2px 4px',
                  cursor: 'pointer',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checkedValues.has(key)}
                    onChange={() => toggleVal(key)}
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{key}</span>
                </span>
                <span style={{ opacity: 0.55, fontSize: 10.5 }}>{it.count}</span>
              </label>
            );
          })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button className="sas-btn" onClick={onClose}>
          取消
        </button>
        <button className="sas-btn sas-btn-primary" onClick={applyFilter}>
          追加筛选
        </button>
      </div>
    </div>
  );
};
