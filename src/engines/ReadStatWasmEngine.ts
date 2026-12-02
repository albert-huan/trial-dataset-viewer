import { open, type FileHandle } from 'node:fs/promises';
import { readSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type { DataQueryResult, SasDatasetMetadata, SasFileType, SasVariableMetadata } from '../protocol/messages';

type Value = string | number | null;
interface Source {
  size: number;
  read(heap: Uint8Array, dest: number, position: number, length: number): number;
}
interface Sink {
  metadata(rows: number, columns: number, name: string, label: string, encoding: string, compression: number): void;
  column(index: number, name: string, label: string, format: string, text: boolean, width: number): boolean;
  value(row: number, col: number, value: Value, tag: number): number;
  error(message: string): void;
}
interface Module {
  source?: Source;
  sink?: Sink;
  ccall(name: string, result: 'number', types: string[], args: unknown[]): number;
}
type ModuleFactory = () => Promise<Module>;
type FileVersion = { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number };
const MAX_ROW = 0x7fffffff;
const MAX_PAGE_CELLS = 250_000;
const MAX_PAGE_TEXT_UNITS = 8_000_000;
const DAY = 86_400_000;
const EPOCH = Date.UTC(1960, 0, 1);

function logicalType(format: string, text: boolean): SasVariableMetadata['type'] {
  if (text) return 'string';
  if (/^(DATETIME|DTDATE|DTMONYY|E8601DT|B8601DT|MDYAMPM)(?:\d|\.|$)/i.test(format)) return 'datetime';
  if (/^(DATE|YYMMDD|MMDDYY|DDMMYY|MONYY|JULIAN|E8601DA|B8601DA)(?:\d|\.|$)/i.test(format)) return 'date';
  if (/^(TIME|TOD|HHMM|MMSS|E8601TM|B8601TM)(?:\d|\.|$)/i.test(format)) return 'time';
  return 'number';
}

function display(value: Value, type: SasVariableMetadata['type']): Value {
  if (typeof value !== 'number' || type === 'number' || type === 'string') return value;
  const target = type === 'date' ? EPOCH + value * DAY : type === 'datetime' ? EPOCH + value * 1000 : value * 1000;
  if (!Number.isFinite(target) || Math.abs(target) > 8.64e15) return value;
  if (type === 'time' && (target < 0 || target >= DAY)) return value;
  const iso = new Date(target).toISOString();
  if (type === 'date') return iso.split('T')[0];
  if (type === 'time') return iso.split('T')[1].replace(/(?:\.000)?Z$/, '');
  return iso.replace('T', ' ').replace(/(?:\.000)?Z$/, '');
}

function sameVersion(a: FileVersion, b: FileVersion): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev;
}

/** Bounded page reader for a desktop or remote Node host. No file is mounted into MEMFS. */
export class ReadStatWasmEngine {
  private module?: Promise<Module>;

  constructor(private readonly assetDirectory: string) {}

  private getModule(): Promise<Module> {
    return this.module ??= Promise.resolve().then(() => {
      const location = resolve(this.assetDirectory, 'readstat.cjs');
      return (createRequire(location)(location) as ModuleFactory)();
    }).catch((error: unknown) => {
      this.module = undefined;
      throw new Error('ReadStat WASM 产物无法加载，请先构建 WASM。', { cause: error });
    });
  }

  private async withFile<T>(file: string, operation: (fd: FileHandle, version: FileVersion, module: Module) => T, expected?: FileVersion) {
    const module = await this.getModule();
    const fd = await open(file, 'r');
    try {
      const before = await fd.stat();
      if (!before.isFile() || !Number.isSafeInteger(before.size)) throw new Error('只支持可随机访问的普通文件。');
      if (expected && !sameVersion(expected, before)) throw new Error('数据集已更改，请重新打开。');
      const value = operation(fd, before, module);
      if (!sameVersion(before, await fd.stat())) throw new Error('文件在解析期间发生更改，请重新打开。');
      return { value, version: before };
    } finally {
      await fd.close();
    }
  }

  private parse(module: Module, fd: FileHandle, size: number, fileType: SasFileType, mode: number,
    offset: number, limit: number, encoding: string, sink: Omit<Sink, 'error'>) {
    let diagnostic = '';
    let ioError: unknown;
    module.sink = { ...sink, error: (message) => { diagnostic = diagnostic ? `${diagnostic}: ${message}` : message; } };
    module.source = {
      size,
      read(heap, dest, position, length) {
        try {
          if (!Number.isSafeInteger(position) || position < 0 || length > 65536 || dest + length > heap.length) return -1;
          return readSync(fd.fd, heap, dest, length, position);
        } catch (error) {
          ioError = error;
          return -1;
        }
      },
    };
    try {
      const status = module.ccall('parse_dataset', 'number', ['number', 'number', 'number', 'number', 'string'],
        [fileType !== 'sas7bdat' ? 1 : 0, mode, offset, limit, encoding]);
      if (ioError) throw ioError;
      if (status) throw new Error(`ReadStat: ${diagnostic || status}`);
    } finally {
      delete module.source;
      delete module.sink;
    }
  }

  async open(filePath: string, options: { encoding?: string } = {}) {
    const file = resolve(filePath);
    const ext = extname(file).toLowerCase().slice(1);
    if (ext !== 'sas7bdat' && ext !== 'xpt' && ext !== 'v8xpt') throw new Error('不支持的数据集扩展名。');
    const fileType = ext;
    const encoding = options.encoding && options.encoding !== 'auto' ? options.encoding : '';
    if (encoding.length > 64 || /[^a-z0-9_.-]/i.test(encoding)) throw new Error('无效的字符集。');
    const result = await this.withFile(file, (fd, version, module) => {
      const variables: SasVariableMetadata[] = [];
      const metadata: SasDatasetMetadata = {
        filePath: file, fileName: basename(file), fileType, datasetName: basename(file, extname(file)),
        datasetLabel: '', rowCount: -1, columnCount: 0, encoding, compression: '',
        fileSizeBytes: version.size, engineName: 'ReadStat WASM', variables,
      };
      let counted = 0;
      const countOnOpen = fileType !== 'sas7bdat';
      this.parse(module, fd, version.size, fileType, countOnOpen ? 1 : 0, 0, 0, encoding, {
        metadata(rows, cols, name, label, charset, compression) {
          if (!countOnOpen) metadata.rowCount = rows;
          metadata.columnCount = cols;
          metadata.datasetName = name || metadata.datasetName;
          metadata.datasetLabel = label;
          metadata.encoding = encoding || charset || 'unknown';
          metadata.compression = ['NONE', 'ROWS', 'BINARY'][compression] ?? 'unknown';
        },
        column(index, name, label, format, text, width) {
          variables.push({ index, name, label, type: logicalType(format, text), rawType: text ? 'character' : 'numeric', sasFormat: format, storageWidth: width });
          return countOnOpen && index === 0;
        },
        value(row) { counted = row + 1; return 0; },
      });
      if (countOnOpen) metadata.rowCount = counted;
      if (!Number.isSafeInteger(metadata.rowCount) || metadata.rowCount < 0 || metadata.rowCount > MAX_ROW || metadata.columnCount !== variables.length) {
        throw new Error('ReadStat 未返回有效的元数据，或数据集超出当前行索引范围。');
      }
      return metadata;
    });
    const metadata = result.value;
    // Row identity is transported in the existing viewer protocol's reserved property.
    if (metadata.variables.some((v) => v.name === '__rowNum__')) throw new Error('数据集包含保留列名 __rowNum__。');
    return {
      metadata: structuredClone(metadata),
      queryRows: async (request: { requestId: string; offset: number; limit: number; columns?: string[] }): Promise<DataQueryResult> => {
        const { offset, limit, requestId } = request;
        if (!Number.isInteger(offset) || offset < 0 || offset > MAX_ROW || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
          throw new RangeError('offset/limit 超出支持的分页范围（每页 1–1000 行）。');
        }
        const names = new Set(request.columns ?? metadata.variables.map((v) => v.name));
        const selected = new Map(metadata.variables.filter((v) => names.has(v.name)).map((v) => [v.index, v]));
        if (!selected.size || names.size !== selected.size) throw new Error('列投影包含无效列或为空。');
        if (Math.max(0, Math.min(metadata.rowCount - offset, limit)) * selected.size > MAX_PAGE_CELLS) {
          throw new RangeError('分页单元格过多，请缩小页长或列投影。');
        }
        const start = performance.now();
        const page = await this.withFile(file, (fd, version, module) => {
          const rows: Record<string, Value>[] = [];
          const rawRows: Record<string, Value>[] = [];
          const specialMissing: Record<string, string> = Object.create(null);
          let textUnits = 0;
          let textLimitExceeded = false;
          try {
          if (offset < metadata.rowCount) this.parse(module, fd, version.size, fileType, 1, offset, limit, encoding, {
            metadata() {},
            column(index) { return selected.has(index); },
            value(row, col, value, tag) {
              const v = selected.get(col);
              if (!v || row < 0 || row >= limit) return 1;
              if (typeof value === 'string' && (textUnits += value.length) > MAX_PAGE_TEXT_UNITS) {
                textLimitExceeded = true;
                return 1;
              }
              const rowNum = offset + row + 1;
              (rows[row] ??= Object.assign(Object.create(null), { __rowNum__: rowNum }))[v.name] = display(value, v.type);
              const missing = tag ? String.fromCharCode(tag).toUpperCase() : '';
              (rawRows[row] ??= Object.assign(Object.create(null), { __rowNum__: rowNum }))[v.name] = missing ? `.${missing}` : value;
              if (missing) specialMissing[`${row}:${v.name}`] = missing;
              return 0;
            },
          });
          } catch (error) {
            if (textLimitExceeded) throw new RangeError('分页文本过大，请缩小页长或列投影。');
            throw error;
          }
          return { rows, rawRows, specialMissing };
        }, result.version);
        return { requestId, offset, ...page.value, totalFilteredRows: metadata.rowCount, executionTimeMs: performance.now() - start };
      },
    };
  }
}

export function bundledReadStatDirectory(extensionPath: string): string {
  return join(extensionPath, 'dist', 'readstat');
}
