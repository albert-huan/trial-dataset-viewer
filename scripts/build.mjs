import * as esbuild from 'esbuild';

const isWatch = process.argv.includes('--watch');
const workerConfig = { entryPoints: ['src/engines/readstatWorker.ts'], bundle: true, outfile: 'dist/readstatWorker.cjs', platform: 'node', format: 'cjs', target: 'node18' };

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: true,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const webviewConfig = {
  entryPoints: ['src/webview/index.tsx'],
  bundle: true,
  outfile: 'dist/webview.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: !isWatch,
  sourcemap: true,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const transpilerTestBundleConfig = {
  entryPoints: ['src/engines/sasWhereTranspiler.ts'],
  bundle: true,
  outfile: 'dist/sasWhereTranspiler.mjs',
  format: 'esm',
  platform: 'node',
  target: 'node18',
};

async function main() {
  if (isWatch) {
    const extCtx = await esbuild.context(extensionConfig);
    const webCtx = await esbuild.context(webviewConfig);
    const workerCtx = await esbuild.context(workerConfig);
    await Promise.all([extCtx.watch(), webCtx.watch(), workerCtx.watch()]);
    console.log('Watching extension and webview...');
  } else {
    await Promise.all([
      esbuild.build(extensionConfig),
      esbuild.build(webviewConfig),
      esbuild.build(transpilerTestBundleConfig),
      esbuild.build(workerConfig),
    ]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
