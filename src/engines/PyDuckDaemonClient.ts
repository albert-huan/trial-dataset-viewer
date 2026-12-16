import { spawn, ChildProcessWithoutNullStreams, execFile } from 'child_process';
import * as readline from 'readline';
import * as path from 'path';
import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';
import { ReadStatWorkerClient } from './ReadStatWorkerClient';
import {
  createPythonWorkerEnv,
  ensurePythonExecutable,
  getBundledPythonExecutable,
  isBundledPythonExecutable,
} from './pythonRuntime';
import {
  ColumnDistinctResult,
  ColumnProfileResult,
  DataQueryResult,
  FormatCatalogMap,
  SasDatasetMetadata,
  SortSpec,
} from '../protocol/messages';

interface PendingRequest {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PyDuckDaemonClient implements vscode.Disposable {
  private wasmSessions = new Map<string, ReadStatWorkerClient>();
  private pythonSessions = new Set<string>();
  private reloadQueues = new Map<string, Promise<void>>();
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private startPromise: Promise<void> | null = null;
  private disposed = false;
  private readonly outputChannel: vscode.OutputChannel;

  constructor(private readonly extensionPath: string) {
    this.outputChannel = vscode.window.createOutputChannel('Trial Dataset Viewer');
  }

  private async resolvePythonExecutable(): Promise<string> {
    const cfgPath = vscode.workspace
      .getConfiguration('sasdatasetsViewer')
      .get<string>('pythonPath', '')
      .trim();
    if (cfgPath) {
      return cfgPath;
    }

    // 优先使用随扩展打包的独立 Python 运行时（离线、不依赖系统 Python）
    const bundledPath = getBundledPythonExecutable(this.extensionPath);
    if (bundledPath) {
      ensurePythonExecutable(bundledPath);
      if (await this.checkPythonDeps(bundledPath, true)) {
        this.outputChannel.appendLine(`[Python Probe] Using bundled runtime: ${bundledPath}`);
        return bundledPath;
      }
      this.outputChannel.appendLine(`[Python Probe] Bundled runtime is not usable: ${bundledPath}`);
    }

    // 尝试从 VS Code 官方 Python 扩展读取激活解释器（支持 Windows Conda/venv 与 Linux Remote-SSH）
    try {
      const pyExt = vscode.extensions.getExtension('ms-python.python');
      if (pyExt) {
        if (!pyExt.isActive) {
          await pyExt.activate();
        }
        const api: any = pyExt.exports;
        const envPath =
          api?.environments?.getActiveEnvironmentPath?.()?.path ||
          api?.settings?.getExecutionDetails?.()?.execCommand?.[0];
        if (envPath && await this.checkPythonDeps(envPath)) {
          return envPath;
        }
      }
    } catch (err) {
      this.outputChannel.appendLine(`[Python Probe] ms-python lookup skipped: ${String(err)}`);
    }

    // 探测系统 PATH 中的 python3 / python
    const candidates = process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'];
    for (const cmd of candidates) {
      if (await this.checkPythonDeps(cmd)) {
        return cmd;
      }
    }

    throw new Error(
      '未找到安装有 pyreadstat 与 duckdb 的 Python 环境。请执行 `pip install pyreadstat duckdb pandas`、使用包含内置运行时的 win32-x64 安装包，或在设置 `sasdatasetsViewer.pythonPath` 中指定解释器路径。'
    );
  }

  private checkPythonDeps(cmd: string, bundled = false): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(
        cmd,
        ['-B', '-c', 'import pyreadstat, duckdb, pandas; print("OK")'],
        {
          timeout: bundled ? 15000 : 6000,
          windowsHide: true,
          ...(bundled
            ? { env: createPythonWorkerEnv(process.env, { bundled: true, execPath: process.execPath }) }
            : {}),
        },
        (err, stdout) => {
          resolve(!err && stdout.includes('OK'));
        }
      );
    });
  }

  private async ensureStarted(): Promise<void> {
    if (this.disposed) throw new Error('SAS 引擎已关闭');
    if (this.startPromise) {
      return this.startPromise;
    }
    if (this.proc && !this.proc.killed) return;

    this.startPromise = (async () => {
      const pyBin = await this.resolvePythonExecutable();
      if (this.disposed) throw new Error('SAS 引擎已关闭');
      const workerScript = path.join(this.extensionPath, 'python', 'sas_worker.py');
      const usingBundled = isBundledPythonExecutable(this.extensionPath, pyBin);
      this.outputChannel.appendLine(`[Engine] Starting worker with ${usingBundled ? 'bundled ' : ''}Python: ${pyBin}`);

      const child = spawn(pyBin, ['-B', '-u', workerScript], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: createPythonWorkerEnv(process.env, { bundled: usingBundled, execPath: process.execPath }),
      });

      this.proc = child;
      this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

      this.rl.on('line', (line) => {
        if (!line.trim()) {
          return;
        }
        try {
          const msg = JSON.parse(line);
          const req = this.pending.get(msg.id);
          if (!req) {
            return;
          }
          this.pending.delete(msg.id);
          clearTimeout(req.timer);
          if (msg.error) {
            req.reject(new Error(msg.error.message || 'Unknown Python worker error'));
          } else {
            req.resolve(msg.result);
          }
        } catch (err) {
          this.outputChannel.appendLine(`[Engine Parse Error] ${String(err)} | Raw: ${line}`);
        }
      });

      child.stderr.on('data', (chunk) => {
        this.outputChannel.appendLine(`[Worker stderr] ${chunk.toString('utf8').trimEnd()}`);
      });

      child.on('error', error => this.failWorker(child, new Error(`Python 守护进程启动或运行失败 (${pyBin})：${error.message}`)));
      child.stdin.on('error', error => this.failWorker(child, error));
      child.on('exit', (code, signal) => this.failWorker(child, new Error(`SAS 解析守护进程意外退出 (code=${code}, signal=${signal})`)));

      try {
        await this.sendRpc('ping', {});
      } catch (error) {
        this.failWorker(child, error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    })();

    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private failWorker(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.proc !== child) return;
    this.proc = null;
    this.pythonSessions.clear();
    this.rl?.close();
    this.rl = null;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill();
    if (!this.disposed) this.outputChannel.appendLine(`[Engine] ${error.message}`);
  }

  hasOpenSession(sessionId: string): boolean {
    return this.wasmSessions.has(sessionId) || this.pythonSessions.has(sessionId);
  }

  private async sendRpc<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (method !== 'ping') {
      await this.ensureStarted();
    }
    const child = this.proc;
    if (!child || !child.stdin.writable) {
      throw new Error('SAS 引擎守护进程未就绪');
    }

    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params }) + '\n';

    return new Promise<T>((resolve, reject) => {
      // Requests share a serial worker; leave headroom for large dataset I/O.
      const timeoutMs = method === 'ping' ? 15_000 : 15 * 60_000;
      const timer = setTimeout(() => this.failWorker(child, new Error(`Python 守护进程响应超时 (${method})`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(payload, 'utf8', (err) => {
        if (err) this.failWorker(child, err);
      });
    });
  }

  async openDataset(
    sessionId: string,
    filePath: string,
    encoding?: string,
    autoDetectCatalog = true
  ): Promise<SasDatasetMetadata> {
    const started = performance.now();
    const withLoadTime = (metadata: SasDatasetMetadata): SasDatasetMetadata =>
      ({ ...metadata, loadTimeMs: performance.now() - started });
    const existing = this.wasmSessions.get(sessionId);
    if (existing) return withLoadTime(await existing.open(encoding));
    const datasetJson = /\.(?:json|ndjson)$/i.test(filePath);
    const rds = /\.rds$/i.test(filePath);
    if (!datasetJson && !rds && vscode.workspace.getConfiguration('sasdatasetsViewer', vscode.Uri.file(filePath)).get('engine', 'python' as string) === 'wasm') {
      const worker = new ReadStatWorkerClient(path.join(this.extensionPath, 'dist'), filePath);
      this.wasmSessions.set(sessionId, worker);
      try { return withLoadTime(await worker.open(encoding)); }
      catch (error) { await this.closeSession(sessionId); throw error; }
    }
    if (datasetJson) {
      this.outputChannel.appendLine('[Dataset-JSON] Using the Python + DuckDB reader; the selected SAS WASM engine does not parse JSON.');
    }
    if (rds) {
      this.outputChannel.appendLine('[RDS] Using the configured Rscript worker and DuckDB adapter; SAS engine selection does not apply.');
    }
    if (!this.proc) await this.ensureStarted();
    if (this.disposed) throw new Error('SAS 引擎已关闭');
    this.pythonSessions.add(sessionId);
    try {
      const metadata = await this.sendRpc<SasDatasetMetadata>('open', {
        sessionId,
        filePath,
        encoding,
        autoDetectCatalog,
        ...(rds ? {
          rscriptPath: vscode.workspace
            .getConfiguration('sasdatasetsViewer', vscode.Uri.file(filePath))
            .get<string>('rscriptPath', '')
            .trim(),
        } : {}),
      });
      return withLoadTime(metadata);
    } catch (error) {
      this.pythonSessions.delete(sessionId);
      throw error;
    }
  }

  async reloadDataset(sessionId: string, encoding?: string): Promise<SasDatasetMetadata> {
    const previous = this.reloadQueues.get(sessionId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      const started = performance.now();
      const worker = this.wasmSessions.get(sessionId);
      const metadata = worker
        ? await worker.open(encoding)
        : await this.sendRpc<SasDatasetMetadata>('reload', {
            sessionId,
            ...(encoding !== undefined ? { encoding } : {}),
          });
      return { ...metadata, loadTimeMs: performance.now() - started };
    });
    const queueEntry = run.then(() => undefined, () => undefined);
    this.reloadQueues.set(sessionId, queueEntry);
    try {
      return await run;
    } finally {
      if (this.reloadQueues.get(sessionId) === queueEntry) this.reloadQueues.delete(sessionId);
    }
  }

  async queryRows(params: {
    sessionId: string;
    offset: number;
    limit: number;
    columns?: string[];
    whereSql?: string;
    orderBy?: SortSpec[];
    nullsFirstAsc?: boolean;
  }): Promise<Omit<DataQueryResult, 'requestId'>> {
    const worker = this.wasmSessions.get(params.sessionId);
    if (worker) {
      if (params.whereSql || params.orderBy?.length) throw new Error('ReadStat WASM 仅支持原序浏览。');
      const { requestId: _id, ...page } = await worker.page({ requestId: '', offset: params.offset, limit: params.limit, columns: params.columns });
      return page;
    }
    return this.sendRpc<Omit<DataQueryResult, 'requestId'>>('query_rows', params);
  }

  async fetchDistinctValues(params: {
    sessionId: string;
    columnName: string;
    search?: string;
    whereSql?: string;
  }): Promise<ColumnDistinctResult> {
    this.requireAnalysis(params.sessionId);
    return this.sendRpc<ColumnDistinctResult>('distinct_values', params);
  }

  async profileColumn(params: {
    sessionId: string;
    columnName: string;
    whereSql?: string;
  }): Promise<ColumnProfileResult> {
    this.requireAnalysis(params.sessionId);
    return this.sendRpc<ColumnProfileResult>('profile_column', params);
  }

  async attachCatalog(
    sessionId: string,
    catalogPath: string
  ): Promise<{ catalogPath: string; catalogFormats: FormatCatalogMap; catalogWarnings?: string[] }> {
    this.requireAnalysis(sessionId);
    return this.sendRpc('attach_catalog', { sessionId, catalogPath });
  }

  async exportData(params: {
    sessionId: string;
    targetPath: string;
    format: 'csv' | 'parquet' | 'xlsx';
    nullsFirstAsc?: boolean;
    columns?: string[];
    whereSql?: string;
    orderBy?: SortSpec[];
  }): Promise<void> {
    this.requireAnalysis(params.sessionId);
    await this.sendRpc('export_data', params);
  }

  async closeSession(sessionId: string): Promise<void> {
    const worker = this.wasmSessions.get(sessionId);
    if (worker) {
      this.wasmSessions.delete(sessionId);
      await worker.dispose();
      return;
    }
    if (!this.pythonSessions.delete(sessionId) || !this.proc) {
      this.reloadQueues.delete(sessionId);
      return;
    }
    try {
      await this.sendRpc('close', { sessionId });
    } catch {
      // ignore on dispose
    }
  }

  private requireAnalysis(sessionId: string) {
    if (this.wasmSessions.has(sessionId)) throw new Error('此操作需要 Python + DuckDB，请切换引擎后重新打开。');
  }

  dispose(): void {
    this.disposed = true;
    for (const worker of this.wasmSessions.values()) void worker.dispose();
    this.wasmSessions.clear();
    if (this.proc) this.failWorker(this.proc, new Error('SAS 引擎已关闭'));
    this.outputChannel.dispose();
  }
}
