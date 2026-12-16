import { spawn } from 'node:child_process';
import * as readline from 'node:readline';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const targets = new Set(['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64']);
const target = `${process.platform}-${process.arch}`;
if (!targets.has(target)) throw new Error(`No bundled runtime configured for ${target}`);
const python = process.platform === 'win32'
  ? path.join(root, 'runtime', target, 'python.exe')
  : path.join(root, 'runtime', target, 'bin', 'python3');
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:PYTHONHOME|PYTHONPATH|PYTHONSTARTUP|PYTHONUSERBASE|PYTHONPLATLIBDIR|PYTHONNOUSERSITE|PYTHONDONTWRITEBYTECODE|VIRTUAL_ENV|CONDA_PREFIX)$/i.test(key)) delete env[key];
}
env.PYTHONNOUSERSITE = '1';
env.PYTHONDONTWRITEBYTECODE = '1';
env.PYTHONIOENCODING = 'utf-8';
env.PYTHONUTF8 = '1';
env.SAS_VIEWER_NODE = process.execPath;
const workerScript = path.join(root, 'python', 'sas_worker.py');
const child = spawn(python, ['-B', '-u', workerScript], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
  env,
});
const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
let stderr = '';
child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

const result = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => {
    child.kill();
    reject(new Error(`Bundled ${target} worker did not respond within 30 seconds. ${stderr}`));
  }, 30_000);
  child.once('error', error => { clearTimeout(timeout); reject(error); });
  child.once('exit', (code, signal) => {
    clearTimeout(timeout);
    reject(new Error(`Bundled ${target} worker exited before replying (code=${code}, signal=${signal}). ${stderr}`));
  });
  lines.once('line', line => {
    clearTimeout(timeout);
    try {
      const message = JSON.parse(line);
      if (message.id !== 1 || message.error || message.result?.ok !== true ||
          !message.result.duckdb || !message.result.pyreadstat) {
        throw new Error(`Unexpected worker ping response: ${line}. ${stderr}`);
      }
      resolve(message.result);
    } catch (error) {
      reject(error);
    }
  });
  child.stdin.end(`${JSON.stringify({ id: 1, method: 'ping', params: {} })}\n`);
});
child.kill();
console.log(JSON.stringify({ target, python, duckdb: result.duckdb, pyreadstat: result.pyreadstat }));
