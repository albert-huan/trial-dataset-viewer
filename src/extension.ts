import * as vscode from 'vscode';
import { PyDuckDaemonClient } from './engines/PyDuckDaemonClient';
import { SasEditorProvider } from './editor/SasEditorProvider';
import { buildLoadSnippet, loadSnippetOptions } from './editor/loadSnippet';

export function activate(context: vscode.ExtensionContext): void {
  const daemon = new PyDuckDaemonClient(context.extensionPath);
  const provider = new SasEditorProvider(context, daemon);

  context.subscriptions.push(
    daemon,
    vscode.window.registerCustomEditorProvider(SasEditorProvider.viewType, provider, {
      supportsMultipleEditorsPerDocument: false,
      // 禁用全局隐藏保活，由前端 vscode.setState 保存轻量视口状态，防止同时打开 20 个大表撑爆内存
      webviewOptions: {
        retainContextWhenHidden: false,
      },
    }),
    vscode.window.registerCustomEditorProvider(SasEditorProvider.datasetJsonViewType, provider, {
      supportsMultipleEditorsPerDocument: false,
      webviewOptions: {
        retainContextWhenHidden: false,
      },
    }),
    vscode.window.registerCustomEditorProvider(SasEditorProvider.rdsViewType, provider, {
      supportsMultipleEditorsPerDocument: false,
      webviewOptions: {
        retainContextWhenHidden: false,
      },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('trialDatasetWorkbench.openDatasetJson', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target || !/\.(json|ndjson)$/i.test(target.fsPath)) {
        vscode.window.showInformationMessage('请选择 .json 或 .ndjson 文件，再使用 Trial Dataset Viewer 打开。');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, SasEditorProvider.datasetJsonViewType);
    }),

    vscode.commands.registerCommand('trialDatasetWorkbench.openRds', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target || !/\.rds$/i.test(target.fsPath)) {
        vscode.window.showInformationMessage('请选择 .rds 文件，再使用 Trial Dataset Viewer 打开。');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, SasEditorProvider.rdsViewType);
    }),

    vscode.commands.registerCommand('sasdatasetsViewer.reloadDataset', async () => {
      const active = provider.getActiveSession();
      if (!active) {
        vscode.window.showInformationMessage('当前没有活动的 Trial Dataset Viewer 窗口。');
        return;
      }
      try {
        if (!daemon.hasOpenSession(active.document.sessionId)) throw new Error('当前数据集未加载，请重新打开后再试。');
        const meta = await daemon.reloadDataset(active.document.sessionId);
        active.metadata = meta;
        void active.panel.webview.postMessage({ type: 'DATASET_RELOADED', payload: { metadata: meta } });
      } catch (error) {
        void vscode.window.showErrorMessage(`重新加载失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }),

    vscode.commands.registerCommand('sasdatasetsViewer.exportCsv', async () => {
      const active = provider.getActiveSession();
      if (active) {
        void active.panel.webview.postMessage({
          type: 'STATUS_TOAST',
          payload: { message: '请在查看器右上角点击 [导出 -> CSV] 以携带当前筛选与列勾选状态', level: 'info' },
        });
      }
    }),

    vscode.commands.registerCommand('sasdatasetsViewer.exportParquet', async () => {
      const active = provider.getActiveSession();
      if (active) {
        void active.panel.webview.postMessage({
          type: 'STATUS_TOAST',
          payload: { message: '请在查看器右上角点击 [导出 -> Parquet] 以携带当前筛选与列勾选状态', level: 'info' },
        });
      }
    }),

    vscode.commands.registerCommand('sasdatasetsViewer.attachCatalog', async () => {
      const active = provider.getActiveSession();
      if (!active) {
        return;
      }
      try {
        await provider.attachCatalog(active);
      } catch (error) {
        void vscode.window.showErrorMessage(`挂载格式目录失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }),

    vscode.commands.registerCommand('sasdatasetsViewer.copyLoadSnippet', async () => {
      const active = provider.getActiveSession();
      if (!active) {
        return;
      }
      const filePath = active.document.uri.fsPath;
      const pick = await vscode.window.showQuickPick(
        loadSnippetOptions(filePath),
        { placeHolder: '选择要复制的数据集读取代码语言' }
      );
      if (pick) {
        const code = buildLoadSnippet(filePath, active.metadata?.datasetName, pick.lang);
        if (code) {
          await vscode.env.clipboard.writeText(code);
          vscode.window.showInformationMessage('读取代码已复制至剪贴板。');
        }
      }
    })
  );
}

export function deactivate(): void {
  // PyDuckDaemonClient is disposed automatically via context.subscriptions
}
