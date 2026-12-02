import * as vscode from 'vscode';
import * as path from 'path';
import * as crypto from 'crypto';
import { appendFile, writeFile } from 'node:fs/promises';
import { PyDuckDaemonClient } from '../engines/PyDuckDaemonClient';
import { transpileSasWhereToSql } from '../engines/sasWhereTranspiler';
import {
  ExtToWebviewMessage,
  HeaderDisplayMode,
  SasDatasetMetadata,
  SidebarVisibilityMode,
  ViewerInitialConfig,
  WebviewToExtMessage,
} from '../protocol/messages';

class SasDocument implements vscode.CustomDocument {
  constructor(
    public readonly uri: vscode.Uri,
    public readonly sessionId: string,
    private readonly onDispose: () => void
  ) {}

  dispose(): void {
    this.onDispose();
  }
}

interface ActiveEditorSession {
  document: SasDocument;
  panel: vscode.WebviewPanel;
  metadata: SasDatasetMetadata | null;
}

export class SasEditorProvider implements vscode.CustomReadonlyEditorProvider<SasDocument> {
  public static readonly viewType = 'sasdatasetsViewer.editor';
  public static readonly datasetJsonViewType = 'trialDatasetWorkbench.datasetJsonEditor';
  public static readonly rdsViewType = 'trialDatasetWorkbench.rdsEditor';
  private activeSession: ActiveEditorSession | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly daemon: PyDuckDaemonClient
  ) {}

  public getActiveSession(): ActiveEditorSession | null {
    return this.activeSession;
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<SasDocument> {
    const sessionId = `${path.basename(uri.fsPath)}-${crypto.randomUUID()}`;
    return new SasDocument(uri, sessionId, () => {
      void this.daemon.closeSession(sessionId);
    });
  }

  async resolveCustomEditor(
    document: SasDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(path.join(this.context.extensionPath, 'dist'))],
    };

    const probeTarget = this.context.extensionMode === vscode.ExtensionMode.Development ? process.env.SAS_CANVAS_PROBE_FILE : undefined;
    const probeNote = (note: string) => {
      if (probeTarget) void appendFile(`${probeTarget}.status`, `${note}\n`).catch(() => {});
    };
    probeNote('editor resolved');

    const sessionEntry: ActiveEditorSession = {
      document,
      panel: webviewPanel,
      metadata: null,
    };
    this.activeSession = sessionEntry;

    webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.activeSession = sessionEntry;
      }
    });

    const postToWebview = (msg: ExtToWebviewMessage) => {
      void webviewPanel.webview.postMessage(msg);
    };

    const getViewerConfig = (): ViewerInitialConfig => {
      const cfg = vscode.workspace.getConfiguration('sasdatasetsViewer');
      return {
        canvasProbe: Boolean(probeTarget),
        headerDisplayMode: cfg.get<HeaderDisplayMode>('headerDisplayMode', 'name-label-format'),
        defaultColumnsSidebarMode: cfg.get<SidebarVisibilityMode>(
          'defaultColumnsSidebarMode',
          'auto'
        ),
        autoPinKeyColumns: cfg.get<string[]>('autoPinKeyColumns', ['STUDYID', 'USUBJID']),
        sasSortNullsFirst: cfg.get<boolean>('sasSortNullsFirst', true),
        pageSize: cfg.get<number>('pageSize', 500),
      };
    };

    // 监听磁盘文件重生成（Zero-Lock 热重载：SAS / R 重新导出同名文件后原地无感刷新）
    const folderUri = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folderUri, path.basename(document.uri.fsPath))
    );
    let reloadTimer: NodeJS.Timeout | null = null;
    const triggerHotReload = () => {
      if (reloadTimer) {
        clearTimeout(reloadTimer);
      }
      reloadTimer = setTimeout(async () => {
        try {
          const updatedMeta = await this.daemon.reloadDataset(document.sessionId);
          sessionEntry.metadata = updatedMeta;
          postToWebview({ type: 'DATASET_RELOADED', payload: { metadata: updatedMeta } });
          postToWebview({
            type: 'STATUS_TOAST',
            payload: { message: '检测到磁盘文件更新，已无锁热重载最新数据', level: 'info' },
          });
        } catch {
          // 若外部 SAS/R 仍在写盘过程中，静默等待下一次变更事件
        }
      }, 450);
    };
    watcher.onDidChange(triggerHotReload);
    watcher.onDidCreate(triggerHotReload);

    webviewPanel.onDidDispose(() => {
      watcher.dispose();
      if (reloadTimer) {
        clearTimeout(reloadTimer);
      }
      if (this.activeSession === sessionEntry) {
        this.activeSession = null;
      }
    });

    webviewPanel.webview.onDidReceiveMessage(async (msg: WebviewToExtMessage) => {
      probeNote(msg.type);
      try {
        switch (msg.type) {
          case 'CANVAS_PROBE': {
            if (probeTarget) {
              await writeFile(probeTarget, JSON.stringify({ vscode: vscode.version, ...msg.payload }, null, 2));
            }
            break;
          }
          case 'READY': {
            if (/\.rds$/i.test(document.uri.fsPath)) {
              const stat = await vscode.workspace.fs.stat(document.uri);
              const warningThreshold = 256 * 1024 * 1024;
              if (stat.size >= warningThreshold) {
                const choice = await vscode.window.showWarningMessage(
                  `该 RDS 文件大小为 ${(stat.size / (1024 * 1024)).toFixed(0)} MB。R 会先将完整对象恢复到内存，随后扩展还会建立一份内存查询表；实际峰值占用可能远大于文件大小。仍要继续预览吗？`,
                  { modal: true },
                  '继续预览'
                );
                if (choice !== '继续预览') {
                  postToWebview({
                    type: 'STATUS_TOAST',
                    payload: { message: '已取消打开大型 RDS 文件。', level: 'warn' },
                  });
                  break;
                }
              }
            }
            const autoDetectCat = vscode.workspace
              .getConfiguration('sasdatasetsViewer')
              .get<boolean>('autoDetectFormatCatalog', true);
            const meta = await this.daemon.openDataset(
              document.sessionId,
              document.uri.fsPath,
              undefined,
              autoDetectCat
            );
            sessionEntry.metadata = meta;
            probeNote(`metadata: ${meta.engineName}`);
            postToWebview({
              type: 'INIT_METADATA',
              payload: {
                metadata: meta,
                config: getViewerConfig(),
              },
            });
            break;
          }

          case 'FETCH_ROWS': {
            const req = msg.payload;
            const vars = sessionEntry.metadata?.variables ?? [];
            const nullsFirstAsc = vscode.workspace
              .getConfiguration('sasdatasetsViewer')
              .get<boolean>('sasSortNullsFirst', true);

            let whereSql = '';
            try {
              whereSql = req.whereExpr ? transpileSasWhereToSql(req.whereExpr, vars) : '';
              const res = await this.daemon.queryRows({
                sessionId: document.sessionId,
                offset: req.offset,
                limit: req.limit,
                columns: req.columns,
                whereSql,
                orderBy: req.orderBy,
                nullsFirstAsc,
              });
              postToWebview({
                type: 'ROWS_RESULT',
                payload: {
                  requestId: req.requestId,
                  ...res,
                  transpiledSqlWhere: whereSql || undefined,
                },
              });
            } catch (queryErr: any) {
              postToWebview({
                type: 'QUERY_ERROR',
                payload: {
                  requestId: req.requestId,
                  message: queryErr?.message || String(queryErr),
                  transpiledSql: whereSql || undefined,
                },
              });
            }
            break;
          }

          case 'FETCH_DISTINCT': {
            const vars = sessionEntry.metadata?.variables ?? [];
            const whereSql = msg.payload.whereExpr
              ? transpileSasWhereToSql(msg.payload.whereExpr, vars)
              : '';
            const distinctRes = await this.daemon.fetchDistinctValues({
              sessionId: document.sessionId,
              columnName: msg.payload.columnName,
              search: msg.payload.search,
              whereSql,
            });
            postToWebview({ type: 'DISTINCT_RESULT', requestId: msg.payload.requestId, payload: distinctRes });
            break;
          }

          case 'PROFILE_COLUMN': {
            const vars = sessionEntry.metadata?.variables ?? [];
            const whereSql = msg.payload.whereExpr
              ? transpileSasWhereToSql(msg.payload.whereExpr, vars)
              : '';
            const profile = await this.daemon.profileColumn({
              sessionId: document.sessionId,
              columnName: msg.payload.columnName,
              whereSql,
            });
            postToWebview({ type: 'COLUMN_PROFILE_RESULT', requestId: msg.payload.requestId, payload: profile });
            break;
          }

          case 'CHANGE_ENCODING': {
            const newMeta = await this.daemon.reloadDataset(
              document.sessionId,
              msg.payload.encoding
            );
            sessionEntry.metadata = newMeta;
            postToWebview({ type: 'DATASET_RELOADED', payload: { metadata: newMeta } });
            postToWebview({
              type: 'STATUS_TOAST',
              payload: { message: `字符编码已切换为 ${msg.payload.encoding}`, level: 'info' },
            });
            break;
          }

          case 'ATTACH_CATALOG': {
            let catPath = msg.payload.catalogPath;
            if (!catPath) {
              const picked = await vscode.window.showOpenDialog({
                title: '选择 SAS Format Catalog 或 CNTLOUT CSV',
                defaultUri: vscode.Uri.file(path.dirname(document.uri.fsPath)),
                canSelectMany: false,
                filters: { 'SAS Format Catalog': ['sas7bcat', 'SAS7BCAT'], 'CNTLOUT CSV': ['csv'] },
              });
              if (!picked || picked.length === 0) {
                return;
              }
              catPath = picked[0].fsPath;
            }
            const catRes = await this.daemon.attachCatalog(document.sessionId, catPath);
            if (sessionEntry.metadata) {
              sessionEntry.metadata.detectedCatalogPath = catRes.catalogPath;
              sessionEntry.metadata.catalogFormats = catRes.catalogFormats;
              sessionEntry.metadata.catalogWarnings = catRes.catalogWarnings;
            }
            postToWebview({ type: 'CATALOG_ATTACHED', payload: catRes });
            const appliedCount = Object.values(catRes.catalogFormats).filter(format => format !== null).length;
            postToWebview({
              type: 'STATUS_TOAST',
              payload: {
                message: `已挂载格式目录: ${path.basename(catRes.catalogPath)}（${appliedCount} 个可用格式）`,
                level: 'info',
              },
            });
            break;
          }

          case 'EXPORT_DATA': {
            const fmt = msg.payload.format;
            const baseName = path.basename(
              document.uri.fsPath,
              path.extname(document.uri.fsPath)
            );
            const saveUri = await vscode.window.showSaveDialog({
              title: `导出当前筛选数据集为 ${fmt.toUpperCase()}`,
              defaultUri: vscode.Uri.file(
                path.join(path.dirname(document.uri.fsPath), `${baseName}_export.${fmt}`)
              ),
              filters:
                fmt === 'parquet'
                  ? { 'Apache Parquet': ['parquet'] }
                  : { 'CSV (UTF-8)': ['csv'] },
            });
            if (!saveUri) {
              return;
            }
            const vars = sessionEntry.metadata?.variables ?? [];
            const whereSql = msg.payload.whereExpr
              ? transpileSasWhereToSql(msg.payload.whereExpr, vars)
              : '';
            await this.daemon.exportData({
              sessionId: document.sessionId,
              targetPath: saveUri.fsPath,
              format: fmt,
              columns: msg.payload.columns,
              whereSql,
              orderBy: msg.payload.orderBy,
              nullsFirstAsc: vscode.workspace.getConfiguration('sasdatasetsViewer').get<boolean>('sasSortNullsFirst', true),
            });
            postToWebview({
              type: 'STATUS_TOAST',
              payload: { message: `导出成功: ${path.basename(saveUri.fsPath)}`, level: 'info' },
            });
            break;
          }

          case 'COPY_SNIPPET': {
            const p = document.uri.fsPath.replace(/\\/g, '/');
            const isXpt = /\.(xpt|v8xpt)$/i.test(p);
            const isRds = /\.rds$/i.test(p);
            const dsName = (sessionEntry.metadata?.datasetName || 'df').toLowerCase();
            const snippet =
              msg.payload.lang === 'r'
                ? isRds
                  ? `${dsName} <- readRDS("${p}")`
                  : isXpt
                  ? `library(haven)\n${dsName} <- read_xpt("${p}")`
                  : `library(haven)\n${dsName} <- read_sas("${p}")`
                : isXpt
                  ? `import pyreadstat\n${dsName}, meta = pyreadstat.read_xport("${p}")`
                  : `import pyreadstat\n${dsName}, meta = pyreadstat.read_sas7bdat("${p}")`;
            await vscode.env.clipboard.writeText(snippet);
            postToWebview({
              type: 'STATUS_TOAST',
              payload: {
                message: `已复制 ${msg.payload.lang === 'r' ? 'R (haven)' : 'Python (pyreadstat)'} 读取代码至剪贴板`,
                level: 'info',
              },
            });
            break;
          }

          case 'COPY_TEXT': {
            await vscode.env.clipboard.writeText(msg.payload.text);
            if (msg.payload.label) {
              postToWebview({
                type: 'STATUS_TOAST',
                payload: { message: `已复制: ${msg.payload.label}`, level: 'info' },
              });
            }
            break;
          }

          case 'RELOAD_DATASET': {
            const reloaded = await this.daemon.reloadDataset(document.sessionId);
            sessionEntry.metadata = reloaded;
            postToWebview({ type: 'DATASET_RELOADED', payload: { metadata: reloaded } });
            postToWebview({
              type: 'STATUS_TOAST',
              payload: { message: '已重新加载数据集', level: 'info' },
            });
            break;
          }
        }
      } catch (err: any) {
        const errMsg = err?.message || String(err);
        postToWebview({
          type: 'STATUS_TOAST',
          payload: { message: errMsg, level: 'error' },
        });
      }
    });
    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview);
  }

  private buildWebviewHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this.context.extensionPath, 'dist', 'webview.js'))
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this.context.extensionPath, 'dist', 'webview.css'))
    );
    const nonce = crypto.randomBytes(16).toString('base64');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>Trial Dataset Viewer</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
