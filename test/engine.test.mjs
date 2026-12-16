import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as readline from 'node:readline';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { buildSync, transformSync } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Dynamically import built ESM transpiler bundle
const { transpileSasWhereToSql } = await import('../dist/sasWhereTranspiler.mjs');
const windowSource = fs.readFileSync(path.join(rootDir, 'src', 'webview', 'gridWindow.ts'), 'utf8');
const windowModule = transformSync(windowSource, { loader: 'ts', format: 'esm' });
const { columnWindow } = await import(`data:text/javascript;base64,${Buffer.from(windowModule.code).toString('base64')}`);
const formatSource = fs.readFileSync(path.join(rootDir, 'src/webview/catalog.ts'), 'utf8');
const { catalogLabel } = await import(`data:text/javascript;base64,${Buffer.from(transformSync(formatSource, { loader: 'ts', format: 'esm' }).code).toString('base64')}`);
const filterSource = fs.readFileSync(path.join(rootDir, 'src/webview/cellFilter.ts'), 'utf8');
const { cellFilter } = await import(`data:text/javascript;base64,${Buffer.from(transformSync(filterSource, { loader: 'ts', format: 'esm' }).code).toString('base64')}`);

async function loadSource(relativePath) {
  const source = fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('SAS quoted strings stay literals even when a column has the same name', () => {
  const vars = ['PARAMCD', 'ALT', 'Lab Test', "Test's Name"].map(name => ({ name, type: 'string', rawType: 'character' }));
  assert.equal(transpileSasWhereToSql('PARAMCD = "ALT"', vars), `"PARAMCD" = 'ALT'`);
  assert.equal(transpileSasWhereToSql(`'Lab Test'n = "ALT"n`, vars), `"Lab Test" = "ALT"`);
  assert.equal(transpileSasWhereToSql(`'Test''s Name'N = "ALT"`, vars), `"Test's Name" = 'ALT'`);
  assert.throws(() => transpileSasWhereToSql('PARAMCD = "ALT', vars), /未闭合/);
  assert.throws(() => transpileSasWhereToSql('PARAMCD = "ALT";', vars), /语句分隔符/);
  assert.equal(transpileSasWhereToSql('PARAMCD = "ALT;AST"', vars), `"PARAMCD" = 'ALT;AST'`);
});

test('read snippets use format-specific readers and escape names and paths', async () => {
  const { buildLoadSnippet, loadSnippetOptions } = await loadSource('src/editor/loadSnippet.ts');
  const file = 'D:\\trial\\sample"data.ndjson';
  const script = buildLoadSnippet(file, '2-lab', 'python');
  assert.ok(script.includes(`open(${JSON.stringify(file)},`));
  assert.match(script, /ds_2_lab = \[json\.loads/);
  assert.match(buildLoadSnippet('trial.json', 'class', 'python'), /ds_class = json\.load\(f\)/);
  assert.match(buildLoadSnippet('trial.v8xpt', 'x', 'python'), /pyreadstat\.read_xport/);
  assert.match(buildLoadSnippet('trial.rds', 'x', 'r'), /base::readRDS/);
  assert.deepEqual(loadSnippetOptions('TRIAL.RDS').map(option => option.lang), ['r']);
  assert.equal(buildLoadSnippet(file, 'x', 'r'), undefined);
  assert.equal(buildLoadSnippet('trial.rds', 'x', 'python'), undefined);
});

test('numeric cell calculations accept finite numeric text but not character codes', async () => {
  const { numericCellValue } = await loadSource('src/webview/numericCell.ts');
  assert.equal(numericCellValue('1.5e-5', 'number'), 1.5e-5);
  assert.equal(numericCellValue('-.5', 'number'), -0.5);
  assert.equal(numericCellValue('0', 'number'), 0);
  assert.equal(numericCellValue('001', 'string'), undefined);
  for (const invalid of ['', ' ', 'NA', 'Inf', '1e500', '0x10', null, NaN]) {
    assert.equal(numericCellValue(invalid, 'number'), undefined);
  }
});

test('daemon startup rejects invalid Python configuration and can retry', { timeout: 5000 }, async () => {
  const require = createRequire(import.meta.url);
  let pythonPath = path.join(rootDir, 'missing-interpreter-for-regression-test');
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (name, fallback) => name === 'pythonPath' ? pythonPath : fallback }) },
    window: { createOutputChannel: () => ({ appendLine() {}, dispose() {} }) },
  };
  const { outputFiles } = buildSync({
    entryPoints: [path.join(rootDir, 'src/engines/PyDuckDaemonClient.ts')],
    bundle: true, external: ['vscode'], format: 'cjs', platform: 'node', write: false,
  });
  const module = { exports: {} };
  new Function('module', 'require', '__dirname', outputFiles[0].text)(module, name => name === 'vscode' ? vscode : require(name), rootDir);
  const daemon = new module.exports.PyDuckDaemonClient(rootDir);
  try {
    const failures = await Promise.allSettled([daemon.reloadDataset('first'), daemon.reloadDataset('second')]);
    assert.ok(failures.every(result => result.status === 'rejected' && /ENOENT/.test(result.reason.message)));
    pythonPath = 'python';
    await assert.rejects(daemon.reloadDataset('first'), /not open/);
    assert.equal(daemon.hasOpenSession('first'), false);
  } finally {
    daemon.dispose();
  }
});

test('bundled Python runtime is resolved and its worker environment is isolated', async () => {
  const {
    bundledRuntimeTarget,
    getBundledPythonExecutable,
    isBundledPythonExecutable,
    createPythonWorkerEnv,
  } = await loadSource('src/engines/pythonRuntime.ts');
  const tempRoot = fs.mkdtempSync(path.join(tmpdir(), 'bundled-python-'));
  try {
    assert.equal(bundledRuntimeTarget('win32', 'x64'), 'win32-x64');
    assert.equal(bundledRuntimeTarget('win32', 'arm64'), 'win32-arm64');
    assert.equal(bundledRuntimeTarget('linux', 'x64'), 'linux-x64');
    assert.equal(bundledRuntimeTarget('linux', 'arm64'), 'linux-arm64');
    assert.equal(bundledRuntimeTarget('darwin', 'x64'), 'darwin-x64');
    assert.equal(bundledRuntimeTarget('darwin', 'arm64'), 'darwin-arm64');
    assert.equal(bundledRuntimeTarget('freebsd', 'x64'), null);
    assert.equal(getBundledPythonExecutable(tempRoot, 'win32', 'x64'), null);
    assert.equal(getBundledPythonExecutable(tempRoot, 'linux', 'x64'), null);
    assert.equal(getBundledPythonExecutable(tempRoot, 'darwin', 'arm64'), null);

    const expected = path.join(tempRoot, 'runtime', 'win32-x64', 'python.exe');
    fs.mkdirSync(path.dirname(expected), { recursive: true });
    fs.writeFileSync(expected, '');
    assert.equal(getBundledPythonExecutable(tempRoot, 'win32', 'x64'), expected);
    assert.equal(isBundledPythonExecutable(tempRoot, expected, 'win32', 'x64'), true);
    assert.equal(isBundledPythonExecutable(tempRoot, path.join(tempRoot, 'system-python.exe'), 'win32', 'x64'), false);

    const expectedLinux = path.join(tempRoot, 'runtime', 'linux-x64', 'bin', 'python3');
    fs.mkdirSync(path.dirname(expectedLinux), { recursive: true });
    fs.writeFileSync(expectedLinux, '');
    assert.equal(getBundledPythonExecutable(tempRoot, 'linux', 'x64'), expectedLinux);
    assert.equal(isBundledPythonExecutable(tempRoot, expectedLinux, 'linux', 'x64'), true);
    assert.equal(isBundledPythonExecutable(tempRoot, expected, 'linux', 'x64'), false);

    const expectedDarwin = path.join(tempRoot, 'runtime', 'darwin-arm64', 'bin', 'python3');
    fs.mkdirSync(path.dirname(expectedDarwin), { recursive: true });
    fs.writeFileSync(expectedDarwin, '');
    assert.equal(getBundledPythonExecutable(tempRoot, 'darwin', 'arm64'), expectedDarwin);
    assert.equal(isBundledPythonExecutable(tempRoot, expectedDarwin, 'darwin', 'arm64'), true);
    assert.equal(isBundledPythonExecutable(tempRoot, expectedLinux, 'darwin', 'arm64'), false);

    const expectedWinArm = path.join(tempRoot, 'runtime', 'win32-arm64', 'python.exe');
    fs.mkdirSync(path.dirname(expectedWinArm), { recursive: true });
    fs.writeFileSync(expectedWinArm, '');
    assert.equal(getBundledPythonExecutable(tempRoot, 'win32', 'arm64'), expectedWinArm);
    assert.equal(isBundledPythonExecutable(tempRoot, expectedWinArm, 'win32', 'arm64'), true);

    const env = createPythonWorkerEnv({
      PATH: '/usr/bin',
      PYTHONPATH: '/system/site-packages',
      PYTHONHOME: '/system/python',
      PythonNoUserSite: '0',
      PYTHONDONTWRITEBYTECODE: '0',
      VIRTUAL_ENV: '/venv',
      CONDA_PREFIX: '/conda',
      PYTHONIOENCODING: 'latin-1',
      SAS_VIEWER_NODE: 'old-node',
    }, { bundled: true, execPath: 'node' });
    assert.equal(env.PATH, '/usr/bin');
    assert.equal(env.PYTHONPATH, undefined);
    assert.equal(env.PYTHONHOME, undefined);
    assert.equal(env.PYTHONUSERBASE, undefined);
    assert.equal(env.VIRTUAL_ENV, undefined);
    assert.equal(env.CONDA_PREFIX, undefined);
    assert.equal(env.PythonNoUserSite, undefined);
    assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
    assert.equal(env.PYTHONNOUSERSITE, '1');
    assert.equal(env.PYTHONIOENCODING, 'utf-8');
    assert.equal(env.PYTHONUTF8, '1');
    assert.equal(env.SAS_VIEWER_NODE, 'node');

    const externalEnv = createPythonWorkerEnv({ PYTHONPATH: '/user/lib' }, { bundled: false, execPath: 'node' });
    assert.equal(externalEnv.PYTHONPATH, '/user/lib');
    assert.equal(externalEnv.PYTHONNOUSERSITE, undefined);
    assert.equal(externalEnv.PYTHONDONTWRITEBYTECODE, undefined);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('typed temporal literals can share a list or range with SAS missing codes', () => {
  const vars = [['ADT', 'date'], ['ADTM', 'datetime'], ['ATM', 'time']].map(([name, type]) => ({ name, type, rawType: 'numeric' }));
  const predicates = [
    "ADT IN (.A, '01MAY2023'd)",
    "ADTM BETWEEN .A AND '01MAY2023:08:30:00'dt",
    "ATM NOT BETWEEN .A AND '8:30't",
    "ADT NOT IN (.A '01MAY2023'd)",
  ].map(expr => transpileSasWhereToSql(expr, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys, duckdb',
    'with duckdb.connect() as db:',
    '    db.create_function("sas_missing_code", lambda row, col: "A" if row == 2 else ".", ["INTEGER", "VARCHAR"], "VARCHAR")',
    `    source = "(VALUES (1,NULL,NULL,NULL),(2,NULL,NULL,NULL),(3,DATE '2023-05-01',TIMESTAMP '2023-05-01 08:30:00',TIME '08:30:00'),(4,DATE '2023-05-02',TIMESTAMP '2023-05-02 10:00:00',TIME '10:00:00')) AS t(__sas_row_id__, ADT, ADTM, ATM)"`,
    '    print(json.dumps([[r[0] for r in db.execute(f"SELECT __sas_row_id__ FROM {source} WHERE {p} ORDER BY 1").fetchall()] for p in json.load(sys.stdin)]))',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [[2, 3], [2, 3], [1, 4], [1, 4]]);
  assert.throws(() => transpileSasWhereToSql('ADT IN (.A, 1)', vars), /类型不一致/);
  assert.throws(() => transpileSasWhereToSql("ATM IN (.A, '25:00't)", vars), /无效/);
});

test('direct comparisons with SAS missing codes use SAS numeric order in DuckDB', () => {
  const vars = [{ name: 'value', rawType: 'numeric', type: 'number' }];
  const expressions = ['value < .', 'value le .A', 'value gt .Z', 'value >= ._',
    'value IN (._, .A 1)', 'value NOT IN (., .Z, +5)',
    'value BETWEEN ._ AND .A', 'value BETWEEN .Z AND 1',
    '(value NOT BETWEEN ._ AND .Y) AND value IN (.Z, 5)', 'value BETWEEN -1 AND .Z',
    '.A = value', '.A ge value', '.Z LT value', '(.A ne value) and (. = value)',
    'not (.A = value)', '^(value = .A)',
    'value < 1', 'value <= +1', '1 gt value', 'value ne 1',
    'value > -1', 'NOT (value = 1)', 'NOT (value < 1)', 'value = 5e0'];
  const predicates = expressions.map(expression => transpileSasWhereToSql(expression, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys',
    'from python.sas_worker import DatasetSession',
    's = DatasetSession("test/fixtures/missing28.sas7bdat", auto_detect_catalog=False)',
    'try: print(json.dumps([[r["__rowNum__"] for r in s.query_rows(0, 30, where_sql=p)["rows"]] for p in json.load(sys.stdin)]))',
    'finally: s.close()',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  const all = Array.from({ length: 30 }, (_, i) => i + 1);
  assert.deepEqual(JSON.parse(result), [[2], [1, 2, 3], [29, 30], all,
    [2, 3, 29], all.filter(i => ![1, 28, 30].includes(i)),
    [1, 2, 3], [28, 29], [28, 30], [], [3], [1, 2, 3], [29, 30], [1],
    all.filter(i => i !== 3), all.filter(i => i !== 3),
    all.slice(0, 28), all.slice(0, 29), all.slice(0, 28), all.filter(i => i !== 29),
    [29, 30], all.filter(i => i !== 29), [29, 30], [30]]);
  for (const expression of ['value + value = .A', 'value = .A + 1', '(value + 1) = .', 'value / 0 = .', 'value + 1 = 2', 'value < id']) {
    const allVars = [...vars, { name: 'id', rawType: 'numeric', type: 'number' }];
    const sql = transpileSasWhereToSql(expression, allVars);
    const found = execFileSync('python', ['-c', [
      'import json, sys',
      'from python.sas_worker import DatasetSession',
      's = DatasetSession("test/fixtures/missing28.sas7bdat", auto_detect_catalog=False)',
      'try: print(json.dumps([r["__rowNum__"] for r in s.query_rows(0, 30, where_sql=sys.stdin.read())["rows"]]))',
      'finally: s.close()',
    ].join('\n')], { cwd: rootDir, input: sql, encoding: 'utf8' });
    const expected = { 'value + value = .A': [], 'value = .A + 1': [1], '(value + 1) = .': all.slice(0, 28),
      'value / 0 = .': all, 'value + 1 = 2': [29], 'value < id': all };
    assert.deepEqual(JSON.parse(found), expected[expression], expression);
  }
  assert.throws(() => transpileSasWhereToSql('value IN (.A)', [{ name: 'value', rawType: 'character' }]), /数值变量/);
});

test('supported SAS numeric functions normalize missing and invalid computed results', () => {
  const vars = [{ name: 'value', rawType: 'numeric', type: 'number' }];
  const cases = [
    ['ABS(-value) = 5', [30]],
    ['SQRT(value - 2) = .', Array.from({ length: 29 }, (_, i) => i + 1)],
    ['LOG(value) = 0', [29]],
    ['LOG10(value - 5) = .', Array.from({ length: 30 }, (_, i) => i + 1)],
    ['EXP(1000) = . AND value = 1', [29]],
    ['NOT (SQRT(ABS(value)) > 1)', Array.from({ length: 29 }, (_, i) => i + 1)],
    ['value BETWEEN .A AND 1 + 1', Array.from({ length: 27 }, (_, i) => i + 3)],
    ['value NOT BETWEEN 1 AND 5', Array.from({ length: 28 }, (_, i) => i + 1)],
    ['(value + 1) IN (., 2)', Array.from({ length: 29 }, (_, i) => i + 1)],
    ['value NOT IN (1 5)', Array.from({ length: 28 }, (_, i) => i + 1)],
    ['value IN (0 + 1, 2 + 3, SQRT(25), .A + 1)', [1, 29, 30]],
    ['value NOT IN (1 + 0, ABS(-5))', Array.from({ length: 28 }, (_, i) => i + 1)],
    ['value IN (ABS(-value), 5)', [1, 29, 30]],
    ['SQRT(value) BETWEEN . AND 1 AND value IN (.A, 1)', [3, 29]],
  ];
  const result = execFileSync('python', ['-c', [
    'import json, sys',
    'from python.sas_worker import DatasetSession',
    's = DatasetSession("test/fixtures/missing28.sas7bdat", auto_detect_catalog=False)',
    'try: print(json.dumps([[r["__rowNum__"] for r in s.query_rows(0, 30, where_sql=p)["rows"]] for p in json.load(sys.stdin)]))',
    'finally: s.close()',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(cases.map(([expr]) => transpileSasWhereToSql(expr, vars))), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), cases.map(([, expected]) => expected));
});

test('SAS rounding functions preserve fuzzed and zero-fuzz variants', () => {
  const vars = [{ name: 'VALUE', rawType: 'numeric', type: 'number' }];
  const expressions = [
    'CEIL(VALUE) = -2', 'CEIL(VALUE) = 2', 'CEILZ(VALUE) = 3',
    'FLOOR(VALUE) = -3', 'FLOOR(VALUE) = 3', 'FLOORZ(VALUE) = 2',
    'INT(VALUE) = -2', 'INT(VALUE) = -3', 'INTZ(VALUE) = -2',
    'SIGN(VALUE) = -1', 'CEIL(VALUE) = .',
  ];
  const predicates = expressions.map(expr => transpileSasWhereToSql(expr, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys, duckdb',
    'with duckdb.connect() as db:',
    '    source = "(VALUES (1, -2.1), (2, -2.0000000000005), (3, 2.0000000000005), (4, 2.9999999999995), (5, -2.9999999999995), (6, NULL::DOUBLE), (7, 2.000000000001)) AS t(id, VALUE)"',
    '    print(json.dumps([[r[0] for r in db.execute(f"SELECT id FROM {source} WHERE {p} ORDER BY id").fetchall()] for p in json.load(sys.stdin)]))',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [
    [1, 2], [3], [3, 4, 7], [1, 5], [4], [3, 4, 7], [1, 2], [5], [1, 2, 5], [1, 2, 5], [6],
  ]);
});

test('SAS exponentiation uses right association and ordinary missing for invalid results', () => {
  const vars = [{ name: 'VALUE', rawType: 'numeric', type: 'number' }];
  const predicates = [
    '2 ** 3 ** 2 = 512', '2 + 3 ** 2 * 4 = 38',
    '-2 ** 2 = -4', '(-2) ** 2 = 4', '2 ** -2 = .25', '2 ** .5e1 = 32',
    'VALUE ** 2 IN (. 4)', 'VALUE ** 2 = .A',
    'VALUE ** 2 BETWEEN 1 ** 2 AND 2 ** 2',
    'VALUE ** .5 = .', '0 ** -1 = .', '1e308 ** 2 = .',
    'NOT (VALUE ** 2 = .)', 'VALUE ** 0 = .',
  ].map(expr => transpileSasWhereToSql(expr, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys, duckdb',
    'with duckdb.connect() as db:',
    '    source = "(VALUES (1, NULL::DOUBLE), (2, -2.0), (3, 1.0), (4, 3.0)) AS t(id, VALUE)"',
    '    print(json.dumps([[r[0] for r in db.execute(f"SELECT id FROM {source} WHERE {p} ORDER BY id").fetchall()] for p in json.load(sys.stdin)]))',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  const all = [1, 2, 3, 4];
  assert.deepEqual(JSON.parse(result), [all, all, all, all, all, all, [1, 2], [], [2, 3], [1, 2], all, all, [2, 3, 4], [1]]);
  assert.doesNotThrow(() => transpileSasWhereToSql('VALUE IN (2 ** 2)', vars));
  assert.throws(() => transpileSasWhereToSql('VALUE ** = 4', vars), /幂运算仅支持/);
});

test('SAS character function aliases translate only in call position', () => {
  const vars = ['TEXT', 'UPCASE'].map(name => ({ name, rawType: 'character', type: 'string' }));
  const predicates = [
    "upcase(strip(TEXT)) = 'ABC' and UPCASE = 'kept'",
    "TRIMN(lowcase(TEXT)) = ' abc'",
    "INDEX(TEXT, 'bC') = 3",
    "INDEX(TEXT, 'missing') = 0",
  ].map(expr => transpileSasWhereToSql(expr, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys, duckdb',
    'with duckdb.connect() as db:',
    `    source = "(VALUES (1, ' AbC ', 'kept'), (2, 'abc', 'other')) AS t(id, TEXT, UPCASE)"`,
    '    print(json.dumps([[r[0] for r in db.execute(f"SELECT id FROM {source} WHERE {p} ORDER BY id").fetchall()] for p in json.load(sys.stdin)]))',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [[1], [1], [1], [1, 2]]);
});

test('cell filters preserve exact SAS missing codes and quote text literals', () => {
  const numeric = [{name: 'VALUE', rawType: 'numeric'}];
  for (const suffix of ['', ...'_ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
    const code = `.${suffix}`;
    assert.equal(transpileSasWhereToSql(cellFilter('VALUE', null, code), numeric),
      `("VALUE" IS NULL AND sas_missing_code(__sas_row_id__, 'VALUE') = '${suffix || '.'}')`);
  }
  assert.equal(cellFilter('VALUE', null, '._', true), "'VALUE'n ^= ._");
  assert.equal(cellFilter("Patient's Text", "O'Brien"), "'Patient''s Text'n = 'O''Brien'");
});

test('filter controls emit typed temporal constants and preserve quoted list items', async () => {
  const { sasFilterValue, sasFilterList } = await loadSource('src/webview/cellFilter.ts');
  assert.equal(sasFilterValue(' +.5 ', 'number', true), '.5');
  assert.equal(sasFilterValue('1.5e-5', 'number'), '1.5e-5');
  assert.equal(sasFilterValue('.a', 'number', true), '.A');
  assert.equal(sasFilterValue('1.5e-5', 'string'), "'1.5e-5'");
  assert.equal(sasFilterValue('2023-05-01', 'date'), "'01MAY2023'd");
  assert.equal(sasFilterValue('2023-05-01T08:30:00.125', 'datetime'), "'01MAY2023:08:30:00.125'dt");
  assert.equal(sasFilterValue('08:30:00.125', 'time'), "'08:30:00.125't");
  assert.deepEqual(sasFilterList(`"hello, world" 'O''Brien' .A '08:30't`), ['"hello, world"', "'O''Brien'", '.A', "'08:30't"]);
  const vars = [
    { name: 'Lab Date', type: 'date', rawType: 'numeric' },
    { name: 'Lab Time', type: 'time', rawType: 'numeric' },
  ];
  assert.match(transpileSasWhereToSql(`'Lab Date'n IN (.A ${sasFilterValue('2023-05-01', 'date')})`, vars), /DATE '2023-05-01'/);
  assert.match(transpileSasWhereToSql(`'Lab Date'n BETWEEN .A AND ${sasFilterValue('2023-05-01', 'date')}`, vars), /DATE '2023-05-01'/);
  assert.match(transpileSasWhereToSql(`'Lab Time'n IN ('08:30't '09:00't)`, vars), /TIME '08:30:00',\s+TIME '09:00:00'/);
});

test('Catalog companion labels agree with the SAS 9.4 PUT results for every fixture row', () => {
  const [catalog, column, rows] = JSON.parse(execFileSync('python', ['-c',
    'import json; from python.sas_worker import DatasetSession; s=DatasetSession("test/fixtures/missing28.sas7bdat", auto_detect_catalog=False); print(json.dumps([s.load_catalog("test/fixtures/missing28_formats.sas7bcat"), s.metadata["variables"][0], s.query_rows(0, 30)["rawRows"]])); s.close()'],
  { cwd: rootDir, encoding: 'utf8' }));
  const expected = fs.readFileSync(path.join(rootDir, 'test/fixtures/missing28_expected.txt'), 'utf8')
    .replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/).map(label => label.trimEnd());
  assert.deepEqual(rows.map(row => catalogLabel(catalog, column, row.value)), expected);
});

test('Catalog preserves exact format names and evaluates CNTLOUT ranges on raw values', () => {
  const v = { sasFormat: 'GRADE2.', rawType: 'numeric' };
  const rule = (start, end, label, extra = {}) => ({start, end, label, flags: '', excludeStart: false, excludeEnd: false, ...extra});
  const catalog = { GRADE: {'1': 'different format'}, GRADE2: [
    rule('.A', '.A', 'Tagged'), rule('0', '10', 'Low', {excludeEnd: true}),
    rule('10', '', 'High', {flags: 'H'}), rule('', '', 'Other', {flags: 'O'}),
  ] };
  assert.equal(catalogLabel(catalog, v, 1), 'Low');
  assert.equal(catalogLabel(catalog, v, 10), 'High');
  assert.equal(catalogLabel(catalog, v, '.A'), 'Tagged');
  assert.equal(catalogLabel(catalog, v, null), 'Other');
  assert.equal(catalogLabel({ ...catalog, GRADE2: null }, v, 1), undefined);
  assert.equal(catalogLabel({'$SEX': {'1': 'Male'}}, {sasFormat: '$SEX8.', rawType: 'character'}, '1'), 'Male');
});

test('wide grid renders only a horizontal window and preserves its total width', () => {
  const widths = Array.from({ length: 500 }, (_, i) => i % 2 ? 120 : 80);
  const w = columnWindow(widths, 20_000, 800);
  assert.ok(w.first > 100 && w.end - w.first < 20);
  assert.equal(w.before + w.after + widths.slice(w.first, w.end).reduce((a, b) => a + b, 0), 50_000);
  assert.equal(columnWindow(widths, 49_200, 800).end, 500);
  assert.equal(columnWindow([], 0, 800).total, 0);
});

const sampleVars = [
  { index: 0, name: 'STUDYID', label: 'Study ID', type: 'string', rawType: 'character', sasFormat: '$10.', storageWidth: 10 },
  { index: 1, name: 'USUBJID', label: 'Subject ID', type: 'string', rawType: 'character', sasFormat: '$20.', storageWidth: 20 },
  { index: 2, name: 'PARAMCD', label: 'Param Code', type: 'string', rawType: 'character', sasFormat: '$8.', storageWidth: 8 },
  { index: 3, name: 'ADT', label: 'Analysis Date', type: 'date', rawType: 'numeric', sasFormat: 'DATE9.', storageWidth: 8 },
  { index: 4, name: 'AVAL', label: 'Analysis Value', type: 'number', rawType: 'numeric', sasFormat: '8.2', storageWidth: 8 },
];

test('SAS Viya WHERE Transpiler — converts double-quoted strings, mnemonics, space-separated IN, missing(), and SAS dates', () => {
  // 1. Double-quoted string literal vs column identifier + mnemonic gt/eq
  const sql1 = transpileSasWhereToSql('paramcd = "ALT" and aval gt 40', sampleVars);
  assert.equal(sql1, `"PARAMCD" = 'ALT' AND ("AVAL" IS NOT NULL AND "AVAL" > 40)`);

  // 2. SAS space-separated IN list + ^= . numeric missing
  const sql2 = transpileSasWhereToSql('PARAMCD in ("ALT" "AST" "BILI") and AVAL ^= .', sampleVars);
  assert.equal(sql2, `"PARAMCD" IN ('ALT', 'AST', 'BILI') AND NOT ("AVAL" IS NULL AND sas_missing_code(__sas_row_id__, 'AVAL') = '.')`);

  // 3. SAS ^missing(char_col) vs missing(num_col)
  const sql3 = transpileSasWhereToSql('^missing(USUBJID) and missing(AVAL)', sampleVars);
  assert.equal(sql3, `("USUBJID" IS NOT NULL AND TRIM("USUBJID", ' ') <> '') AND ("AVAL" IS NULL)`);

  // 4. SAS date literal "01MAY2023"d and contains operator
  const sql4 = transpileSasWhereToSql('ADT >= "01MAY2023"d and USUBJID contains "701"', sampleVars);
  assert.equal(
    sql4,
    `"ADT" >= DATE '2023-05-01' AND CONTAINS(COALESCE(CAST("USUBJID" AS VARCHAR), ''), '701')`
  );
});

test('SAS WHERE handles temporal missing semantics, space-only blank trim, =: prefix, and WHERE column name', () => {
  const vars = [
    { index: 0, name: 'ADT', label: '', type: 'date', rawType: 'numeric', sasFormat: 'DATE9.', storageWidth: 8 },
    { index: 1, name: 'USUBJID', label: '', type: 'string', rawType: 'character', sasFormat: '$20.', storageWidth: 20 },
    { index: 2, name: 'WHERE', label: '', type: 'string', rawType: 'character', sasFormat: '$10.', storageWidth: 10 },
  ];
  assert.equal(transpileSasWhereToSql("WHERE = 'LEFT'", vars), `"WHERE" = 'LEFT'`);
  assert.equal(
    transpileSasWhereToSql("USUBJID =: 'STUDY_01'", vars),
    `STARTS_WITH(COALESCE(CAST("USUBJID" AS VARCHAR), ''), 'STUDY_01')`
  );
  const predicates = [
    "ADT < '02MAY2023'd",
    "ADT ^= '01MAY2023'd",
    "'02MAY2023'd > ADT",
    "missing(USUBJID)",
    "^missing(USUBJID)",
    "USUBJID =: 'STUDY_01'",
    "USUBJID not =: '50%'",
  ].map(expr => transpileSasWhereToSql(expr, vars));
  const result = execFileSync('python', ['-c', [
    'import json, sys, duckdb',
    'with duckdb.connect() as db:',
    `    source = "(VALUES (1, NULL::DATE, '   '), (2, DATE '2023-05-01', 'STUDY_01-A'), (3, DATE '2023-05-02', 'STUDY-01-B'), (4, DATE '2023-05-03', '\\t'), (5, DATE '2023-05-04', '50%done')) AS t(id, ADT, USUBJID)"`,
    '    print(json.dumps([[r[0] for r in db.execute(f"SELECT id FROM {source} WHERE {p} ORDER BY id").fetchall()] for p in json.load(sys.stdin)]))',
  ].join('\n')], { cwd: rootDir, input: JSON.stringify(predicates), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [
    [1, 2],
    [1, 3, 4, 5],
    [1, 2],
    [1],
    [2, 3, 4, 5],
    [2],
    [1, 2, 3, 4],
  ]);
});

for (const fixture of ['adlb.xpt', 'adlb_v8.v8xpt']) {
test(`Python worker: ${fixture}, filtering, projection, sorting and transactional reload`, { timeout: 20_000 }, async () => {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'sas-viewer-test-'));
  const fixturePath = path.join(rootDir, 'test', 'fixtures', fixture);
  const xptPath = path.join(temp, fixture);
  fs.copyFileSync(fixturePath, xptPath);
  assert.ok(fs.existsSync(xptPath), 'adlb.xpt fixture must exist');

  const workerPath = path.join(rootDir, 'python', 'sas_worker.py');
  const child = spawn('python', ['-u', workerPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const req = pending.get(msg.id);
    if (req) {
      pending.delete(msg.id);
      if (msg.error) req.reject(new Error(msg.error.message));
      else req.resolve(msg.result);
    }
  });

  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  try {
    // 1. Open dataset
    const meta = await rpc('open', { sessionId: 's1', filePath: xptPath });
    assert.equal(meta.datasetName, 'ADLB');
    assert.equal(meta.rowCount, 1000);
    assert.equal(meta.columnCount, 18);
    const avalMeta = meta.variables.find((v) => v.name === 'AVAL');
    assert.equal(avalMeta.label, 'Analysis Value');
    assert.equal(avalMeta.type, 'number');
    const adtMeta = meta.variables.find((v) => v.name === 'ADT');
    assert.equal(adtMeta.type, 'date');

    // 2. Verify Windows ZERO-LOCK: rewrite file copy or open with exclusive r+ while session s1 is active!
    const fd = fs.openSync(xptPath, 'r+');
    fs.closeSync(fd);

    // 3. Query with transpiled SAS Viya WHERE + Multi-column Sort + Column Checklist Projection
    const whereSql = transpileSasWhereToSql(
      'PARAMCD in ("ALT" "AST") and AVAL gt 45 and ADT >= "01MAY2023"d',
      meta.variables
    );
    const queryRes = await rpc('query_rows', {
      sessionId: 's1',
      offset: 0,
      limit: 20,
      columns: ['USUBJID', 'PARAMCD', 'ADT', 'AVAL'],
      whereSql,
      orderBy: [
        { column: 'PARAMCD', direction: 'ASC' },
        { column: 'AVAL', direction: 'DESC' },
      ],
    });

    assert.ok(queryRes.totalFilteredRows > 0 && queryRes.totalFilteredRows < 1000);
    assert.ok(queryRes.rows.length > 0);
    assert.deepEqual(Object.keys(queryRes.rows[0]), ['__rowNum__', 'USUBJID', 'PARAMCD', 'ADT', 'AVAL']);
    // Verify multi-sort order: PARAMCD = 'ALT' first and AVAL descending
    assert.equal(queryRes.rows[0].PARAMCD, 'ALT');
    if (queryRes.rows.length > 1 && queryRes.rows[1].PARAMCD === 'ALT') {
      assert.ok(queryRes.rows[0].AVAL >= queryRes.rows[1].AVAL);
    }

    // 4. Distinct values for funnel filter popover
    const distinctRes = await rpc('distinct_values', {
      sessionId: 's1',
      columnName: 'PARAMCD',
    });
    assert.equal(distinctRes.totalDistinct, 5);

    // 5. Column profile (numeric stats & histogram)
    const profileRes = await rpc('profile_column', {
      sessionId: 's1',
      columnName: 'AVAL',
    });
    assert.equal(profileRes.totalCount, 1000);
    assert.ok(profileRes.numericStats.n > 900);
    assert.equal(profileRes.numericStats.histogram.length, 10);
    assert.equal(profileRes.numericStats.histogram.reduce((sum, bin) => sum + bin.count, 0), profileRes.numericStats.n);
    const scoped = await rpc('profile_column', {
      sessionId: 's1', columnName: 'AVAL',
      whereSql: transpileSasWhereToSql("PARAMCD = 'ALT'", meta.variables),
    });
    assert.equal(scoped.totalCount, 200);
    assert.equal(scoped.numericStats.histogram.reduce((sum, bin) => sum + bin.count, 0), scoped.numericStats.n);

    fs.writeFileSync(xptPath, 'incomplete replacement');
    await assert.rejects(rpc('reload', { sessionId: 's1' }));
    const afterFailedReload = await rpc('query_rows', { sessionId: 's1', columns: ['USUBJID'], limit: 1 });
    assert.equal(afterFailedReload.totalFilteredRows, 1000);
    fs.copyFileSync(fixturePath, xptPath);
    const reloaded = await rpc('reload', { sessionId: 's1' });
    assert.equal(reloaded.rowCount, 1000);
    await rpc('close', { sessionId: 's1' });
  } finally {
    rl.close();
    child.kill();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
}
