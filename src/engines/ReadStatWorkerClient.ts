import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import type { DataQueryRequest, DataQueryResult, SasDatasetMetadata } from '../protocol/messages';

export class ReadStatWorkerClient {
  private worker: Worker;
  private id = 0;
  private closed = false;
  private pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();

  constructor(dist: string, file: string) {
    this.worker = new Worker(join(dist, 'readstatWorker.cjs'), { workerData: { assets: join(dist, 'readstat'), file } });
    this.worker.on('message', (message) => {
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve(message.result);
    });
    this.worker.on('error', error => this.fail(error));
    this.worker.on('exit', code => this.fail(new Error(`ReadStat Worker 已退出 (${code})`)));
  }

  private fail(error: Error) {
    this.closed = true;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private send<T>(payload: object): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('ReadStat Worker 已关闭，请重新打开文件。'));
      const id = ++this.id;
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      try { this.worker.postMessage({ ...payload, id }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  open(encoding?: string) { return this.send<SasDatasetMetadata>({ kind: 'open', encoding }); }
  page(page: DataQueryRequest) { return this.send<DataQueryResult>({ kind: 'page', page }); }
  dispose() { this.fail(new Error('ReadStat 会话已关闭')); return this.worker.terminate(); }
}
