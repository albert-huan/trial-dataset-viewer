/**
 * Measure the real Python-worker -> Node IPC path for wide SAS pages.
 *
 * The benchmark deliberately keeps the existing newline-delimited JSON
 * protocol unchanged.  It reports the worker's own query time alongside the
 * Node round-trip, wire size, and JSON.parse cost so an Arrow decision can be
 * based on evidence.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const python = process.env.SAS_BENCH_PYTHON || 'python';
const columns = Number(process.env.SAS_BENCH_COLUMNS || 50);
const samples = Number(process.env.SAS_BENCH_SAMPLES || 12);
if (!Number.isInteger(columns) || columns < 3 || columns > 50 || !Number.isInteger(samples) || samples < 1) {
  throw new Error('Expected SAS_BENCH_COLUMNS in 3..50 and SAS_BENCH_SAMPLES to be a positive integer');
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
}

function summary(values) {
  return {
    firstMs: Number(values[0].toFixed(2)),
    p50Ms: Number(percentile(values, 0.5).toFixed(2)),
    p95Ms: Number(percentile(values, 0.95).toFixed(2)),
    meanMs: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)),
  };
}

function runPython(args) {
  const result = spawnSync(python, args, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Python command failed with exit code ${result.status}`);
  }
}

function startWorker() {
  const child = spawn(python, ['-u', join(root, 'python', 'sas_worker.py')], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
  });
  child.stderr.setEncoding('utf8');
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let nextId = 1;
  const pending = new Map();
  let closed = false;

  child.on('exit', (code, signal) => {
    closed = true;
    const error = new Error(`worker exited (code=${code}, signal=${signal})${stderr ? `: ${stderr}` : ''}`);
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  });

  rl.on('line', (line) => {
    const receivedAt = performance.now();
    if (!line.trim()) return;
    const parseStarted = performance.now();
    const message = JSON.parse(line);
    const parseMs = performance.now() - parseStarted;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(entry.id);
    entry.resolve({
      message,
      roundTripMs: parseStarted + parseMs - entry.startedAt,
      responseBytes: Buffer.byteLength(line, 'utf8'),
      lineMs: receivedAt - entry.startedAt,
      parseMs,
    });
  });

  async function rpc(method, params) {
    if (closed) throw new Error('worker is closed');
    const id = nextId++;
    const payload = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise((resolveRpc, rejectRpc) => {
      pending.set(id, { id, startedAt: performance.now(), resolve: resolveRpc, reject: rejectRpc });
      child.stdin.write(payload, 'utf8', (error) => {
        if (error) {
          pending.delete(id);
          rejectRpc(error);
        }
      });
    });
  }

  async function close() {
    if (closed) return;
    try { await rpc('close', { sessionId: 'ipc-benchmark' }); } catch {}
    child.stdin.end();
    rl.close();
  }

  return { rpc, close };
}

const temp = mkdtempSync(join(tmpdir(), 'sas-viewer-ipc-'));
const dataset = join(temp, `wide-${columns}.xpt`);
let worker = null;

try {
  runPython(['-m', 'scripts.benchmark_million', '--columns', String(columns), '--generate', dataset]);
  worker = startWorker();
  const open = await worker.rpc('open', {
    sessionId: 'ipc-benchmark',
    filePath: dataset,
    autoDetectCatalog: false,
  });
  if (open.message.error) throw new Error(open.message.error.message);
  const metadata = open.message.result;
  const allColumns = metadata.variables.map(({ name }) => name);
  if (metadata.rowCount !== 1_000_000 || allColumns.length !== columns) {
    throw new Error('Generated data does not match the benchmark dimensions');
  }

  const cases = [
    { name: '500x2', limit: 500, columns: ['ID', 'VALUE'] },
    { name: `500x${columns}`, limit: 500, columns: allColumns },
    { name: `5000x${columns}`, limit: 5000, columns: allColumns },
    { name: `filtered-sorted-500x${columns}`, limit: 500, offset: 100, columns: allColumns, whereSql: '"GROUP" = 3', orderBy: [{ column: 'VALUE', direction: 'DESC' }] },
  ];
  const results = {};

  for (const testCase of cases) {
    const roundTrips = [];
    const lineWaits = [];
    const parseTimes = [];
    const workerTimes = [];
    const responseBytes = [];
    for (let i = 0; i < samples; i += 1) {
      const result = await worker.rpc('query_rows', {
        sessionId: 'ipc-benchmark',
        offset: testCase.offset || 0,
        limit: testCase.limit,
        columns: testCase.columns,
        whereSql: testCase.whereSql,
        orderBy: testCase.orderBy,
        nullsFirstAsc: true,
      });
      if (result.message.error) throw new Error(result.message.error.message);
      const payload = result.message.result;
      if (payload.rows.length !== testCase.limit || payload.rawRows.length !== testCase.limit
          || Object.keys(payload.rows[0]).length !== testCase.columns.length + 1
          || !Number.isFinite(payload.executionTimeMs)) {
        throw new Error(`Unexpected query result for ${testCase.name}`);
      }
      roundTrips.push(result.roundTripMs);
      lineWaits.push(result.lineMs);
      parseTimes.push(result.parseMs);
      workerTimes.push(payload.executionTimeMs);
      responseBytes.push(result.responseBytes);
    }
    results[testCase.name] = {
      rows: testCase.limit,
      columns: testCase.columns.length,
      responseBytes: Math.round(responseBytes.reduce((a, b) => a + b, 0) / responseBytes.length),
      workerQueryMs: summary(workerTimes),
      nodeRoundTripMs: summary(roundTrips),
      lineWaitMs: summary(lineWaits),
      nodeJsonParseMs: summary(parseTimes),
      estimatedOutsideWorkerMs: summary(roundTrips.map((value, i) => value - workerTimes[i])),
    };
  }
  console.log(JSON.stringify({
    rows: 1_000_000,
    columns,
    fileBytes: statSync(dataset).size,
    samples,
    protocol: 'newline-delimited JSON over stdin/stdout',
    note: 'Round trip ends after Node JSON.parse. The difference from worker query time combines Python JSON serialization, pipe I/O, Node line delivery and parsing, and scheduling. Dataset generation, opening, and VS Code Webview are excluded.',
    cases: results,
  }, null, 2));
} finally {
  if (worker) await worker.close();
  rmSync(dataset, { force: true });
  rmdirSync(temp);
}
