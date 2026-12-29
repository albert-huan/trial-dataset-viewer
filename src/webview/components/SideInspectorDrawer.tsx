import React, { useState } from 'react';
import { catalogLabel } from '../catalog';
import {
  ColumnProfileResult,
  FormatCatalogMap,
  SasVariableMetadata,
} from '../../protocol/messages';

interface SideInspectorDrawerProps {
  mode: 'column' | 'record';
  onSwitchMode: (m: 'column' | 'record') => void;
  onClose: () => void;
  activeVariable: SasVariableMetadata | null;
  columnProfile: ColumnProfileResult | null;
  onQuickFilterByValue: (colName: string, val: string | number | null, missingTag?: string) => void;
  // 单行纵向检视属性
  variables: SasVariableMetadata[];
  activeRow: Record<string, unknown> | null;
  activeRawRow: Record<string, unknown> | null;
  recordStatus?: string;
  canNavigatePrevious: boolean;
  canNavigateNext: boolean;
  catalogFormats?: FormatCatalogMap;
  missingValueDisplay?: string;
  onNavigateRow: (delta: -1 | 1) => void;
}

export const SideInspectorDrawer: React.FC<SideInspectorDrawerProps> = ({
  mode,
  onSwitchMode,
  onClose,
  activeVariable,
  columnProfile,
  onQuickFilterByValue,
  variables,
  activeRow,
  activeRawRow,
  recordStatus,
  canNavigatePrevious,
  canNavigateNext,
  catalogFormats,
  missingValueDisplay,
  onNavigateRow,
}) => {
  const [recordFilter, setRecordFilter] = useState('');
  const [hideEmptyInRecord, setHideEmptyInRecord] = useState(false);

  return (
    <aside className="sas-right-drawer">
      <div className="sas-sidebar-header">
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className={`sas-mini-btn ${mode === 'column' ? 'active' : ''}`}
            onClick={() => onSwitchMode('column')}
          >
            📊 列分布统计
          </button>
          <button
            className={`sas-mini-btn ${mode === 'record' ? 'active' : ''}`}
            onClick={() => onSwitchMode('record')}
          >
            📄 单行纵向检视
          </button>
        </div>
        <button className="sas-icon-close" onClick={onClose} title="关闭右侧面板">
          ×
        </button>
      </div>

      <div className="sas-drawer-body">
        {mode === 'column' ? (
          !activeVariable ? (
            <div style={{ opacity: 0.65, paddingTop: 16 }}>
              单击表格中任意列头，即可查看该变量的缺失值细分、分位数直方图与 Top 频数分布。
            </div>
          ) : (
            <>
              <div className="sas-kv-grid">
                <span className="sas-kv-key">变量名:</span>
                <strong>{activeVariable.name}</strong>
                <span className="sas-kv-key">变量标签:</span>
                <span>{activeVariable.label || '—'}</span>
                <span className="sas-kv-key">存储类型:</span>
                <span>
                  {activeVariable.rawType} ({activeVariable.storageWidth} Bytes)
                </span>
                <span className="sas-kv-key">SAS Format:</span>
                <span>{activeVariable.sasFormat || '—'}</span>

                {columnProfile && columnProfile.columnName === activeVariable.name && (
                  <>
                    <span className="sas-kv-key">有效 / 总计:</span>
                    <span>
                      {columnProfile.totalCount - columnProfile.missingCount} /{' '}
                      {columnProfile.totalCount}
                    </span>
                    <span className="sas-kv-key">缺失数 (%):</span>
                    <span>
                      {columnProfile.missingCount} (
                      {columnProfile.totalCount > 0
                        ? ((columnProfile.missingCount / columnProfile.totalCount) * 100).toFixed(2)
                        : '0.00'}
                      %)
                      {columnProfile.missingGroups && (
                        <span style={{ display: 'block', color: 'var(--vscode-editorWarning-foreground, #fbbf24)', fontSize: 10.5 }}>
                          缺失分组:{' '}
                          {Object.entries(columnProfile.missingGroups)
                            .filter(([, count]) => count > 0)
                            .map(([k, cnt]) => `${k === '.' ? '.' : `.${k}`}: ${cnt}`)
                            .join(', ')}
                        </span>
                      )}
                    </span>
                    <span className="sas-kv-key">唯一值基数:</span>
                    <span>{columnProfile.distinctCount}</span>
                  </>
                )}
              </div>

              {columnProfile?.columnName === activeVariable.name &&
                columnProfile.numericStats && (
                  <div
                    style={{
                      borderTop: '1px solid rgba(128,128,128,0.2)',
                      paddingTop: 8,
                      marginBottom: 10,
                    }}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 6 }}>数值统计分布</div>
                    <div className="sas-kv-grid">
                      <span className="sas-kv-key">Mean (SD):</span>
                      <span>
                        {columnProfile.numericStats.mean ?? '—'} (
                        {columnProfile.numericStats.stdDev ?? '—'})
                      </span>
                      <span className="sas-kv-key">Min / Max:</span>
                      <span>
                        {columnProfile.numericStats.min ?? '—'} /{' '}
                        {columnProfile.numericStats.max ?? '—'}
                      </span>
                      <span className="sas-kv-key">Q25 / Med / Q75:</span>
                      <span>
                        {columnProfile.numericStats.q25 ?? '—'} /{' '}
                        <strong>{columnProfile.numericStats.median ?? '—'}</strong> /{' '}
                        {columnProfile.numericStats.q75 ?? '—'}
                      </span>
                    </div>

                    {columnProfile.numericStats.histogram.length > 1 && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 10.5, opacity: 0.7, marginBottom: 4 }}>
                          10 分箱直方图
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-end',
                            gap: 3,
                            height: 52,
                            padding: '4px 2px',
                            background: 'rgba(128,128,128,0.08)',
                            borderRadius: 3,
                          }}
                        >
                          {(() => {
                            const maxCnt = Math.max(
                              1,
                              ...columnProfile.numericStats!.histogram.map((b) => b.count)
                            );
                            return columnProfile.numericStats!.histogram.map((b, idx) => (
                              <div
                                key={idx}
                                title={`[${b.binStart}, ${b.binEnd}]: ${b.count} 行`}
                                style={{
                                  flex: 1,
                                  height: `${Math.max(4, Math.round((b.count / maxCnt) * 44))}px`,
                                  background: 'var(--vscode-button-background)',
                                  borderRadius: '2px 2px 0 0',
                                }}
                              />
                            ));
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                )}

              {columnProfile?.columnName === activeVariable.name && (
                <div style={{ borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 8 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>
                    频数 Top {columnProfile.topFrequencies.length}（点击即筛选）
                  </div>
                  {columnProfile.topFrequencies.map((item, i) => (
                    <div
                      key={i}
                      className="sas-freq-row"
                      title="点击将该取值追加至筛选条件"
                      onClick={() => onQuickFilterByValue(activeVariable.name, item.value, item.missingTag)}
                    >
                      <span
                        style={{
                          flex: 1,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontFamily: 'var(--vscode-editor-font-family, Consolas, monospace)',
                        }}
                      >
                        {item.missingTag ? (item.missingTag === '.' ? '.' : `.${item.missingTag}`) : item.value === null || item.value === '' ? (
                          <span className="sas-missing-dot">(Missing)</span>
                        ) : (
                          String(item.value)
                        )}
                      </span>
                      <span style={{ opacity: 0.7, fontSize: 10.5 }}>
                        {item.count} ({item.percentage}%)
                      </span>
                      <div className="sas-freq-bar-wrap">
                        <div
                          className="sas-freq-bar"
                          style={{ width: `${Math.min(100, item.percentage)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )
        ) : !activeRow ? (
          <div role="status" style={{ opacity: 0.65, paddingTop: 16 }}>
            {recordStatus ?? '双击行号即可查看当前勾选变量及其原始值；在左侧变量清单中勾选更多变量可扩展此视图。'}
          </div>
        ) : (
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 6,
              }}
            >
              <strong>观测行 #{String(activeRow.__rowNum__ ?? '')}</strong>
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="sas-mini-btn" disabled={!canNavigatePrevious} onClick={() => onNavigateRow(-1)}>
                  ◀ 上一行
                </button>
                <button className="sas-mini-btn" disabled={!canNavigateNext} onClick={() => onNavigateRow(1)}>
                  下一行 ▶
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
              <input
                className="sas-input-sm"
                placeholder="筛选变量名或 Label..."
                value={recordFilter}
                onChange={(e) => setRecordFilter(e.target.value)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}>
                <input
                  type="checkbox"
                  checked={hideEmptyInRecord}
                  onChange={(e) => setHideEmptyInRecord(e.target.checked)}
                />
                隐藏空值
              </label>
            </div>

            <div>
              {variables
                .filter((v) => {
                  const val = activeRow[v.name];
                  if (hideEmptyInRecord && (val === null || val === undefined || val === '')) {
                    return false;
                  }
                  const q = recordFilter.trim().toLowerCase();
                  if (!q) {
                    return true;
                  }
                  return (
                    v.name.toLowerCase().includes(q) || v.label.toLowerCase().includes(q)
                  );
                })
                .map((v) => {
                  const val = activeRow[v.name];
                  const rawVal = activeRawRow ? activeRawRow[v.name] : undefined;
                  const catLabel = catalogLabel(catalogFormats, v, rawVal ?? val);
                  return (
                    <div
                      key={v.name}
                      style={{
                        padding: '5px 4px',
                        borderBottom: '1px solid rgba(128,128,128,0.14)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 11,
                        }}
                      >
                        <strong style={{ fontFamily: 'Consolas, monospace' }}>{v.name}</strong>
                        <span style={{ opacity: 0.6 }}>{v.sasFormat}</span>
                      </div>
                      {v.label && (
                        <div style={{ fontSize: 10.5, opacity: 0.68, marginBottom: 2 }}>
                          {v.label}
                        </div>
                      )}
                      <div
                        style={{
                          fontFamily: 'Consolas, monospace',
                          fontSize: 12,
                          color: 'var(--vscode-textLink-foreground)',
                          wordBreak: 'break-all',
                        }}
                      >
                        {catLabel !== undefined ? (
                          `${String(rawVal ?? val ?? (v.rawType === 'numeric' ? '.' : ''))} → ${catLabel}`
                        ) : val === null || val === undefined || val === '' ? (
                          <span className="sas-missing-dot">
                            {typeof rawVal === 'string' && rawVal !== ''
                              ? rawVal
                              : (missingValueDisplay ?? (v.rawType === 'numeric' ? '.' : '(空)'))}
                          </span>
                        ) : (
                          String(val)
                        )}
                        {rawVal !== undefined &&
                          rawVal !== null &&
                          String(rawVal) !== String(val) && (
                            <span style={{ marginLeft: 6, opacity: 0.65, fontSize: 10.5 }}>
                              (Raw: {String(rawVal)})
                            </span>
                          )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
