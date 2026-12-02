import React, { useMemo, useState } from 'react';
import { SasVariableMetadata } from '../../protocol/messages';

interface VariablesTabViewProps {
  variables: SasVariableMetadata[];
  selectedColumns: string[];
  pinnedColumns: string[];
  onToggleColumn: (colName: string) => void;
  onTogglePin: (colName: string) => void;
  onJumpToGridColumn: (colName: string) => void;
}

export const VariablesTabView: React.FC<VariablesTabViewProps> = ({
  variables,
  selectedColumns,
  pinnedColumns,
  onToggleColumn,
  onTogglePin,
  onJumpToGridColumn,
}) => {
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(selectedColumns), [selectedColumns]);
  const pinnedSet = useMemo(() => new Set(pinnedColumns), [pinnedColumns]);
  const hasCdiscMetadata = variables.some((v) => Boolean(v.itemOID || v.dataType));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return variables;
    }
    return variables.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.label.toLowerCase().includes(q) ||
        v.sasFormat.toLowerCase().includes(q) ||
        v.type.toLowerCase().includes(q)
    );
  }, [variables, query]);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 10, gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <input
          className="sas-input-sm"
          style={{ maxWidth: 360 }}
          placeholder="检索变量字典（变量名 / Label / SAS Format / 类型）..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span style={{ opacity: 0.75 }}>
          共 {filtered.length} / {variables.length} 个变量（双击任意行可定位至数据表格对应列）
        </span>
      </div>

      <div style={{ flex: 1, overflow: 'auto', border: '1px solid rgba(128,128,128,0.25)', borderRadius: 4 }}>
        <table className="sas-grid-table" style={{ width: '100%' }}>
          <thead className="sas-grid-thead">
            <tr>
              <th className="sas-th" style={{ width: 52 }}>显示</th>
              <th className="sas-th" style={{ width: 52 }}>冻结</th>
              <th className="sas-th" style={{ width: 56 }}>#序号</th>
              <th className="sas-th" style={{ width: 150 }}>Variable Name</th>
              <th className="sas-th" style={{ width: 320 }}>Variable Label</th>
              <th className="sas-th" style={{ width: 110 }}>Semantic Type</th>
              <th className="sas-th" style={{ width: 110 }}>SAS Raw Type</th>
              <th className="sas-th" style={{ width: 110 }}>SAS Format</th>
              <th className="sas-th" style={{ width: 95 }}>Width (Bytes)</th>
              {hasCdiscMetadata && <>
                <th className="sas-th" style={{ width: 190 }}>CDISC Item OID</th>
                <th className="sas-th" style={{ width: 110 }}>Dataset-JSON Type</th>
                <th className="sas-th" style={{ width: 130 }}>Target Type</th>
                <th className="sas-th" style={{ width: 90 }}>Key Seq.</th>
              </>}
            </tr>
          </thead>
          <tbody>
            {filtered.map((v) => (
              <tr
                key={v.name}
                onDoubleClick={() => onJumpToGridColumn(v.name)}
                style={{ cursor: 'pointer' }}
              >
                <td className="sas-td" style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={selectedSet.has(v.name)}
                    onChange={() => onToggleColumn(v.name)}
                  />
                </td>
                <td className="sas-td" style={{ textAlign: 'center' }}>
                  <button
                    className={`sas-pin-btn ${pinnedSet.has(v.name) ? 'pinned' : ''}`}
                    onClick={() => onTogglePin(v.name)}
                  >
                    📌
                  </button>
                </td>
                <td className="sas-td num-cell">{v.index + 1}</td>
                <td className="sas-td" style={{ fontWeight: 700 }}>{v.name}</td>
                <td className="sas-td" title={v.label}>{v.label || '—'}</td>
                <td className="sas-td">
                  <span className={`sas-type-pill ${v.type}`}>{v.type}</span>
                </td>
                <td className="sas-td">{v.rawType}</td>
                <td className="sas-td">{v.sasFormat || '—'}</td>
                <td className="sas-td num-cell">{v.storageWidth}</td>
                {hasCdiscMetadata && <>
                  <td className="sas-td">{v.itemOID || '—'}</td>
                  <td className="sas-td">{v.dataType || '—'}</td>
                  <td className="sas-td">{v.targetDataType || '—'}</td>
                  <td className="sas-td num-cell">{v.keySequence ?? '—'}</td>
                </>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
