import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import * as path from 'node:path';

const BUNDLED_TARGETS = new Set([
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
  'darwin-x64',
  'darwin-arm64',
]);

export function bundledRuntimeTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const target = `${platform}-${arch}`;
  return BUNDLED_TARGETS.has(target) ? target : null;
}

export function getBundledPythonExecutable(
  extensionPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const target = bundledRuntimeTarget(platform, arch);
  if (!target) {
    return null;
  }
  const candidate = platform === 'win32'
    ? path.join(extensionPath, 'runtime', target, 'python.exe')
    : path.join(extensionPath, 'runtime', target, 'bin', 'python3');
  return existsSync(candidate) ? candidate : null;
}

export function ensurePythonExecutable(
  executablePath: string,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32') {
    return;
  }
  try {
    accessSync(executablePath, constants.X_OK);
  } catch {
    try {
      chmodSync(executablePath, 0o755);
    } catch {
      // Let spawn surface a clear permission error if the file cannot be made executable.
    }
  }
}

export function isBundledPythonExecutable(
  extensionPath: string,
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): boolean {
  const bundled = getBundledPythonExecutable(extensionPath, platform, arch);
  if (!bundled || !executablePath) {
    return false;
  }
  const normalize = (value: string): string => {
    const resolved = path.resolve(value);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(bundled) === normalize(executablePath);
}

export function createPythonWorkerEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: { bundled: boolean; execPath: string }
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const strip = (names: readonly string[]): void => {
    for (const key of Object.keys(env)) {
      if (names.includes(key.toUpperCase())) {
        delete env[key];
      }
    }
  };

  strip(['PYTHONIOENCODING', 'PYTHONUTF8', 'SAS_VIEWER_NODE']);
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';
  env.SAS_VIEWER_NODE = options.execPath;

  if (options.bundled) {
    strip([
      'PYTHONHOME',
      'PYTHONPATH',
      'PYTHONSTARTUP',
      'PYTHONUSERBASE',
      'PYTHONPLATLIBDIR',
      'PYTHONNOUSERSITE',
      'PYTHONDONTWRITEBYTECODE',
      'VIRTUAL_ENV',
      'CONDA_PREFIX',
    ]);
    env.PYTHONNOUSERSITE = '1';
    env.PYTHONDONTWRITEBYTECODE = '1';
  }

  return env;
}
