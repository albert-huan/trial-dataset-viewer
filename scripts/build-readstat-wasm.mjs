import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const revision = '104ba03a8da116eb8c094abc18bc2530b733eda9';
const upstream = resolve(process.argv[2] ?? '.wasm-tools/ReadStat');
const output = resolve('dist/readstat');
const head = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== revision) throw new Error(`Expected ReadStat v1.1.9 (${revision}); found ${head}`);
if (execFileSync('git', ['-C', upstream, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim()) {
  throw new Error('ReadStat source has local modifications. Use a clean checkout.');
}
mkdirSync(output, { recursive: true });
const patched = resolve('.wasm-tools/patched/readstat_sas.c');
mkdirSync(resolve(patched, '..'), { recursive: true });
const sas = readFileSync(resolve(upstream, 'src/sas/readstat_sas.c'), 'utf8');
const original = 'if (tag == 0) {';
if (sas.split(original).length !== 2) throw new Error('Unexpected upstream missing-tag implementation');
// SAS 9.4 TS1M8 writes complemented ASCII '-' for ._ in our fixture.
writeFileSync(patched, sas.replace(original, "if (tag == 0 || tag == '-') {"));
const names = [
  'readstat_bits', 'readstat_convert', 'readstat_error', 'readstat_io_unistd',
  'readstat_malloc', 'readstat_metadata', 'readstat_parser', 'readstat_value',
  'readstat_variable', 'sas/ieee', 'sas/readstat_sas', 'sas/readstat_sas_rle',
  'sas/readstat_sas7bdat_read', 'sas/readstat_xport', 'sas/readstat_xport_read',
  'sas/readstat_xport_parse_format',
];
const compiler = process.env.EMCC ?? (process.platform === 'win32' ? 'emcc.bat' : 'emcc');
const args = [
  'wasm/readstat_bridge.c', ...names.map((name) => name === 'sas/readstat_sas' ? patched : resolve(upstream, 'src', `${name}.c`)),
  '-I', resolve(upstream, 'src'), '-I', resolve(upstream, 'src/sas'), '--no-entry', '-O2',
  '-sMODULARIZE=1', '-sENVIRONMENT=node', '-sALLOW_MEMORY_GROWTH=1',
  '-sMAXIMUM_MEMORY=268435456', '-sABORTING_MALLOC=0', '-sEXPORTED_RUNTIME_METHODS=ccall',
  '-o', resolve(output, 'readstat.cjs'),
];
if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(compiler)) {
  const quote = (arg) => `"${arg}"`;
  execFileSync('cmd.exe', ['/d', '/s', '/c', `"${[compiler, ...args].map(quote).join(' ')}"`], {
    windowsVerbatimArguments: true, stdio: 'inherit',
  });
} else {
  execFileSync(compiler, args, { stdio: 'inherit' });
}
copyFileSync(resolve(upstream, 'LICENSE'), resolve(output, 'READSTAT-LICENSE.txt'));
copyFileSync(resolve('wasm/scan-missing.cjs'), resolve(output, 'scan-missing.cjs'));
