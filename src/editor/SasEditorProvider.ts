import * as vscode from 'vscode';
import * as path from 'path';
import * as crypto from 'crypto';
import { appendFile, writeFile } from 'node:fs/promises';
import { PyDuckDaemonClient } from '../engines/PyDuckDaemonClient';
import { buildLoadSnippet } from './loadSnippet';
import { transpileSasWhereToSql } from '../engines/sasWhereTranspiler';
import { retryHotReload } from './hotReloadHelper';
import {
  ExtToWebviewMessage,
  HeaderDisplayMode,
  isViewerTheme,
  SasDatasetMetadata,
  SidebarVisibilityMode,
  ViewerInitialConfig,
  WebviewToExtMessage,
} from '../protocol/messages';

function currentTheme() {
  const value = vscode.workspace.getConfiguration('sasdatasetsViewer').get('theme');
  return isViewerTheme(value) ? value : 'auto';
}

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
  private readonly sessions = new Set<ActiveEditorSession>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly daemon: PyDuckDaemonClient
  ) {}

  public getActiveSession(): ActiveEditorSession | null {
    const sessions = [...this.sessions].reverse();
    return sessions.find(({ panel }) => panel.active)
      ?? sessions.find(({ panel }) => panel.visible)
      ?? sessions[0]
      ?? null;
  }

  public async attachCatalog(session: ActiveEditorSession, catalogPath?: string) {
    if (!session.metadata || session.metadata.browseOnly) {
      throw new Error('当前数据集尚未加载，或其格式/引擎不支持挂载 SAS 格式目录。');
    }
    if (!catalogPath) {
      const picked = await vscode.window.showOpenDialog({
        title: '选择 SAS Format Catalog 或 CNTLOUT CSV',
        defaultUri: vscode.Uri.file(path.dirname(session.document.uri.fsPath)),
        canSelectMany: false,
        filters: { 'SAS Format Catalog': ['sas7bcat', 'SAS7BCAT'], 'CNTLOUT CSV': ['csv'] },
      });
      if (!picked?.[0]) return;
      catalogPath = picked[0].fsPath;
    }
    const result = await this.daemon.attachCatalog(session.document.sessionId, catalogPath);
    session.metadata = {
      ...session.metadata,
      detectedCatalogPath: result.catalogPath,
      catalogFormats: result.catalogFormats,
      catalogWarnings: result.catalogWarnings,
    };
    void session.panel.webview.postMessage({ type: 'CATALOG_ATTACHED', payload: result });
    return result;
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
    this.sessions.add(sessionEntry);

    webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.sessions.delete(sessionEntry);
        this.sessions.add(sessionEntry);
      }
    });

    const postToWebview = (msg: ExtToWebviewMessage) => {
      void webviewPanel.webview.postMessage(msg);
    };
    const syncTheme = () => postToWebview({ type: 'THEME_CHANGED', payload: { theme: currentTheme() } });
    const themeListener = vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('sasdatasetsViewer.theme')) syncTheme();
    });

    const getViewerConfig = (): ViewerInitialConfig => {
      const cfg = vscode.workspace.getConfiguration('sasdatasetsViewer');
      const configuredPageSize = cfg.get<number>('pageSize', 500);
      return {
        canvasProbe: Boolean(probeTarget),
        headerDisplayMode: cfg.get<HeaderDisplayMode>('headerDisplayMode', 'name-label-format'),
        defaultColumnsSidebarMode: cfg.get<SidebarVisibilityMode>(
          'defaultColumnsSidebarMode',
          'auto'
        ),
        autoPinKeyColumns: cfg.get<string[]>('autoPinKeyColumns', ['STUDYID', 'USUBJID']),
        sasSortNullsFirst: cfg.get<boolean>('sasSortNullsFirst', true),
        pageSize: Number.isFinite(configuredPageSize)
          ? Math.max(1, Math.min(1000, Math.trunc(configuredPageSize) || 500))
          : 500,
      };
    };

    // 监听磁盘文件重生成（Zero-Lock 热重载：SAS / R 重新导出同名文件后原地无感刷新）
    const folderUri = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folderUri, path.basename(document.uri.fsPath))
    );
    let reloadTimer: NodeJS.Timeout | null = null;
    const triggerHotReload = () => {
      if (!sessionEntry.metadata) return;
      if (reloadTimer) {
        clearTimeout(reloadTimer);
      }
      reloadTimer = setTimeout(async () => {
        if (disposed) return;
        await retryHotReload(
          async () => {
            const updatedMeta = await this.daemon.reloadDataset(document.sessionId);
            if (disposed) return;
            sessionEntry.metadata = updatedMeta;
            postToWebview({ type: 'DATASET_RELOADED', payload: { metadata: updatedMeta } });
          },
          (message, level) => {
            if (!disposed) {
              postToWebview({ type: 'STATUS_TOAST', payload: { message, level } });
            }
          }
        );
      }, 450);
    };
    watcher.onDidChange(triggerHotReload);
    watcher.onDidCreate(triggerHotReload);

    webviewPanel.onDidDispose(() => {
      themeListener.dispose();
      watcher.dispose();
      if (reloadTimer) {
        clearTimeout(reloadTimer);
      }
      this.sessions.delete(sessionEntry);
    });

    let opening: Promise<SasDatasetMetadata | null> | undefined;
    let cancelled = false;
    let rdsApproved = false;
    let disposed = false;
    let cancelledBeforeVersion = 0; // suppress ROWS_RESULT/QUERY_ERROR for requests older than this version
    webviewPanel.onDidDispose(() => { disposed = true; });
    const open = async () => {
      if (!rdsApproved && /\.rds$/i.test(document.uri.fsPath)) {
        const stat = await vscode.workspace.fs.stat(document.uri);
        if (stat.size >= 256 * 1024 * 1024) {
          const choice = await vscode.window.showWarningMessage(
            `该 RDS 文件大小为 ${(stat.size / (1024 * 1024)).toFixed(0)} MB。R 会先将完整对象恢复到内存，随后扩展还会建立一份内存查询表；实际峰值占用可能远大于文件大小。仍要继续预览吗？`,
            { modal: true }, '继续预览'
          );
          if (choice !== '继续预览') {
            cancelled = true;
            return null;
          }
        }
        rdsApproved = true;
      }
      if (disposed) return null;
      const autoDetectCat = vscode.workspace.getConfiguration('sasdatasetsViewer')
        .get<boolean>('autoDetectFormatCatalog', true);
      const meta = await this.daemon.openDataset(document.sessionId, document.uri.fsPath, undefined, autoDetectCat);
      if (disposed) {
        await this.daemon.closeSession(document.sessionId);
        return null;
      }
      sessionEntry.metadata = meta;
      return meta;
    };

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
          case 'SET_THEME': {
            if (!isViewerTheme(msg.payload.theme)) throw new Error('不支持的查看器主题');
            const cfg = vscode.workspace.getConfiguration('sasdatasetsViewer');
            const target = cfg.inspect('theme')?.workspaceValue !== undefined
              ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            try {
              await cfg.update('theme', msg.payload.theme, target);
            } catch (error) {
              syncTheme();
              throw error;
            }
            break;
          }
          case 'READY': {
            syncTheme();
            let meta: SasDatasetMetadata | null;
            if (cancelled) {
              meta = null;
            } else if (opening) {
              const pending = opening;
              try {
                meta = await pending;
              } finally {
                if (opening === pending) opening = undefined;
              }
            } else if (this.daemon.hasOpenSession(document.sessionId) && sessionEntry.metadata) {
              meta = sessionEntry.metadata;
            } else {
              try {
                meta = await (opening = open());
              } finally {
                opening = undefined;
              }
            }
            if (disposed) break;
            if (!meta) {
              postToWebview({ type: 'INIT_ERROR', payload: { message: '已取消打开大型 RDS 文件。', cancelled: true } });
              break;
            }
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
              const reqVersion = Number((req.requestId ?? '').split(':')[0]);
              if (reqVersion >= cancelledBeforeVersion) {
                postToWebview({
                  type: 'ROWS_RESULT',
                  payload: {
                    requestId: req.requestId,
                    ...res,
                    transpiledSqlWhere: whereSql || undefined,
                  },
                });
              }
            } catch (queryErr: any) {
              const reqVersion = Number((req.requestId ?? '').split(':')[0]);
              if (reqVersion >= cancelledBeforeVersion) {
                postToWebview({
                  type: 'QUERY_ERROR',
                  payload: {
                    requestId: req.requestId,
                    message: queryErr?.message || String(queryErr),
                    transpiledSql: whereSql || undefined,
                  },
                });
              }
            }
            break;
          }

          case 'CANCEL_PENDING': {
            cancelledBeforeVersion = msg.payload.queryVersion;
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
            if (disposed) break;
            sessionEntry.metadata = newMeta;
            postToWebview({ type: 'DATASET_RELOADED', payload: { metadata: newMeta } });
            postToWebview({
              type: 'STATUS_TOAST',
              payload: {
                message: `字符编码已切换为 ${msg.payload.encoding === 'auto' ? `自动 (${newMeta.encoding})` : msg.payload.encoding}`,
                level: 'info',
              },
            });
            break;
          }

          case 'ATTACH_CATALOG': {
            const catRes = await this.attachCatalog(sessionEntry, msg.payload.catalogPath);
            if (!catRes) break;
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
                  : fmt === 'xlsx'
                    ? { 'Excel Workbook': ['xlsx'] }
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
            const snippet = buildLoadSnippet(document.uri.fsPath, sessionEntry.metadata?.datasetName, msg.payload.lang);
            if (!snippet) throw new Error('当前数据集格式不支持复制该语言的读取代码。');
            await vscode.env.clipboard.writeText(snippet);
            postToWebview({
              type: 'STATUS_TOAST',
              payload: {
                message: `已复制 ${msg.payload.lang === 'r' ? 'R' : 'Python'} 读取代码至剪贴板`,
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
        if (msg.type === 'READY') {
          if (!disposed) postToWebview({ type: 'INIT_ERROR', payload: { message: errMsg } });
          return;
        }
        postToWebview({
          type: 'STATUS_TOAST',
          payload: { message: errMsg, level: 'error' },
        });
      }
    });
    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview);
    // Overlap file opening with Webview startup. READY consumes the same promise,
    // including early failures, and can retry. Keep the RDS approval flow on READY.
    if (!/\.rds$/i.test(document.uri.fsPath)) {
      opening = Promise.resolve().then(open);
      void opening.catch(() => {});
    }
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
<body data-viewer-theme="${currentTheme()}">
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
