import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { copyFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'readstat-wasm-'));
try {
  const bundle = join(directory, 'engine.mjs');
  await build({ entryPoints: ['src/engines/ReadStatWasmEngine.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundle });
  const { ReadStatWasmEngine } = await import(pathToFileURL(bundle).href);
  const engine = new ReadStatWasmEngine(resolve('dist/readstat'));
  const fixture = (name) => resolve('test/fixtures', name);
  const page = (session, offset, limit, columns) => session.queryRows({requestId: 'wasm-test', offset, limit, columns});

  await test('SAS7BDAT and RDC: metadata, projection, nonzero offset, raw and formatted values', async () => {
    for (const name of ['sample.sas7bdat', 'sample_bincompressed.sas7bdat']) {
      const session = await engine.open(fixture(`upstream/${name}`));
      assert.equal(session.metadata.rowCount, 5);
      const result = await page(session, 1, 2, ['mydate']);
      assert.equal(result.rows.length, 2);
      assert.deepEqual({...result.rows[0]}, {__rowNum__: 2, mydate: '1880-05-06'});
      assert.equal(result.rawRows[0].mydate, -29093);
      assert.deepEqual((await page(session, 5, 1)).rows, []);
    }
  });

  await test('XPT v5 and v8: count and final partial page', async () => {
    for (const name of ['adlb.xpt', 'adlb_v8.v8xpt']) {
      const session = await engine.open(fixture(name));
      assert.equal(session.metadata.rowCount, 1000);
      const result = await page(session, 999, 5, ['PARAMCD']);
      assert.deepEqual(result.rows.map((r) => ({...r})), [{__rowNum__: 1000, PARAMCD: 'HGB'}]);
    }
  });

  await test('special missing tags survive projection', async () => {
    const session = await engine.open(fixture('upstream/missing_test.sas7bdat'));
    const result = await page(session, 0, 1, ['var1', 'var7', 'var8']);
    assert.deepEqual({...result.specialMissing}, {'0:var1': 'A', '0:var7': '_'});
    assert.equal(result.rawRows[0].var1, '.A');
    assert.equal(result.rows[0].var8, null);
  });

  await test('SAS 9.4 fixture preserves all 28 numeric missing codes', async () => {
    const session = await engine.open(fixture('missing28.sas7bdat'));
    const result = await page(session, 0, 30, ['value']);
    assert.equal(result.rawRows[0].value, null);
    assert.deepEqual(result.rawRows.slice(1, 28).map(row => row.value),
      Array.from('_ABCDEFGHIJKLMNOPQRSTUVWXYZ', code => `.${code}`));
  });

  await test('replaced and malformed files are rejected and reusable engine releases handles', async () => {
    const file = join(directory, 'copy.sas7bdat');
    await copyFile(fixture('upstream/sample.sas7bdat'), file);
    const session = await engine.open(file);
    await page(session, 0, 1);
    await rename(file, join(directory, 'old.sas7bdat'));
    await writeFile(file, 'invalid');
    await assert.rejects(page(session, 0, 1), /更改/);
    await assert.rejects(engine.open(file), /ReadStat/);
    await rm(file);
    assert.equal((await engine.open(fixture('adlb.xpt'))).metadata.rowCount, 1000);
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
