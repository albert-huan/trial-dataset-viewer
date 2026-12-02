import { parentPort, workerData } from 'node:worker_threads';
import { ReadStatWasmEngine } from './ReadStatWasmEngine';
import type { DataQueryRequest } from '../protocol/messages';

if (!parentPort) throw new Error('ReadStat must run in a worker thread');
const port = parentPort;
const engine = new ReadStatWasmEngine(workerData.assets);
let session: Awaited<ReturnType<ReadStatWasmEngine['open']>> | undefined;
let encoding: string | undefined;
let queue = Promise.resolve();
port.on('message', (msg: { id: number; kind: 'open' | 'page'; encoding?: string; page?: DataQueryRequest }) => {
  queue = queue.then(async () => {
    try {
      if (msg.kind === 'open') {
        const nextEncoding = msg.encoding ?? encoding;
        session = await engine.open(workerData.file, { encoding: nextEncoding });
        encoding = nextEncoding;
        port.postMessage({ id: msg.id, result: { ...session.metadata, browseOnly: true } });
      } else {
        if (!session || !msg.page) throw new Error('ReadStat session is not open');
        port.postMessage({ id: msg.id, result: await session.queryRows(msg.page) });
      }
    } catch (error) {
      port.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
