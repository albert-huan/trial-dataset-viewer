// Emit only underscore coordinates, not source values.
const fs = require('node:fs');
const makeModule = require('./readstat.cjs');

async function main() {
  const [file, encoding = ''] = process.argv.slice(2);
  const selected = new Set(JSON.parse(fs.readFileSync(0, 'utf8')));
  const module = await makeModule();
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let diagnostic = '';
    const columns = new Map();
    const batch = [];
    const flush = () => {
      if (!batch.length) return;
      fs.writeFileSync(1, batch.join(''));
      batch.length = 0;
    };
    module.source = { size, read: (heap, dest, pos, length) => fs.readSync(fd, heap, dest, length, pos) };
    module.sink = {
      metadata() {},
      column(index, name) { columns.set(index, name); return selected.has(name); },
      value(row, col, _value, tag) {
        if (tag === 95) {
          batch.push(JSON.stringify([row, columns.get(col)]) + '\n');
          if (batch.length >= 1024) flush();
        }
        return 0;
      },
      error(message) { diagnostic = message; },
    };
    const status = module.ccall('parse_dataset', 'number', ['number', 'number', 'number', 'number', 'string'],
      [/\.(?:xpt|v8xpt)$/i.test(file) ? 1 : 0, 1, 0, 0, encoding]);
    if (status) throw new Error(diagnostic || String(status));
    flush();
  } finally {
    fs.closeSync(fd);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
