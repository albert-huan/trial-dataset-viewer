import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_RUNTIME_TARGETS,
  runtimeRequiredFilesForTarget,
  runtimeTargetsForTarget,
  writeTargetIgnoreFile,
} from './package_support.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const target = process.argv.slice(2).find((arg) => !arg.startsWith('-')) || 'universal';
const allowedTargets = new Set(['universal', ...ALL_RUNTIME_TARGETS]);
if (!allowedTargets.has(target)) {
  throw new Error(`Unsupported VSIX target: ${target}`);
}
const ignoreFile = writeTargetIgnoreFile(root, target);
const vsce = resolve(root, 'node_modules/@vscode/vsce/vsce');
const result = spawnSync(process.execPath, [vsce, 'ls', '--no-dependencies', '--readme-path', 'README.extension.md', '--ignoreFile', ignoreFile], {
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
  'python/xlsx_export.py',
];
const bundledRuntimeRequired = runtimeRequiredFilesForTarget(target);
required.push(...bundledRuntimeRequired);
const missing = required.filter((file) => !files.includes(file));
if (missing.length) {
  throw new Error(`Required runtime files are missing from the package:\n${missing.join('\n')}`);
}

const allowedRuntimeTargets = new Set(runtimeTargetsForTarget(target));
const unexpectedRuntimeFiles = files.filter((file) => {
  const match = /^runtime\/([^/]+)\//.exec(file);
  return Boolean(match) && !allowedRuntimeTargets.has(match[1]);
});
if (unexpectedRuntimeFiles.length) {
  throw new Error(`Unexpected runtime files would be packaged for ${target}:\n${unexpectedRuntimeFiles.slice(0, 20).join('\n')}`);
}

console.log(`[package] ${files.length} files selected for ${target}`);
console.log('[package] forbidden development/test paths absent');
