import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ALL_RUNTIME_TARGETS,
  runtimeRequiredFilesForTarget,
  runtimeTargetsForTarget,
  writeTargetIgnoreFile,
} from './package_support.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const target = process.argv[2] || 'universal';
const allowedTargets = new Set(['universal', ...ALL_RUNTIME_TARGETS]);
if (!allowedTargets.has(target)) {
  throw new Error(`Unsupported VSIX target: ${target}`);
}
const missingRuntime = runtimeRequiredFilesForTarget(target).filter((file) => !existsSync(resolve(root, file)));
if (missingRuntime.length) {
  const runtimeTargets = runtimeTargetsForTarget(target).join(' ');
  throw new Error(
    `${target} release requires the bundled Python runtime (${missingRuntime.join(', ')}). `
    + `Run \`npm run runtime:python -- ${runtimeTargets}\` first.`
  );
}
const ignoreFile = writeTargetIgnoreFile(root, target);

const vsce = resolve(root, 'node_modules/@vscode/vsce/vsce');
const outDir = resolve(root, 'release', 'github');
mkdirSync(outDir, { recursive: true });
const output = resolve(outDir, `trial-dataset-viewer-${target}.vsix`);
execFileSync(process.execPath, [vsce, 'package',
  '--no-dependencies',
  '--allow-missing-repository',
  '--no-rewrite-relative-links',
  '--readme-path', 'README.extension.md',
  '--ignoreFile', ignoreFile,
  ...(target === 'universal' ? [] : ['--target', target]),
  '--out', output,
], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    ...(process.platform === 'win32'
      ? { npm_config_script_shell: process.env.ComSpec || 'cmd.exe' }
      : {}),
  },
});

const digest = createHash('sha256').update(readFileSync(output)).digest('hex');
const manifest = {
  package: output.slice(root.length + 1).replaceAll('\\', '/'),
  target,
  sha256: digest,
  bytes: readFileSync(output).byteLength,
};
writeFileSync(resolve(outDir, `trial-dataset-viewer-${target}.sha256.json`), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest, null, 2));
