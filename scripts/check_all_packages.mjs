import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_RUNTIME_TARGETS } from './package_support.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const checkScript = resolve(root, 'scripts/check_package.mjs');
for (const target of ['universal', ...ALL_RUNTIME_TARGETS]) {
  console.log(`\n[package matrix] Checking ${target}`);
  const result = spawnSync(process.execPath, [checkScript, target], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Package check failed for ${target} with exit code ${result.status}`);
}
console.log(`\n[package matrix] Checked universal and ${ALL_RUNTIME_TARGETS.length} platform packages`);
