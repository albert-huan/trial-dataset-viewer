import type { SasDatasetMetadata } from '../../protocol/messages';
import type { useCellSelection } from '../useCellSelection';
import { vscode } from '../vscodeApi';

interface Props {
  metadata: SasDatasetMetadata;
  totalFilteredRows: number;
  selectedColumnCount: number;
  selectionAgg: ReturnType<typeof useCellSelection>['selectionAgg'];
}

function formatFileSize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`;
}

export function StatusBar({ metadata, totalFilteredRows, selectedColumnCount, selectionAgg }: Props) {
  const { fileSizeBytes, loadTimeMs } = metadata;
  return (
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
          列: <strong>{selectedColumnCount}/{metadata.columnCount}</strong>
        </span>
        <span title={`${fileSizeBytes.toLocaleString()} 字节`}>文件大小: {formatFileSize(fileSizeBytes)}</span>
        {loadTimeMs !== undefined && (
          <span title="数据集打开或重新加载至元数据就绪的耗时">
            加载耗时: {loadTimeMs >= 1000 ? `${(loadTimeMs / 1000).toFixed(2)} s` : `${loadTimeMs.toFixed(1)} ms`}
          </span>
        )}
        {metadata.datasetJsonMetadata && (
          <span title={JSON.stringify(metadata.datasetJsonMetadata, null, 2)}>Dataset-JSON metadata ⓘ</span>
        )}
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
  );
}
