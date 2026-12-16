import { SasVariableMetadata } from '../protocol/messages';

interface Token {
  type:
    | 'single_quote'
    | 'double_quote'
    | 'name_literal'
    | 'sas_date'
    | 'sas_datetime'
    | 'sas_time'
    | 'ident'
    | 'number'
    | 'dot_missing'
    | 'op'
    | 'paren_open'
    | 'paren_close'
    | 'comma'
    | 'ws';
  value: string;
  raw: string;
}

type ConstantOperand = { end: number } & (
  | { missing: string; sql?: never; type?: never }
  | { missing?: never; sql: string; type: 'number' | 'date' | 'datetime' | 'time' }
);

const MONTH_MAP: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

/**
 * 将 SAS 日期字面量 (如 01MAY2023 或 15JAN24) 转为 ISO YYYY-MM-DD
 */
function parseSasDateString(text: string): string | null {
  const m = /^(\d{1,2})([A-Za-z]{3})(\d{2}|\d{4})$/.exec(text.trim());
  if (!m) {
    return null;
  }
  const day = m[1].padStart(2, '0');
  const mon = MONTH_MAP[m[2].toUpperCase()];
  if (!mon) {
    return null;
  }
  let year = m[3];
  if (year.length === 2) {
    const yrNum = parseInt(year, 10);
    year = yrNum >= 60 ? `19${year}` : `20${year}`;
  }
  const y = Number(year);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y === 0 || Number(day) < 1 || Number(day) > days[Number(mon) - 1]) return null;
  return `${year}-${mon}-${day}`;
}

function parseSasDatetimeString(text: string): string | null {
  const m = /^(\d{1,2}[A-Za-z]{3}(?:\d{2}|\d{4})):(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(
    text.trim()
  );
  if (!m) {
    return null;
  }
  const datePart = parseSasDateString(m[1]);
  if (!datePart || Number(m[2]) >= 24 || Number(m[3]) >= 60 || Number(m[4] ?? 0) >= 60) {
    return null;
  }
  const hh = m[2].padStart(2, '0');
  const mm = m[3].padStart(2, '0');
  const ss = m[4] ? m[4].padStart(2, '0') : '00';
  return `${datePart} ${hh}:${mm}:${ss}`;
}

function escapeSqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function renderTemporalLiteral(token: Token): { type: 'date' | 'datetime' | 'time'; sql: string } {
  const type = token.type === 'sas_date' ? 'date' : token.type === 'sas_datetime' ? 'datetime' : 'time';
  const time = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/.exec(token.value.trim());
  const value = type === 'date' ? parseSasDateString(token.value)
    : type === 'datetime' ? parseSasDatetimeString(token.value)
    : time && Number(time[1]) < 24 ? `${time[1].padStart(2, '0')}:${time[2]}:${time[3] ?? '00'}` : null;
  if (value === null) throw new Error('无效的 SAS 日期或时间字面量。');
  return { type, sql: `${type === 'datetime' ? 'TIMESTAMP' : type.toUpperCase()} ${escapeSqlLiteral(value)}` };
}

function quoteSqlIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * 词法分析器：精准切分单双引号、SAS 日期时间常量、缺失值点号 (. / .A~.Z)、操作符与标识符
 */
function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const numberPattern = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy;
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];

    // 空白符
    if (/\s/.test(ch)) {
      let start = i;
      while (i < n && /\s/.test(input[i])) {
        i++;
      }
      tokens.push({ type: 'ws', value: input.slice(start, i), raw: input.slice(start, i) });
      continue;
    }

    // 单引号或双引号（含 SAS 日期时间后缀 '01MAY2023'd / "01MAY2023:12:00:00"dt / "08:30:00"t）
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let start = i;
      i++;
      let inner = '';
      let closed = false;
      while (i < n) {
        if (input[i] === quote) {
          if (i + 1 < n && input[i + 1] === quote) {
            inner += quote;
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        inner += input[i];
        i++;
      }

      // 检查紧随引号的 dt / d / t 后缀（后面不能紧跟字母数字下划线）
      if (!closed) throw new Error('WHERE 表达式包含未闭合的引号。');
      const rest = input.slice(i);
      if (/^n(?![A-Za-z0-9_])/i.test(rest)) {
        tokens.push({ type: 'name_literal', value: inner, raw: input.slice(start, ++i) });
        continue;
      }
      const dtMatch = /^(dt|d|t)(?![A-Za-z0-9_])/i.exec(rest);
      if (dtMatch) {
        const suffix = dtMatch[1].toLowerCase();
        i += suffix.length;
        const raw = input.slice(start, i);
        if (suffix === 'd') {
          tokens.push({ type: 'sas_date', value: inner, raw });
          continue;
        } else if (suffix === 'dt') {
          tokens.push({ type: 'sas_datetime', value: inner, raw });
          continue;
        } else if (suffix === 't') {
          tokens.push({ type: 'sas_time', value: inner, raw });
          continue;
        }
      }

      tokens.push({
        type: quote === "'" ? 'single_quote' : 'double_quote',
        value: inner,
        raw: input.slice(start, i),
      });
      continue;
    }

    // 括号与逗号
    if (ch === '(') {
      tokens.push({ type: 'paren_open', value: '(', raw: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'paren_close', value: ')', raw: ')' });
      i++;
      continue;
    }
    if (ch === ';') throw new Error('WHERE 表达式不允许使用语句分隔符。');
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',', raw: ',' });
      i++;
      continue;
    }

    // 多字符比较、幂运算、前缀匹配与逻辑符号: ^=, ~=, ¬=, !=, <>, >=, <=, **, ||, ==, =:
    const twoChar = input.slice(i, i + 2);
    if (['^=', '~=', '¬=', '!=', '<>', '>=', '<=', '**', '||', '==', '=:'].includes(twoChar)) {
      tokens.push({ type: 'op', value: twoChar, raw: twoChar });
      i += 2;
      continue;
    }

    // 单字符操作符: =, >, <, ^, ~, ¬, ?, +, -, *, /
    if ('=><^~¬?+-*/'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, raw: ch });
      i++;
      continue;
    }

    // 数字（含 .5e-2）或 SAS 缺失值点号。
    if (ch === '.' || /\d/.test(ch)) {
      numberPattern.lastIndex = i;
      const number = numberPattern.exec(input)?.[0];
      if (number) {
        tokens.push({ type: 'number', value: number, raw: number });
        i += number.length;
        continue;
      }
    }
    if (ch === '.') {
      const next = i + 1 < n ? input[i + 1] : '';
      // 检查特殊缺失值 .A ~ .Z 或 ._（且后面不跟标识符字符）
      if (/[A-Za-z_]/.test(next) && (i + 2 >= n || !/[A-Za-z0-9_]/.test(input[i + 2]))) {
        const raw = input.slice(i, i + 2);
        tokens.push({ type: 'dot_missing', value: next.toUpperCase(), raw });
        i += 2;
        continue;
      }
      // 单独的 . 缺失值
      tokens.push({ type: 'dot_missing', value: '.', raw: '.' });
      i++;
      continue;
    }

    // 标识符 / 关键字 (支持中文或带下划线的变量名)
    if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      let start = i;
      while (i < n && /[A-Za-z0-9_.\u4e00-\u9fa5]/.test(input[i])) {
        // 不吞掉末尾句号，除非是表别名如 a.USUBJID
        if (input[i] === '.') {
          break;
        }
        i++;
      }
      const word = input.slice(start, i);
      tokens.push({ type: 'ident', value: word, raw: word });
      continue;
    }

    // 其他原样保留字符
    tokens.push({ type: 'op', value: ch, raw: ch });
    i++;
  }

  return tokens;
}

/**
 * 将 SAS Viya / SAS Studio 原生 WHERE 表达式安全无损转译为 DuckDB SQL WHERE 表达式
 */
export function transpileSasWhereToSql(
  rawExpr: string,
  variables: SasVariableMetadata[]
): string {
  if (typeof rawExpr !== 'string' || rawExpr.length > 16_384) {
    throw new RangeError('WHERE 表达式长度不能超过 16,384 个字符。');
  }
  const trimmed = rawExpr.trim();
  if (!trimmed) {
    return '';
  }

  const colMap = new Map<string, SasVariableMetadata>();
  for (const v of variables) {
    colMap.set(v.name.toUpperCase(), v);
  }
  // 允许用户误写开头的 "where " 前缀，但当数据集本身有名为 WHERE 的列时避免误剥离
  const body = !colMap.has('WHERE') && /^where\s+(?![=<>^~¬!])/i.test(trimmed)
    ? trimmed.replace(/^where\s+/i, '')
    : trimmed;

  const rawTokens = tokenize(body);
  // 过滤掉空白便于前瞻后顾，但保留必要空格输出
  const nonWsIndices: number[] = [];
  rawTokens.forEach((t, idx) => {
    if (t.type !== 'ws') {
      nonWsIndices.push(idx);
    }
  });

  const out: string[] = new Array(rawTokens.length).fill('');
  const consumed = new Set<number>();

  const findPrevNonWs = (posInNonWs: number): number =>
    posInNonWs > 0 ? nonWsIndices[posInNonWs - 1] : -1;
  const findNextNonWs = (posInNonWs: number): number =>
    posInNonWs + 1 < nonWsIndices.length ? nonWsIndices[posInNonWs + 1] : -1;

  const tokenAt = (position: number): Token | undefined => rawTokens[nonWsIndices[position]];
  const keywordAt = (position: number) => {
    const token = tokenAt(position);
    return token?.type === 'ident' ? token.value.toLowerCase() : '';
  };
  const literalAt = (position: number): ConstantOperand | undefined => {
    const token = tokenAt(position);
    if (token?.type === 'dot_missing') return { missing: token.value, end: position + 1 };
    if (token && ['sas_date', 'sas_datetime', 'sas_time'].includes(token.type)) {
      return { ...renderTemporalLiteral(token), end: position + 1 };
    }
    const signed = token?.type === 'op' && ['+', '-'].includes(token.value);
    const number = signed ? tokenAt(position + 1) : token;
    if (number?.type === 'number' && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number.value)) {
      return { type: 'number', sql: (signed ? token.value : '') + number.value, end: position + (signed ? 2 : 1) };
    }
    return undefined;
  };
  const missingRank = (code: string) => code === '_' ? 0 : code === '.' ? 1 : code.charCodeAt(0) - 63;
  const tagSql = (meta: SasVariableMetadata) => `sas_missing_code(__sas_row_id__, ${escapeSqlLiteral(meta.name)})`;
  const exactMissing = (meta: SasVariableMetadata, code: string) =>
    `(${quoteSqlIdent(meta.name)} IS NULL AND ${tagSql(meta)} = ${escapeSqlLiteral(code)})`;
  const rankSql = (meta: SasVariableMetadata) => {
    const tag = tagSql(meta);
    return `CASE WHEN ${quoteSqlIdent(meta.name)} IS NOT NULL THEN 28 ELSE CASE ${tag} WHEN '_' THEN 0 WHEN '.' THEN 1 ELSE unicode(${tag}) - 63 END END`;
  };
  const requireNumeric = (meta: SasVariableMetadata) => {
    if (meta.rawType !== 'numeric') throw new Error('点号缺失码仅适用于 SAS 数值变量。');
  };
  const requireMatchingLiteral = (meta: SasVariableMetadata, literal: NonNullable<ReturnType<typeof literalAt>>) => {
    if (literal.sql !== undefined && literal.type !== meta.type) {
      throw new Error('常量类型与列类型不一致；日期、日期时间和时间请使用 SAS d、dt、t 字面量。');
    }
  };
  const comparisonOperators = new Map([
    ...['=', '==', 'eq'].map(op => [op, '='] as const),
    ...['^=', '~=', '¬=', '!=', '<>', 'ne'].map(op => [op, '<>'] as const),
    ['<', '<'], ['lt', '<'], ['<=', '<='], ['le', '<='],
    ['>', '>'], ['gt', '>'], ['>=', '>='], ['ge', '>='],
  ]);
  const reverseComparison = new Map([['<', '>'], ['<=', '>='], ['>', '<'], ['>=', '<=']]);
  const endsPredicate = (position: number) => {
    const token = tokenAt(position);
    return !token || token.type === 'paren_close' || ['and', 'or'].includes(keywordAt(position));
  };
  const startsPredicate = (position: number) => {
    const token = tokenAt(position - 1);
    return !token || token.type === 'paren_open' || ['and', 'or', 'not'].includes(keywordAt(position - 1)) ||
      (token.type === 'op' && ['^', '~', '¬'].includes(token.value));
  };
  const missingComparison = (meta: SasVariableMetadata, op: string, code: string) => {
    requireNumeric(meta);
    if (op === '=') return exactMissing(meta, code);
    if (op === '<>') return `NOT ${exactMissing(meta, code)}`;
    return `(${rankSql(meta)} ${op} ${missingRank(code)})`;
  };
  // SAS numeric missing values are less than every non-missing number. Keep
  // simple constant predicates two-valued so NOT also has SAS semantics.
  const numberComparison = (meta: SasVariableMetadata, op: string, sql: string) => {
    const col = quoteSqlIdent(meta.name);
    const missingMatches = ['<', '<=', '<>'].includes(op);
    return `(${col} IS ${missingMatches ? '' : 'NOT '}NULL ${missingMatches ? 'OR' : 'AND'} ${col} ${op} ${sql})`;
  };

  type Numeric = { sql: string; rank: string; end: number; columns: number; computed: boolean };
  // SAS 幂运算为右结合：a ** b ** c 等价于 a ** (b ** c)。
  const precedence = new Map([['+', 1], ['-', 1], ['*', 2], ['/', 2], ['**', 3]]);
  const numericFunctions = new Map<string, (arg: string) => string>([
    ['abs', arg => `abs(${arg})`],
    ['ceil', arg => `CASE WHEN abs(${arg} - round(${arg})) < 1e-12 THEN round(${arg}) ELSE ceil(${arg}) END`],
    ['floor', arg => `CASE WHEN abs(${arg} - round(${arg})) < 1e-12 THEN round(${arg}) ELSE floor(${arg}) END`],
    ['int', arg => `CASE WHEN abs(${arg} - round(${arg})) < 1e-12 THEN round(${arg}) ELSE trunc(${arg}) END`],
    ['ceilz', arg => `ceil(${arg})`],
    ['floorz', arg => `floor(${arg})`],
    ['intz', arg => `trunc(${arg})`],
    ['sign', arg => `sign(${arg})`],
    ['sqrt', arg => `list_extract(list_transform([${arg}], sas_arg -> CASE WHEN sas_arg >= 0 THEN sqrt(sas_arg) END), 1)`],
    ['log', arg => `list_extract(list_transform([${arg}], sas_arg -> CASE WHEN sas_arg > 0 THEN ln(sas_arg) END), 1)`],
    ['log10', arg => `list_extract(list_transform([${arg}], sas_arg -> CASE WHEN sas_arg > 0 THEN log10(sas_arg) END), 1)`],
    ['exp', arg => `exp(${arg})`],
  ]);
  const characterFunctions = new Map([
    ['upcase', 'upper'], ['lowcase', 'lower'], ['strip', 'trim'], ['trimn', 'rtrim'], ['index', 'strpos'],
  ]);
  const finiteNumber = (sql: string) =>
    `list_extract(list_transform([${sql}], sas_result -> CASE WHEN isfinite(sas_result) THEN sas_result END), 1)`;
  const readNumeric = (start: number, minimum = 0, depth = 0): Numeric | undefined => {
    if (depth > 32) return;
    const token = tokenAt(start);
    let left: Numeric | undefined;
    if (token?.type === 'paren_open') {
      const inner = readNumeric(start + 1, 0, depth + 1);
      if (inner && tokenAt(inner.end)?.type === 'paren_close') left = { ...inner, end: inner.end + 1 };
    } else if (token?.type === 'op' && ['+', '-'].includes(token.value) &&
      (tokenAt(start + 1)?.type !== 'number' || tokenAt(start + 2)?.value === '**')) {
      const inner = readNumeric(start + 1, 3, depth + 1);
      if (inner) {
        const sql = `(${token.value}(${inner.sql}))`;
        left = { ...inner, sql, rank: `CASE WHEN ${sql} IS NULL THEN 1 ELSE 28 END`, computed: true };
      }
    } else if (token?.type === 'ident' && tokenAt(start + 1)?.type === 'paren_open') {
      const render = numericFunctions.get(token.value.toLowerCase());
      if (render) {
        const arg = readNumeric(start + 2, 0, depth + 1);
        if (!arg || tokenAt(arg.end)?.type !== 'paren_close') return;
        const sql = finiteNumber(render(arg.sql));
        left = { ...arg, sql, rank: `CASE WHEN ${sql} IS NULL THEN 1 ELSE 28 END`, end: arg.end + 1, computed: true };
      }
    } else if (token && ['ident', 'name_literal'].includes(token.type)) {
      const meta = colMap.get(token.value.toUpperCase());
      if (meta?.rawType === 'numeric' && meta.type === 'number') {
        left = { sql: `CAST(${quoteSqlIdent(meta.name)} AS DOUBLE)`, rank: rankSql(meta), end: start + 1, columns: 1, computed: false };
      }
    } else if (token?.type === 'number' || token?.type === 'op' || token?.type === 'dot_missing') {
      const literal = literalAt(start);
      if (literal?.type === 'number') left = { sql: `CAST(${literal.sql} AS DOUBLE)`, rank: '28', end: literal.end, columns: 0, computed: false };
      if (literal?.missing !== undefined) left = { sql: 'NULL::DOUBLE', rank: String(missingRank(literal.missing)), end: literal.end, columns: 0, computed: false };
    }
    while (left) {
      const operator = tokenAt(left.end);
      const priority = operator?.type === 'op' ? precedence.get(operator.value) : undefined;
      if (priority === undefined || priority < minimum || !operator) break;
      const right = readNumeric(left.end + 1, operator.value === '**' ? priority : priority + 1, depth + 1);
      if (!right) return;
      const rhs = operator.value === '/' ? `NULLIF(${right.sql}, 0)` : right.sql;
      const calculated = operator.value === '**'
        ? `pow(${left.sql}, ${right.sql})`
        : `(${left.sql} ${operator.value} ${rhs})`;
      const sql = finiteNumber(calculated);
      left = { sql, rank: `CASE WHEN ${sql} IS NULL THEN 1 ELSE 28 END`, end: right.end,
        columns: left.columns + right.columns, computed: true };
    }
    return left;
  };

  const numericKey = (value: Numeric) => `ROW(${value.rank}, COALESCE(${value.sql}, 0.0::DOUBLE))`;

  // 第一遍扫描：处理 missing(col)、not missing(col)、^missing(col) 以及 col = . / col ^= . 与 contains / ? / IN 列表
  let inListParenDepth = -1;
  let currentParenDepth = 0;

  for (let p = 0; p < nonWsIndices.length; p++) {
    const idx = nonWsIndices[p];
    if (consumed.has(idx)) {
      continue;
    }
    const tok = rawTokens[idx];

    if (startsPredicate(p)) {
      const left = readNumeric(p);
      if (left) {
        const negated = keywordAt(left.end) === 'not';
        const keyword = left.end + (negated ? 1 : 0);
        const replace = (end: number, predicate: string) => {
          for (let k = idx; k <= nonWsIndices[end - 1]; k++) consumed.add(k);
          out[idx] = negated ? `(NOT (${predicate}))` : `(${predicate})`;
          p = end - 1;
        };
        if (keywordAt(keyword) === 'between') {
          const lower = readNumeric(keyword + 1);
          const upper = lower && keywordAt(lower.end) === 'and' ? readNumeric(lower.end + 1) : undefined;
          if (lower && upper && endsPredicate(upper.end)) {
            // A plain conjunction can be rewritten to BETWEEN by DuckDB's optimizer.
            // Keep the comparisons separate: BETWEEN itself rejects ROW operands.
            const key = numericKey(left);
            replace(upper.end, `CASE WHEN ${key} >= ${numericKey(lower)} THEN ${key} <= ${numericKey(upper)} ELSE FALSE END`);
            continue;
          }
        }
        if (keywordAt(keyword) === 'in' && tokenAt(keyword + 1)?.type === 'paren_open') {
          const keys: string[] = [];
          let cursor = keyword + 2;
          let valid = false;
          while (true) {
            const item = readNumeric(cursor);
            if (!item) break;
            keys.push(numericKey(item));
            cursor = item.end;
            if (tokenAt(cursor)?.type === 'paren_close') { valid = true; break; }
            if (tokenAt(cursor)?.type === 'comma') cursor++;
            else if (nonWsIndices[cursor] === nonWsIndices[cursor - 1] + 1) break;
          }
          if (valid && endsPredicate(cursor + 1)) {
            replace(cursor + 1, `${numericKey(left)} IN (${keys.join(', ')})`);
            continue;
          }
        }
      }
      const operator = left && tokenAt(left.end);
      const op = operator && ['op', 'ident'].includes(operator.type) && comparisonOperators.get(operator.value.toLowerCase());
      const right = left && op ? readNumeric(left.end + 1) : undefined;
      if (left && op && right && endsPredicate(right.end) && (left.computed || right.computed || left.columns + right.columns > 1)) {
        for (let k = idx; k <= nonWsIndices[right.end - 1]; k++) consumed.add(k);
        out[idx] = `(${numericKey(left)} ${op} ${numericKey(right)})`;
        p = right.end - 1;
        continue;
      }
    }

    if (startsPredicate(p)) {
      const left = literalAt(p);
      if (left?.sql !== undefined) {
        const opTok = tokenAt(left.end);
        const op = opTok && ['op', 'ident'].includes(opTok.type) && comparisonOperators.get(opTok.value.toLowerCase());
        const right = tokenAt(left.end + 1);
        const meta = right && ['ident', 'name_literal'].includes(right.type) ? colMap.get(right.value.toUpperCase()) : undefined;
        const normalizedOp = op ? (reverseComparison.get(op) ?? op) : undefined;
        if (
          normalizedOp &&
          meta?.rawType === 'numeric' &&
          meta.type === left.type &&
          endsPredicate(left.end + 2) &&
          (meta.type === 'number' || ['<', '<=', '<>'].includes(normalizedOp))
        ) {
          for (let k = idx; k <= nonWsIndices[left.end + 1]; k++) consumed.add(k);
          out[idx] = numberComparison(meta, normalizedOp, left.sql);
          p = left.end + 1;
          continue;
        }
      }
    }

    if (tok.type === 'dot_missing') {
      const opToken = tokenAt(p + 1);
      const op = opToken && ['op', 'ident'].includes(opToken.type) && comparisonOperators.get(opToken.value.toLowerCase());
      const right = tokenAt(p + 2);
      const meta = right && ['ident', 'name_literal'].includes(right.type) ? colMap.get(right.value.toUpperCase()) : undefined;
      if (op && meta && startsPredicate(p) && endsPredicate(p + 3)) {
        for (let k = idx; k <= nonWsIndices[p + 2]; k++) consumed.add(k);
        out[idx] = missingComparison(meta, reverseComparison.get(op) ?? op, tok.value);
        p += 2;
        continue;
      }
    }

    if (tok.type === 'paren_open') {
      currentParenDepth++;
    } else if (tok.type === 'paren_close') {
      if (currentParenDepth === inListParenDepth) {
        inListParenDepth = -1;
      }
      currentParenDepth = Math.max(0, currentParenDepth - 1);
    }

    // 1. 检测 (^ | ~ | ¬ | not)? missing ( col )
    const isNegPrefix =
      (tok.type === 'op' && ['^', '~', '¬'].includes(tok.value)) ||
      (tok.type === 'ident' && tok.value.toLowerCase() === 'not');

    const missingTokPos = isNegPrefix ? p + 1 : p;
    if (missingTokPos + 3 < nonWsIndices.length) {
      const mIdx = nonWsIndices[missingTokPos];
      const openIdx = nonWsIndices[missingTokPos + 1];
      const argIdx = nonWsIndices[missingTokPos + 2];
      const closeIdx = nonWsIndices[missingTokPos + 3];

      if (
        rawTokens[mIdx].type === 'ident' &&
        ['missing', 'ismissing'].includes(rawTokens[mIdx].value.toLowerCase()) &&
        rawTokens[openIdx].type === 'paren_open' &&
        (rawTokens[argIdx].type === 'ident' || rawTokens[argIdx].type === 'name_literal') &&
        rawTokens[closeIdx].type === 'paren_close'
      ) {
        const colCandidate = rawTokens[argIdx].value;
        const meta = colMap.get(colCandidate.toUpperCase());
        const quotedCol = quoteSqlIdent(meta ? meta.name : colCandidate);
        const isChar = meta?.rawType === 'character' || meta?.type === 'string';

        let sqlFrag: string;
        if (isNegPrefix) {
          sqlFrag = isChar
            ? `(${quotedCol} IS NOT NULL AND TRIM(${quotedCol}, ' ') <> '')`
            : `(${quotedCol} IS NOT NULL)`;
          consumed.add(idx);
        } else {
          sqlFrag = isChar
            ? `(${quotedCol} IS NULL OR TRIM(${quotedCol}, ' ') = '')`
            : `(${quotedCol} IS NULL)`;
        }

        // 清空中间空白与被消费 token
        for (let k = isNegPrefix ? idx : mIdx; k <= closeIdx; k++) {
          consumed.add(k);
          out[k] = '';
        }
        out[isNegPrefix ? idx : mIdx] = sqlFrag;
        p = missingTokPos + 3;
        continue;
      }
    }

    // 2. 检测 col (= | eq | == | ^= | ~= | ¬= | != | <> | ne) . (或 .A~.Z)
    if (
      p + 2 < nonWsIndices.length &&
      (tok.type === 'ident' || tok.type === 'name_literal') &&
      colMap.has(tok.value.toUpperCase())
    ) {
      const opIdx = nonWsIndices[p + 1];
      const rhsIdx = nonWsIndices[p + 2];
      const opTok = rawTokens[opIdx];
      const rhsTok = rawTokens[rhsIdx];
      const opLower = opTok.value.toLowerCase();
      const meta = colMap.get(tok.value.toUpperCase())!;
      const comparison = ['op', 'ident'].includes(opTok.type) ? comparisonOperators.get(opLower) : undefined;
      if (comparison && meta.rawType === 'numeric' && startsPredicate(p)) {
        const right = literalAt(p + 2);
        if (
          right?.sql !== undefined &&
          right.type === meta.type &&
          endsPredicate(right.end) &&
          (meta.type === 'number' || ['<', '<=', '<>'].includes(comparison))
        ) {
          for (let k = idx; k <= nonWsIndices[right.end - 1]; k++) consumed.add(k);
          out[idx] = numberComparison(meta, comparison, right.sql);
          p = right.end - 1;
          continue;
        }
      }
      const col = quoteSqlIdent(meta.name);
      const negated = keywordAt(p + 1) === 'not';
      const keyword = p + (negated ? 2 : 1);
      const replacePredicate = (end: number, sql: string) => {
        for (let k = idx; k <= nonWsIndices[end - 1]; k++) consumed.add(k);
        out[idx] = negated ? `(NOT (${sql}))` : `(${sql})`;
      };

      if (keywordAt(keyword) === 'in' && tokenAt(keyword + 1)?.type === 'paren_open') {
        const items: NonNullable<ReturnType<typeof literalAt>>[] = [];
        let cursor = keyword + 2;
        for (let item = literalAt(cursor); item; item = literalAt(cursor)) {
          items.push(item);
          cursor = item.end;
          if (tokenAt(cursor)?.type === 'comma') {
            cursor++;
            if (!literalAt(cursor)) break;
          } else if (tokenAt(cursor)?.type === 'paren_close') {
            if (items.some(entry => entry.missing !== undefined)) {
              requireNumeric(meta);
              for (const entry of items) requireMatchingLiteral(meta, entry);
              const values = items.flatMap(entry => entry.sql === undefined ? [] : [entry.sql]);
              const matches = [...new Set(items.flatMap(entry => entry.missing === undefined ? [] : [entry.missing]))]
                .map(code => exactMissing(meta, code));
              if (values.length) {
                matches.push(`(${col} IS NOT NULL AND ${col} IN (${values.join(', ')}))`);
              }
              replacePredicate(cursor + 1, matches.join(' OR '));
              p = cursor;
              break;
            }
            break;
          } else if (nonWsIndices[cursor] === nonWsIndices[cursor - 1] + 1) break;
        }
        if (consumed.has(idx)) continue;
      }

      if (keywordAt(keyword) === 'between') {
        const lower = literalAt(keyword + 1);
        const upper = lower && keywordAt(lower.end) === 'and' ? literalAt(lower.end + 1) : undefined;
        if (lower && upper && (lower.missing !== undefined || upper.missing !== undefined)) {
          requireNumeric(meta);
          const following = tokenAt(upper.end);
          if (following && following.type !== 'paren_close' && !['and', 'or'].includes(keywordAt(upper.end))) {
            throw new Error('含缺失码的 BETWEEN 仅支持常量端点。');
          }
          requireMatchingLiteral(meta, lower);
          requireMatchingLiteral(meta, upper);
          const low = lower.missing !== undefined ? `${rankSql(meta)} >= ${missingRank(lower.missing)}` : `(${col} IS NOT NULL AND ${col} >= ${lower.sql})`;
          const high = upper.missing !== undefined ? `${rankSql(meta)} <= ${missingRank(upper.missing)}` : `(${col} IS NULL OR ${col} <= ${upper.sql})`;
          replacePredicate(upper.end, `${low} AND ${high}`);
          p = upper.end - 1;
          continue;
        }
      }

      if (rhsTok.type === 'dot_missing') {
        const comparison = comparisonOperators.get(opLower);
        if (comparison && ['op', 'ident'].includes(opTok.type)) {
          if (!startsPredicate(p) || !endsPredicate(p + 3)) {
            throw new Error('含缺失码的直接比较仅支持单个数值变量和缺失字面量。');
          }
          for (let k = idx; k <= rhsIdx; k++) consumed.add(k);
          out[idx] = missingComparison(meta, comparison, rhsTok.value);
          p += 2;
          continue;
        }
      }

      // 3. 检测 SAS 字符串包含 (contains / ?) 与前缀匹配 (=:)
      let isNegStringOp = false;
      let stringOpIdx = opIdx;
      let valPos = p + 2;
      if (
        opTok.type === 'ident' &&
        opLower === 'not' &&
        p + 3 < nonWsIndices.length &&
        ['contains', '?', '=:'].includes(rawTokens[nonWsIndices[p + 2]].value.toLowerCase())
      ) {
        isNegStringOp = true;
        stringOpIdx = nonWsIndices[p + 2];
        valPos = p + 3;
      }

      const cTok = rawTokens[stringOpIdx];
      const isContainsOp =
        (cTok.type === 'ident' && cTok.value.toLowerCase() === 'contains') ||
        (cTok.type === 'op' && cTok.value === '?');
      const isStartsWithOp = cTok.type === 'op' && cTok.value === '=:';
      if (valPos < nonWsIndices.length && (isContainsOp || isStartsWithOp)) {
        const valIdx = nonWsIndices[valPos];
        const valTok = rawTokens[valIdx];
        if (valTok.type === 'single_quote' || valTok.type === 'double_quote') {
          const meta = colMap.get(tok.value.toUpperCase())!;
          const quotedCol = quoteSqlIdent(meta.name);
          const lit = escapeSqlLiteral(valTok.value);
          const fnName = isStartsWithOp ? 'STARTS_WITH' : 'CONTAINS';
          for (let k = idx; k <= valIdx; k++) {
            consumed.add(k);
            out[k] = '';
          }
          out[idx] = isNegStringOp
            ? `NOT ${fnName}(COALESCE(CAST(${quotedCol} AS VARCHAR), ''), ${lit})`
            : `${fnName}(COALESCE(CAST(${quotedCol} AS VARCHAR), ''), ${lit})`;
          p = valPos;
          continue;
        }
      }
    }

    // 4. 检测 IN (...) 列表，开启空格自动补逗号模式: PARAMCD in ("ALT" "AST")
    if (tok.type === 'ident' && tok.value.toLowerCase() === 'in') {
      const nextIdx = findNextNonWs(p);
      if (nextIdx !== -1 && rawTokens[nextIdx].type === 'paren_open') {
        inListParenDepth = currentParenDepth + 1;
      }
    }

    // 在 IN (...) 内部，若相邻两个字面量/数字之间没有逗号，自动插入逗号
    if (
      inListParenDepth !== -1 &&
      currentParenDepth === inListParenDepth &&
      ['single_quote', 'double_quote', 'number', 'sas_date', 'sas_datetime', 'sas_time'].includes(tok.type)
    ) {
      const prevIdx = findPrevNonWs(p);
      if (
        prevIdx !== -1 &&
        ['single_quote', 'double_quote', 'number', 'sas_date', 'sas_datetime', 'sas_time'].includes(
          rawTokens[prevIdx].type
        )
      ) {
        // 在前一个字面量之后追加逗号
        out[prevIdx] = (out[prevIdx] || renderSingleToken(rawTokens[prevIdx], colMap)) + ',';
      }
    }

    const characterFunction = tokenAt(p + 1)?.type === 'paren_open' ? characterFunctions.get(keywordAt(p)) : undefined;
    out[idx] = characterFunction ?? renderSingleToken(tok, colMap);
  }

  // 填充未被消费的空白符
  for (let i = 0; i < rawTokens.length; i++) {
    if (!consumed.has(i) && rawTokens[i].type === 'ws') {
      out[i] = rawTokens[i].value;
    }
  }

  return out.join('').trim();
}

function renderSingleToken(
  tok: Token,
  colMap: Map<string, SasVariableMetadata>
): string {
  switch (tok.type) {
    case 'single_quote':
    case 'double_quote':
      return escapeSqlLiteral(tok.value);

    case 'name_literal':
      return quoteSqlIdent(colMap.get(tok.value.toUpperCase())?.name ?? tok.value);

    case 'sas_date':
    case 'sas_datetime':
    case 'sas_time':
      return renderTemporalLiteral(tok).sql;

    case 'dot_missing':
      throw new Error('缺失码须用于支持的数值变量直接比较、常量 IN 列表或 BETWEEN 范围。');

    case 'op': {
      if (tok.value === '**') {
        throw new Error('幂运算仅支持普通数值表达式的比较、IN 左操作数或 BETWEEN 区间。');
      }
      if (tok.value === '==') {
        return '=';
      }
      if (['^=', '~=', '¬=', '!='].includes(tok.value)) {
        return '<>';
      }
      if (['^', '~', '¬'].includes(tok.value)) {
        return 'NOT ';
      }
      return tok.value;
    }

    case 'ident': {
      const lower = tok.value.toLowerCase();
      // SAS 比较与逻辑助记符（仅当该词不是数据集中的列名时转换，若恰好有列名叫 GT/LE 优先按上下文处理，常规 CDISC 无此冲突）
      if (!colMap.has(tok.value.toUpperCase())) {
        switch (lower) {
          case 'eq':
            return '=';
          case 'ne':
            return '<>';
          case 'gt':
            return '>';
          case 'lt':
            return '<';
          case 'ge':
            return '>=';
          case 'le':
            return '<=';
          case 'and':
            return 'AND';
          case 'or':
            return 'OR';
          case 'not':
            return 'NOT';
          case 'in':
            return 'IN';
          case 'is':
            return 'IS';
          case 'null':
            return 'NULL';
          case 'between':
            return 'BETWEEN';
          case 'like':
            return 'LIKE';
          case 'ilike':
            return 'ILIKE';
        }
      }
      // 如果是当前数据集的列名（支持大小写不敏感输入，如写 paramcd = "ALT" 自动对齐到真实列名 "PARAMCD"）
      const meta = colMap.get(tok.value.toUpperCase());
      if (meta) {
        return quoteSqlIdent(meta.name);
      }
      return tok.value;
    }

    default:
      return tok.value;
  }
}
