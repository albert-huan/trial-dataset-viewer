import React, { useMemo, useState } from 'react';
import { SasVariableMetadata } from '../../protocol/messages';

interface ColumnsSidebarProps {
  variables: SasVariableMetadata[];
  selectedColumns: string[];
  pinnedColumns: string[];
  width: number;
  onResize: (newWidth: number) => void;
  onClose: () => void;
  onChangeSelected: (cols: string[]) => void;
  onTogglePin: (colName: string) => void;
  onJumpToColumn: (colName: string) => void;
}

type TypeFilter = 'all' | 'number' | 'string' | 'date';

export const ColumnsSidebar: React.FC<ColumnsSidebarProps> = ({
  variables,
  selectedColumns,
  pinnedColumns,
  width,
  onResize,
  onClose,
  onChangeSelected,
  onTogglePin,
  onJumpToColumn,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');

  const selectedSet = useMemo(() => new Set(selectedColumns), [selectedColumns]);
  const pinnedSet = useMemo(() => new Set(pinnedColumns), [pinnedColumns]);

  const filteredVars = useMemo(() => {
    const q = search.trim().toLowerCase();
    return variables.filter((v) => {
      if (typeFilter === 'number' && v.type !== 'number') {
        return false;
      }
      if (typeFilter === 'string' && v.type !== 'string') {
        return false;
      }
      if (typeFilter === 'date' && !['date', 'datetime', 'time'].includes(v.type)) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        v.name.toLowerCase().includes(q) ||
        v.label.toLowerCase().includes(q) ||
        v.sasFormat.toLowerCase().includes(q)
      );
    });
  }, [variables, search, typeFilter]);

  const toggleOne = (name: string) => {
    if (selectedSet.has(name)) {
      if (selectedColumns.length === 1) {
        return; // 至少保留 1 列显示
      }
      onChangeSelected(selectedColumns.filter((c) => c !== name));
    } else {
      // 按原始变量顺序插入
      const nextSet = new Set([...selectedColumns, name]);
      onChangeSelected(variables.map((v) => v.name).filter((n) => nextSet.has(n)));
    }
  };

  const selectAll = () => {
    onChangeSelected(variables.map((v) => v.name));
  };

  const selectOnlyFiltered = () => {
    if (filteredVars.length === 0) {
      return;
    }
    onChangeSelected(filteredVars.map((v) => v.name));
  };

  const appendFiltered = () => {
    const nextSet = new Set([...selectedColumns, ...filteredVars.map((v) => v.name)]);
    onChangeSelected(variables.map((v) => v.name).filter((n) => nextSet.has(n)));
  };

  const invertSelection = () => {
    const inverted = variables.map((v) => v.name).filter((n) => !selectedSet.has(n));
    if (inverted.length > 0) {
      onChangeSelected(inverted);
    }
  };

  const handleMouseDownResizer = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (ev: MouseEvent) => {
      const next = startWidth + (ev.clientX - startX);
      if (next < 120) {
        onClose();
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        return;
      }
      onResize(Math.min(440, Math.max(180, next)));
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderTypeBadge = (t: SasVariableMetadata['type']) => {
    const symbol = t === 'string' ? 'A' : t === 'number' ? '#' : 'D';
    return <span className={`sas-type-pill ${t}`}>{symbol}</span>;
  };

  return (
    <aside className="sas-sidebar" style={{ width }}>
      <div className="sas-sidebar-header">
        <span>
          ☷ 变量清单 ({selectedColumns.length}/{variables.length})
        </span>
        <button
          className="sas-icon-close"
          onClick={onClose}
          title="关闭变量清单侧边栏 (Alt+V)"
        >
          ×
        </button>
      </div>

      <div className="sas-sidebar-controls">
        <input
          className="sas-input-sm"
          placeholder="搜索变量名 / Label / Format..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="sas-mini-actions">
          <button className="sas-mini-btn" onClick={selectAll} title="勾选全部变量">
            全选
          </button>
          <button className="sas-mini-btn" onClick={invertSelection} title="反向勾选变量">
            反选
          </button>
          {filteredVars.length > 0 && filteredVars.length < variables.length && (
            <>
              <button
                className="sas-mini-btn active"
                onClick={selectOnlyFiltered}
                title="仅显示当前搜索/类型匹配出的变量"
              >
                仅选结果({filteredVars.length})
              </button>
              <button
                className="sas-mini-btn"
                onClick={appendFiltered}
                title="将当前搜索结果追加进已选列"
              >
                +追加
              </button>
            </>
          )}
        </div>

        <div className="sas-mini-actions">
          {(
            [
              ['all', '全部'],
              ['number', '#数值'],
              ['string', 'A字符'],
              ['date', 'D日期'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={`sas-mini-btn ${typeFilter === key ? 'active' : ''}`}
              onClick={() => setTypeFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="sas-var-list">
        {filteredVars.map((v) => {
          const checked = selectedSet.has(v.name);
          const pinned = pinnedSet.has(v.name);
          return (
            <div
              key={v.name}
              className="sas-var-item"
              onDoubleClick={() => {
                if (!checked) {
                  toggleOne(v.name);
                }
                onJumpToColumn(v.name);
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleOne(v.name)}
                style={{ marginTop: 2, cursor: 'pointer' }}
              />
              <div className="sas-var-meta" onClick={() => toggleOne(v.name)}>
                <div className="sas-var-name-row">
                  {renderTypeBadge(v.type)}
                  <span>{v.name}</span>
                  {v.sasFormat && (
                    <span style={{ opacity: 0.5, fontWeight: 400, fontSize: 10 }}>
                      {v.sasFormat}
                    </span>
                  )}
                </div>
                {v.label && (
                  <div className="sas-var-label-row" title={v.label}>
                    {v.label}
                  </div>
                )}
              </div>
              <button
                className={`sas-pin-btn ${pinned ? 'pinned' : ''}`}
                title={pinned ? '取消冻结该列' : '冻结该列至表格左侧'}
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin(v.name);
                }}
              >
                📌
              </button>
            </div>
          );
        })}
      </div>

      <div
        className="sas-sidebar-resizer"
        onMouseDown={handleMouseDownResizer}
        title="拖拽调整宽度（向左拖至最窄可自动收起）"
      />
    </aside>
  );
};
