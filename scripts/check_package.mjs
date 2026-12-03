import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const vsce = resolve(root, 'node_modules/@vscode/vsce/vsce');
const result = spawnSync(process.execPath, [vsce, 'ls', '--no-dependencies', '--readme-path', 'README.extension.md'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
});
if (result.error) throw result.error;
if (result.status !== 0) {
  throw new Error(result.stderr || `vsce ls failed with exit code ${result.status}`);
}

const files = result.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('npm '));

const forbidden = [
  /^test(?:\/|$)/,
  /^scripts(?:\/|$)/,
  /^src(?:\/|$)/,
  /^wasm(?:\/|$)/,
  /^\.github(?:\/|$)/,
  /^release(?:\/|$)/,
  /^README\.md$/,
  /^\.gitignore$/,
  /^\.vscodeignore$/,
  /^package-lock\.json$/,
  /^\.scratch-sas-mlf(?:\/|$)/,
  /^\.wasm-tools(?:\/|$)/,
  /^node_modules(?:\/|$)/,
  /^tmp[^/]*(?:\/|$)/,
  /(?:^|\/)__pycache__(?:\/|$)/,
  /\.pyc$/,
  /\.map$/,
  /\.vsix$/,
];
const violations = files.filter((file) => forbidden.some((pattern) => pattern.test(file)));
if (violations.length) {
  throw new Error(`Forbidden files would be packaged:\n${violations.join('\n')}`);
}

const required = [
  'package.json',
  'README.extension.md',
  'LICENSE',
  'icon.png',
  'dist/extension.js',
  'dist/webview.js',
  'dist/webview.css',
  'dist/readstatWorker.cjs',
  'dist/readstat/readstat.cjs',
  'dist/readstat/readstat.wasm',
  'dist/readstat/scan-missing.cjs',
  'dist/readstat/READSTAT-LICENSE.txt',
  'python/sas_worker.py',
  'python/dataset_json.py',
  'python/session_common.py',
  'python/rds_dataset.py',
  'python/rds_worker.R',
];
const missing = required.filter((file) => !files.includes(file));
if (missing.length) {
  throw new Error(`Required runtime files are missing from the package:\n${missing.join('\n')}`);
}

console.log(`[package] ${files.length} files selected`);
console.log('[package] forbidden development/test paths absent');
