import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync(resolve(root, 'test/golden_manifest.json'), 'utf8'));

for (const category of manifest.categories) {
  for (const fixture of category.fixtures) {
    const path = resolve(root, fixture);
    try {
      readFileSync(path);
    } catch (error) {
      throw new Error(`Golden fixture is unreadable: ${fixture}`, { cause: error });
    }
  }
}

const npm = process.platform === 'win32'
  ? { command: process.execPath, prefix: [resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] }
  : { command: 'npm', prefix: [] };
const python = process.platform === 'win32' ? 'python' : 'python3';
const commands = [
  { label: 'TypeScript typecheck', command: npm.command, args: [...npm.prefix, 'run', 'typecheck'] },
  { label: 'Node engine golden tests', command: npm.command, args: [...npm.prefix, 'test'] },
  {
    label: 'Python worker golden tests',
    command: python,
    args: ['-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_sas_worker.py', '-v'],
  },
  {
    label: 'Dataset-JSON v1.1 reader tests',
    command: python,
    args: ['-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_dataset_json.py', '-v'],
  },
  {
    label: 'RDS preview adapter and real R Worker tests',
    command: python,
    args: ['-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_rds_*.py', '-v'],
  },
  { label: 'VSIX package boundary check', command: npm.command, args: [...npm.prefix, 'run', 'package:check'] },
];

for (const step of commands) {
  console.log(`\n[golden] ${step.label}`);
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${step.label} failed with exit code ${result.status}`);
  }
}

console.log(`\n[golden] ${manifest.categories.length} categories covered`);
