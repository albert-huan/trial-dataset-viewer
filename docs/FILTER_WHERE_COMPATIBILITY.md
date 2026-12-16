# SAS 风格 WHERE 筛选兼容范围

查看器把用户输入的 WHERE 条件转成 DuckDB 查询。支持范围以本页和 `src/engines/sasWhereTranspiler.ts` 为准。未列出的 SAS 语法不保证可用，失败时会显示筛选错误。

| 类别 | 支持范围 | 示例 | 备注 |
| --- | --- | --- | --- |
| 变量名 | 按大小写不敏感匹配当前数据集变量；支持 SAS 名称字面量 | `'PARAM CD'n = 'ALT'` | 未知标识符不会自动成为有效变量。 |
| 字面量 | 引号字符串、有限数值、括号 | `AVAL >= -1.5e2` | 字符串单双引号均可，SQL 单引号会正确转义。 |
| 比较 | `=`, `==`, `eq`; `^=`, `~=`, `¬=`, `!=`, `<>`, `ne`; `<`, `<=`, `lt`, `le`, `>`, `>=`, `gt`, `ge` | `PARAMCD eq 'ALT'` | 支持助记符大小写变体。 |
| 逻辑 | `AND`, `OR`, `NOT` 和 `^`, `~`, `¬` 前缀否定 | `NOT MISSING(AVAL) AND AVAL > 0` | 可用括号明确组合顺序。 |
| 集合与区间 | `IN`, `NOT IN`, `BETWEEN`, `NOT BETWEEN` | `PARAMCD IN ('ALT' 'AST')` | 字符串或数值列表支持逗号或空格分隔。 |
| 缺失判断 | `MISSING`, `ISMISSING`，及支持的否定形式 | `^MISSING(USUBJID)` | 字符列的空串和全空格按缺失处理。 |
| SAS 数值缺失码 | `._`, `.`, `.A` 至 `.Z` 的直接比较、常量列表和区间 | `AVAL IN (._, .A, 40)` | 适用于数值变量。直接数值比较按 SAS 缺失值顺序处理。 |
| 日期和时间 | SAS `d`、`dt`、`t` 常量，含支持的两位年份形式 | `ADT >= '01MAY2023'd` | 字面量必须是有效日期或时间，且类型须匹配列。 |
| 字符查找 | `CONTAINS`, `?`, `NOT CONTAINS`, `NOT ?`, `=:` 和 `NOT =:` | `AETERM contains 'HEAD'` | `=:` 表示前缀匹配。 |
| DuckDB 兼容运算 | `LIKE`, `ILIKE`, `IS NULL`, `IS NOT NULL` 和 `||` | `USUBJID LIKE '01-%'` | 采用 DuckDB 的对应表达式语义。 |
| 数值表达式 | `+`, `-`, `*`, `/`, `**`，括号和支持的单参数函数 | `ABS(AVAL) > 5` | 支持 `ABS`, `SQRT`, `LOG`, `LOG10`, `EXP`, `CEIL`, `FLOOR`, `INT`, `CEILZ`, `FLOORZ`, `INTZ`, `SIGN`。 |
| 字符函数 | `UPCASE`, `LOWCASE`, `STRIP`, `TRIMN`, `INDEX` | `UPCASE(PARAMCD) = 'ALT'` | 参数须为当前支持的简单表达式。 |

以下内容不属于兼容范围：宏变量和宏展开、SAS DATA step 语句、数组、子查询、跨数据集 JOIN、用户自定义函数、多参数 SAS 函数、格式化输入函数、完整的 SAS 类型转换规则，以及未在表格中列出的语法。筛选表达式最多 16,384 个字符。需要简单字符串匹配时可使用快速筛选栏，需要组合条件时可使用条件构建器。

## 验证方式

现有表达式回归位于 `test/engine.test.mjs`，测试会检查转译结果，并在适用时交给 DuckDB 执行。新增语法时应同时更新本表和表达式回归。语法转译成功只说明它符合查看器支持的子集，不构成 SAS 运行时一致性认证。
