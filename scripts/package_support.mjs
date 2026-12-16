import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const WINDOWS_SITE_PACKAGES = 'Lib/site-packages';
const POSIX_SITE_PACKAGES = 'lib/python3.12/site-packages';

const windowsRuntimeRequiredFiles = (target) => [
  `runtime/${target}/python.exe`,
  `runtime/${target}/RUNTIME-INFO.json`,
  `runtime/${target}/vcruntime140.dll`,
  `runtime/${target}/${WINDOWS_SITE_PACKAGES}/pyreadstat/__init__.py`,
  `runtime/${target}/${WINDOWS_SITE_PACKAGES}/duckdb/__init__.py`,
  `runtime/${target}/${WINDOWS_SITE_PACKAGES}/pandas/__init__.py`,
];

const posixRuntimeRequiredFiles = (target) => [
  `runtime/${target}/bin/python3`,
  `runtime/${target}/RUNTIME-INFO.json`,
  `runtime/${target}/${POSIX_SITE_PACKAGES}/pyreadstat/__init__.py`,
  `runtime/${target}/${POSIX_SITE_PACKAGES}/duckdb/__init__.py`,
  `runtime/${target}/${POSIX_SITE_PACKAGES}/pandas/__init__.py`,
];

export const RUNTIME_REQUIRED_FILES = {
  'win32-x64': windowsRuntimeRequiredFiles('win32-x64'),
  'win32-arm64': windowsRuntimeRequiredFiles('win32-arm64'),
  'linux-x64': posixRuntimeRequiredFiles('linux-x64'),
  'linux-arm64': posixRuntimeRequiredFiles('linux-arm64'),
  'darwin-x64': posixRuntimeRequiredFiles('darwin-x64'),
  'darwin-arm64': posixRuntimeRequiredFiles('darwin-arm64'),
};

export const ALL_RUNTIME_TARGETS = Object.keys(RUNTIME_REQUIRED_FILES);

export function runtimeTargetsForTarget(target) {
  if (target === 'universal') {
    return ALL_RUNTIME_TARGETS;
  }
  return RUNTIME_REQUIRED_FILES[target] ? [target] : [];
}

export function runtimeRequiredFilesForTarget(target) {
  return runtimeTargetsForTarget(target).flatMap((runtimeTarget) => RUNTIME_REQUIRED_FILES[runtimeTarget] ?? []);
}

export function writeTargetIgnoreFile(root, target) {
  const base = readFileSync(resolve(root, '.vscodeignore'), 'utf8').replace(/\s+$/, '');
  const runtimeLines = runtimeTargetsForTarget(target).map((runtimeTarget) => `!runtime/${runtimeTarget}/**`);
  const ignoreDir = resolve(root, 'release', '.ignore');
  mkdirSync(ignoreDir, { recursive: true });
  const ignoreFile = resolve(ignoreDir, `${target}.ignore`);
  writeFileSync(ignoreFile, [base, ...runtimeLines, ''].join('\n'));
  return ignoreFile;
}
