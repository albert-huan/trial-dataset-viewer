import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  lstatSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const force = process.argv.includes('--force');
const requestedTargets = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const defaultTarget = `${process.platform}-${process.arch}`;

const PACKAGES = [
  'pyreadstat==1.3.8',
  'duckdb==1.5.6',
  'pandas==3.0.5',
  'numpy==2.2.4',
  'narwhals==2.24.0',
  'python-dateutil==2.9.0.post0',
  'six==1.17.0',
  'tzdata==2025.2',
];

const packagesWithNumpy = (version) => PACKAGES.map((spec) => (
  spec.startsWith('numpy==') ? `numpy==${version}` : spec
));

const COMMON_RUNTIME = {
  pythonVersion: '3.12.16',
  releaseTag: '20261215',
  packages: PACKAGES,
};

const TARGETS = {
  'win32-x64': {
    ...COMMON_RUNTIME,
    archiveName: 'cpython-3.12.16+20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
    archiveSha256: '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
    executable: 'python.exe',
    sitePackages: 'Lib/site-packages',
    pipPlatforms: ['win_amd64'],
    pipAbi: 'cp312',
  },
  'win32-arm64': {
    ...COMMON_RUNTIME,
    packages: packagesWithNumpy('2.5.5'),
    archiveName: 'cpython-3.12.16+20261215-aarch64-pc-windows-msvc-install_only_stripped.tar.gz',
    archiveSha256: '64477f2573a4acc1c61310ea50e5d02320da04c0529a61e1f93bc52325b53fcc',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-aarch64-pc-windows-msvc-install_only_stripped.tar.gz',
    executable: 'python.exe',
    sitePackages: 'Lib/site-packages',
    pipPlatforms: ['win_arm64'],
    pipAbi: 'cp312',
  },
  'linux-x64': {
    ...COMMON_RUNTIME,
    archiveName: 'cpython-3.12.16+20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz',
    archiveSha256: '482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz',
    archiveExecutable: 'bin/python3.12',
    executable: 'bin/python3',
    sitePackages: 'lib/python3.12/site-packages',
    pipPlatforms: ['manylinux_2_28_x86_64', 'manylinux_2_17_x86_64', 'manylinux2014_x86_64'],
    pipAbi: 'cp312',
  },
  'linux-arm64': {
    ...COMMON_RUNTIME,
    archiveName: 'cpython-3.12.16+20261215-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz',
    archiveSha256: '377068f63325422b75679c9c1b3f9a73d5630ea545b289cfe4bc6b969dfd1c20',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz',
    archiveExecutable: 'bin/python3.12',
    executable: 'bin/python3',
    sitePackages: 'lib/python3.12/site-packages',
    pipPlatforms: ['manylinux_2_28_aarch64', 'manylinux_2_17_aarch64', 'manylinux2014_aarch64'],
    pipAbi: 'cp312',
  },
  'darwin-arm64': {
    ...COMMON_RUNTIME,
    archiveName: 'cpython-3.12.16+20261215-aarch64-apple-darwin-install_only_stripped.tar.gz',
    archiveSha256: '608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz',
    archiveExecutable: 'bin/python3.12',
    executable: 'bin/python3',
    sitePackages: 'lib/python3.12/site-packages',
    pipPlatforms: ['macosx_11_0_arm64'],
    pipAbi: 'cp312',
  },
  'darwin-x64': {
    ...COMMON_RUNTIME,
    archiveName: 'cpython-3.12.16+20261215-x86_64-apple-darwin-install_only_stripped.tar.gz',
    archiveSha256: 'c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995',
    archiveUrl:
      'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-apple-darwin-install_only_stripped.tar.gz',
    archiveExecutable: 'bin/python3.12',
    executable: 'bin/python3',
    sitePackages: 'lib/python3.12/site-packages',
    pipPlatforms: ['macosx_10_13_x86_64'],
    pipAbi: 'cp312',
  },
};

const targets = requestedTargets.includes('all')
  ? Object.keys(TARGETS)
  : (requestedTargets.length ? requestedTargets : [defaultTarget]);

const runtimeRoot = resolve(root, 'runtime');

function log(message) {
  console.log(`[runtime] ${message}`);
}

function fail(message) {
  throw new Error(`[runtime] ${message}`);
}

function cleanEnv(baseEnv) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (/^(?:PYTHONHOME|PYTHONPATH|PYTHONSTARTUP|PYTHONUSERBASE|PYTHONNOUSERSITE|PYTHONDONTWRITEBYTECODE|VIRTUAL_ENV|CONDA_PREFIX)$/i.test(key)) {
      delete env[key];
    }
  }
  env.PYTHONNOUSERSITE = '1';
  env.PYTHONDONTWRITEBYTECODE = '1';
  env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
  env.PIP_NO_INPUT = '1';
  return env;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    fail(`${command} ${args.join(' ')} exited with code ${result.status}`);
  }
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function removeBytecode(dir) {
  let removed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__') {
        rmSync(fullPath, { recursive: true, force: true });
        removed += 1;
      } else {
        removed += removeBytecode(fullPath);
      }
    } else if (/\.py[co]$/i.test(entry.name)) {
      rmSync(fullPath, { force: true });
      removed += 1;
    }
  }
  return removed;
}

function directoryStats(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = directoryStats(fullPath);
      bytes += nested.bytes;
      files += nested.files;
    } else {
      bytes += statSync(fullPath).size;
      files += 1;
    }
  }
  return { bytes, files };
}

function findHostPythonWithPip() {
  const candidates = process.env.PYTHON
    ? [process.env.PYTHON]
    : (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-m', 'pip', '--version'], {
      encoding: 'utf8',
      windowsHide: true,
      env: cleanEnv(process.env),
    });
    if (probe.status === 0) {
      const help = spawnSync(candidate, ['-m', 'pip', 'install', '--help'], {
        encoding: 'utf8',
        windowsHide: true,
        env: cleanEnv(process.env),
      });
      return {
        command: candidate,
        supportsBreakSystemPackages: (help.stdout || '').includes('--break-system-packages'),
      };
    }
  }
  fail('Host Python with pip is required to cross-prepare a bundled runtime');
}

async function prepareTarget(target) {
  const config = TARGETS[target];
  if (!config) {
    fail(`Bundled Python runtime target "${target}" is not configured. Supported: ${Object.keys(TARGETS).join(', ')}`);
  }

  const hostTarget = `${process.platform}-${process.arch}`;
  const isNative = target === hostTarget;
  const targetDir = join(runtimeRoot, target);
  const infoPath = join(targetDir, 'RUNTIME-INFO.json');
  const executablePath = join(targetDir, config.executable);

  async function downloadArchive(archivePath) {
    if (existsSync(archivePath)) {
      if (sha256File(archivePath) === config.archiveSha256) {
        log(`Using cached archive: ${archivePath}`);
        return;
      }
      log('Cached archive checksum mismatch; downloading again');
      rmSync(archivePath, { force: true });
    }

    mkdirSync(resolve(runtimeRoot, '.cache'), { recursive: true });
    log(`Downloading ${config.archiveName}`);
    const response = await fetch(config.archiveUrl, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      fail(`Failed to download ${config.archiveUrl}: HTTP ${response.status}`);
    }
    const partialPath = `${archivePath}.partial`;
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partialPath));
    const digest = sha256File(partialPath);
    if (digest !== config.archiveSha256) {
      rmSync(partialPath, { force: true });
      fail(`Archive checksum mismatch: expected ${config.archiveSha256}, got ${digest}`);
    }
    renameSync(partialPath, archivePath);
  }

  function normalizeExtractedLayout(dir) {
    if (!config.archiveExecutable) {
      return;
    }
    const archivePath = join(dir, config.archiveExecutable);
    const sourceName = basename(config.archiveExecutable);
    const binDir = dirname(archivePath);
    if (!existsSync(archivePath)) {
      fail(`Expected ${config.archiveExecutable} inside ${config.archiveName}`);
    }
    for (const entry of readdirSync(binDir)) {
      if (entry !== sourceName) {
        rmSync(join(binDir, entry), { force: true });
      }
    }
    const finalPath = join(dir, config.executable);
    mkdirSync(dirname(finalPath), { recursive: true });
    renameSync(archivePath, finalPath);
  }

  function extractArchive(archivePath) {
    const staging = resolve(runtimeRoot, `.staging-${target}`);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    try {
      run('tar', ['-xf', archivePath, '-C', staging]);
      const extracted = join(staging, 'python');
      const archiveExecutable = config.archiveExecutable || config.executable;
      if (!existsSync(join(extracted, archiveExecutable))) {
        fail(`Unexpected archive layout; expected python/${archiveExecutable} inside ${config.archiveName}`);
      }
      normalizeExtractedLayout(extracted);
      if (!existsSync(join(extracted, config.executable))) {
        fail(`Unexpected archive layout; expected python/${config.executable} inside ${config.archiveName}`);
      }
      rmSync(targetDir, { recursive: true, force: true });
      mkdirSync(runtimeRoot, { recursive: true });
      renameSync(extracted, targetDir);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  function installPackages() {
    const env = cleanEnv(process.env);
    if (isNative) {
      const probe = spawnSync(executablePath, ['-m', 'pip', '--version'], { encoding: 'utf8', windowsHide: true, env });
      if (probe.status !== 0) {
        run(executablePath, ['-m', 'ensurepip', '--upgrade'], { env });
      }
      log(`Installing pinned packages with bundled Python: ${config.packages.join(', ')}`);
      run(executablePath, [
        '-m', 'pip', 'install',
        '--no-cache-dir',
        '--disable-pip-version-check',
        '--no-input',
        '--no-compile',
        '--no-deps',
        '--only-binary=:all:',
        ...config.packages,
      ], { env });
      return;
    }

    const hostPython = findHostPythonWithPip();
    const tempPackages = resolve(runtimeRoot, `.packages-${target}`);
    rmSync(tempPackages, { recursive: true, force: true });
    try {
      log(`Cross-installing pinned packages for ${target} with host Python: ${hostPython.command}`);
      run(hostPython.command, [
        '-m', 'pip', 'install',
        '--no-cache-dir',
        '--disable-pip-version-check',
        '--no-input',
        '--no-compile',
        '--no-deps',
        '--only-binary=:all:',
        ...(hostPython.supportsBreakSystemPackages ? ['--break-system-packages'] : []),
        ...config.pipPlatforms.flatMap((platform) => ['--platform', platform]),
        '--python-version', config.pythonVersion.split('.').slice(0, 2).join('.'),
        '--implementation', 'cp',
        '--abi', config.pipAbi,
        '--target', tempPackages,
        ...config.packages,
      ], { env });
      const sitePackages = join(targetDir, config.sitePackages);
      mkdirSync(sitePackages, { recursive: true });
      for (const entry of readdirSync(tempPackages, { withFileTypes: true })) {
        if (entry.name === 'bin') {
          continue;
        }
        cpSync(join(tempPackages, entry.name), join(sitePackages, entry.name), {
          recursive: true,
          force: true,
          filter: (source) => !/[\\/]__pycache__([\\/]|$)/.test(source),
        });
      }
    } finally {
      rmSync(tempPackages, { recursive: true, force: true });
    }
  }

  function trimRuntime() {
    const removedPaths = [];
    const removePath = (fullPath) => {
      if (lstatSync(fullPath).isDirectory()) {
        rmSync(fullPath, { recursive: true, force: true });
      } else {
        rmSync(fullPath, { force: true });
      }
    };
    const removeSubdirectoriesNamed = (dir, names) => {
      if (!existsSync(dir)) {
        return;
      }
      let count = 0;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        const stats = lstatSync(fullPath);
        if (stats.isSymbolicLink()) {
          continue;
        }
        if (stats.isDirectory()) {
          if (names.has(entry.name)) {
            removePath(fullPath);
            count += 1;
          } else {
            count += removeSubdirectoriesNamed(fullPath, names);
          }
        }
      }
      return count;
    };
    const removablePaths = [
      'tcl',
      'share',
      'include',
      'lib/pkgconfig',
      'lib/python3.12/test',
      'lib/libpython3.12.dylib',
      'lib/libpython3.12.tbd.in',
      'lib/libtcl9.0.dylib',
      'lib/libtcl9tk9.0.dylib',
      'lib/libtcl9.0.so',
      'lib/libtcl9tk9.0.so',
      'lib/libpython3.12.so.1.0',
      'Scripts',
      'Lib/idlelib',
      'Lib/tkinter',
      'Lib/turtledemo',
      'Lib/ensurepip',
      'Lib/site-packages/pip',
      'Lib/site-packages/pandas/tests',
      'Lib/site-packages/numpy/_core/tests',
      'Lib/site-packages/numpy/tests',
      'lib/tcl8.6',
      'lib/tk8.6',
      'lib/tcl9.0',
      'lib/tk9.0',
      'lib/tcl9',
      'lib/itcl4.3.9',
      'lib/thread3.0.7',
      'lib/sqlite3.50.4',
      'lib/thread2.9.1',
      'lib/python3.12/idlelib',
      'lib/python3.12/tkinter',
      'lib/python3.12/turtledemo',
      'lib/python3.12/ensurepip',
      'lib/python3.12/site-packages/pip',
    ];
    for (const relative of removablePaths) {
      const fullPath = join(targetDir, relative);
      if (existsSync(fullPath)) {
        removePath(fullPath);
        removedPaths.push(relative);
      }
    }
    const sitePackages = join(targetDir, config.sitePackages);
    if (existsSync(sitePackages)) {
      for (const entry of readdirSync(sitePackages, { withFileTypes: true })) {
        const fullPath = join(sitePackages, entry.name);
        if (entry.isDirectory() && /^pip-.*\.dist-info$/.test(entry.name)) {
          removePath(fullPath);
          removedPaths.push(entry.name);
        } else if (entry.isFile() && /\.whl$/i.test(entry.name)) {
          removePath(fullPath);
          removedPaths.push(entry.name);
        }
      }
      for (const packageName of ['pandas', 'numpy']) {
        const removedTestDirs = removeSubdirectoriesNamed(join(sitePackages, packageName), new Set(['tests', 'test']));
        for (let i = 0; i < removedTestDirs; i += 1) {
          removedPaths.push(`${packageName} test directory`);
        }
      }
    }
    if (config.archiveExecutable) {
      const binDir = join(targetDir, 'bin');
      if (existsSync(binDir)) {
        for (const entry of readdirSync(binDir)) {
          if (entry !== 'python3') {
            removePath(join(binDir, entry));
            removedPaths.push(`bin/${entry}`);
          }
        }
      }
      const dynloadDir = join(targetDir, 'lib/python3.12/lib-dynload');
      if (existsSync(dynloadDir)) {
        for (const entry of readdirSync(dynloadDir)) {
          if (entry.startsWith('_tkinter')) {
            removePath(join(dynloadDir, entry));
            removedPaths.push(`lib-dynload/${entry}`);
          }
        }
      }
    }
    const removeSymlinks = (dir) => {
      let count = 0;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        const stats = lstatSync(fullPath);
        if (stats.isSymbolicLink()) {
          rmSync(fullPath, { force: true });
          count += 1;
        } else if (stats.isDirectory()) {
          count += removeSymlinks(fullPath);
        }
      }
      return count;
    };
    const removedSymlinks = removeSymlinks(targetDir);
    if (removedSymlinks) {
      removedPaths.push(`${removedSymlinks} symbolic links`);
    }
    return removedPaths.length;
  }

  function verifyNativeRuntime() {
    const versionChecks = config.packages.map((spec) => {
      const [name, version] = spec.split('==');
      return `assert __import__('importlib.metadata', fromlist=['version']).version(${JSON.stringify(name)}) == ${JSON.stringify(version)}`;
    });
    const probe = [
      'import pyreadstat, duckdb, pandas',
      ...versionChecks,
      'print("RUNTIME_OK")',
      'print(pyreadstat.__file__)',
      'print(duckdb.__file__)',
      'print(pandas.__file__)',
    ].join('\n');
    const result = spawnSync(executablePath, ['-I', '-B', '-c', probe], {
      encoding: 'utf8',
      windowsHide: true,
      env: cleanEnv(process.env),
    });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      fail(`Bundled runtime import check failed:\n${result.stderr || result.stdout}`);
    }
    const lines = result.stdout.trim().split(/\r?\n/);
    if (lines[0] !== 'RUNTIME_OK') {
      fail(`Unexpected runtime probe output: ${result.stdout}`);
    }
    const normalizedRoot = realpathSync(targetDir);
    const compareRoot = process.platform === 'win32' ? normalizedRoot.toLowerCase() : normalizedRoot;
    for (const modulePath of lines.slice(1)) {
      const resolved = realpathSync(modulePath);
      const normalized = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (!normalized.startsWith(compareRoot)) {
        fail(`Bundled runtime imported a module outside its directory: ${modulePath}`);
      }
    }
    if (removeBytecode(targetDir) !== 0) {
      fail('Bundled runtime verification created bytecode cache entries');
    }
  }

  function isPrepared() {
    if (!existsSync(executablePath) || !existsSync(infoPath)) {
      return false;
    }
    try {
      const info = JSON.parse(readFileSync(infoPath, 'utf8'));
      return info.target === target
        && info.pythonVersion === config.pythonVersion
        && info.archiveSha256 === config.archiveSha256
        && JSON.stringify(info.packages) === JSON.stringify(config.packages);
    } catch {
      return false;
    }
  }

  if (!force && isPrepared()) {
    if (isNative) {
      verifyNativeRuntime();
    }
    log(`${target} runtime is already prepared: ${targetDir}`);
    return;
  }

  const cachePath = resolve(runtimeRoot, '.cache', config.archiveName);
  await downloadArchive(cachePath);
  extractArchive(cachePath);
  installPackages();
  const trimmed = trimRuntime();
  log(`[${target}] Removed ${trimmed} unused runtime paths`);
  const removed = removeBytecode(targetDir);
  log(`[${target}] Removed ${removed} bytecode cache entries`);

  if (isNative) {
    verifyNativeRuntime();
    log(`[${target}] Verified isolated imports with bundled runtime`);
  } else {
    const sitePackages = join(targetDir, config.sitePackages);
    for (const packageDir of ['pyreadstat', 'duckdb', 'pandas']) {
      if (!existsSync(join(sitePackages, packageDir))) {
        fail(`Expected package directory missing after cross-install: ${packageDir}`);
      }
    }
    if (!existsSync(executablePath)) {
      fail(`Expected executable missing after extraction: ${executablePath}`);
    }
    log(`[${target}] Cross-prepared runtime layout verified; run it on ${target} before release`);
  }

  writeFileSync(infoPath, `${JSON.stringify({
    target,
    pythonVersion: config.pythonVersion,
    archive: config.archiveName,
    archiveSha256: config.archiveSha256,
    packages: config.packages,
  }, null, 2)}\n`);

  const stats = directoryStats(targetDir);
  log(`${target} runtime ready: ${stats.files} files, ${(stats.bytes / 1024 / 1024).toFixed(1)} MiB`);
}

for (const target of targets) {
  await prepareTarget(target);
}
