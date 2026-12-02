# Trial Dataset Viewer (`.sas7bdat` / `.xpt`) — VS Code 插件架构与开发文档 (v2.0)

> **项目定位**：面向临床统计程序员（SAS / R Programmer）、生物统计师及数据分析师的生产级高性能 VS Code 原生 SAS 数据集（`.sas7bdat`）、传输文件（`.xpt` v5 / `.v8xpt`）及格式目录（`.sas7bcat`）查看、质控比对与 SQL 分析插件。

---

## 1. 背景与核心痛点

在医药临床试验（CDISC SDTM / ADaM）与金融统计领域，`.sas7bdat` 与 `.xpt` 是核心数据交付格式。现有查看工具（如 SAS Universal Viewer、单独启动 R/Python 脚本或轻量级表格插件）在实际研发与质控（QC）中存在以下核心痛点：

1. **大文件卡顿与内存溢出（OOM）**：ADaM 数据集（如 `ADLB`、`ADPC`、`ADAE`）动辄数十万至数百万行，全量加载进前端 JSON 或 WASM 内存文件系统会直接导致 VS Code Webview 崩溃。
2. **变量名（Name）与变量标签（Label）割裂**：CDISC 标准下变量名（如 `AVAL`, `PARAMCD`, `ANRIND`）高度缩写，审阅数据时必须同时对照 Variable Name、Variable Label 及 SAS Format。
3. **快速筛选与跨表关联查询缺失**：日常 QC 需要高频执行复合过滤（如 `USUBJID = '01-001' AND PARAMCD = 'ALT' AND ANL01FL = 'Y'`），甚至需要将 `ADLB` 与 `ADSL` 跨文件 `JOIN` 核对受试者分组与人口学基线。
4. **环境依赖与开箱即用矛盾**：纯 Python 插件在无 Python 环境的受限办公机上无法使用；而在已配置好数据科学环境的机器上，用户又希望能无缝复用已安装的 `pyreadstat` 生态与代码生成。
5. **特殊缺失值、自定义 Format 与多语言编码异常**：SAS 特有的 28 种缺失值（`.`、`._`、`.A` ~ `.Z`）、外部自定义值标签目录（`formats.sas7bcat`）、日期时间数值基准（`1960-01-01`）以及老旧中文数据集编码（Header 误标为 Latin1/ASCII 实际为 GBK/GB18030）经常显示错乱。
6. **Windows 文件占用锁冲突（File Locking）**：传统查看器打开 `.sas7bdat` 后长期持有文件句柄，导致程序员在 SAS 或 R 中重跑脚本输出同名数据集时频繁报错 `ERROR: File WORK/ADAM.ADLB.DATA is in use`。
7. **独立双编程比对（Double Programming QC）繁琐**：临床统计日常核心工作之一是核对 Production 与 QC 两侧生成的同名数据集，缺乏轻量可视化的即点即比工具（类似可视化的 `PROC COMPARE` / R `diffdf`）。

---

## 2. 解析引擎选型与架构设计

针对参考的三个核心开源项目，对其底层能力、性能边界与 VS Code 集成形态进行深度剖析：

### 2.1 三大开源引擎对比分析


| 维度           | [WizardMac/ReadStat](https://github.com/WizardMac/ReadStat)                                                                                        | [dylanmeysmans/duckdb-read-stat](https://github.com/dylanmeysmans/duckdb-read-stat)                                      | [Roche/pyreadstat](https://github.com/Roche/pyreadstat)                                                                       |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| **底层定位**   | 纯 C 语言编写的工业级底层解析库（R `haven`、Python `pyreadstat` 的共同基石）                                                                       | 基于 `ReadStat` 封装的 **DuckDB C++ 扩展**（提供 `read_stat()` 表函数）                                                  | 基于 Cython 封装 `ReadStat` 的 Python 库（由 Roche 维护，医药临床行业标准）                                                   |
| **核心优势**   | 零外部运行时依赖；原生支持自定义流式 I/O 回调（`open`/`seek`/`read`）与偏移量截断（`row_offset`/`row_limit`）；可编译为轻量 **WebAssembly (WASM)** | **天然具备列式 OLAP SQL 引擎能力**；支持毫秒级复杂 `WHERE`、`ORDER BY`、`GROUP BY`、跨文件 `JOIN` 及极速导出 Parquet/CSV | 生态成熟；完整提取深层元数据（变量 Label、Format、`.sas7bcat` 值标签、扩展缺失值范围）；支持多进程并行读取（`num_processes`） |
| **局限性**     | 仅负责流式解析，**无内置查询/排序/聚合引擎**，全表复杂过滤需逐页扫描或上层配合                                                                     | 二进制 `.duckdb_extension` 与 DuckDB 内核版本严格 ABI 绑定，需按目标 OS/CPU 架构分发预编译包                             | 强依赖用户本机 Python 环境及 `pyreadstat` 包，纯前端/无 Python 用户无法开箱即用                                               |
| **插件内角色** | **Tier 3 零依赖跨平台兜底引擎**（兼容 `vscode.dev`）+ **极速文件头/Catalog 元数据提取器**                                                          | **Tier 1 默认主力高性能引擎**：承担百万行级数据集秒开、SQL 过滤、列统计与双表 Diff 比对                                  | **Tier 2 Python 生态增强引擎**：自动探测本地 Python 环境按需启用，支撑复杂 Catalog 与特殊缺失值深度解析                       |

---

### 2.2 推荐架构：**可插拔三级引擎 + 无锁流式桥接（Tiered Engine Architecture）**

采用统一接口 `ISasDataEngine` 下的三级可插拔引擎架构，由 `EngineFactory` 根据运行环境（Desktop vs Web）、本机二进制可用性与用户配置自动调度并支持故障无感降级：

```text
+---------------------------------------------------------------------------------------+
|                             VS Code Extension Host (Node.js / WebWorker)              |
|                                                                                       |
|  +-----------------------------+         +-----------------------------------------+  |
|  | CustomReadonlyEditorProvider| <-----> | DatasetSessionManager (LRU 内存淘汰管理) |  |
|  +--------------+--------------+         +--------------------+--------------------+  |
|                 ^                                             |                       |
|                 | Arrow IPC Buffer + JSON-RPC                 | FileWatchManager      |
|                 | (Zero-Copy Transferable)                    | (无锁读取 & 自动热重载)|
|                 |                        +--------------------+--------------------+  |
|                 |                        |       ISasDataEngine (统一引擎接口)      |  |
|                 |                        +----+---------------+---------------+----+  |
|                 |                             |               |               |       |
|                 |            +----------------+               |               +----+  |
|                 |            v (Tier 1: 默认主力)              v (Tier 2: 生态增强)  |  |
|                 |  +-------------------------+    +----------------------------+   |  |
|                 |  |  DuckDBReadStatEngine   |    |   PyReadStatDaemonEngine   |   |  |
|                 |  | (@duckdb/node-api +     |    | (常驻 Python Worker +       |   |  |
|                 |  |  read_stat.extension +  |    |  pyreadstat + Arrow IPC +  |   |  |
|                 |  |  DatasetDiffService)    |    |  .sas7bcat 完整映射)        |   |  |
|                 |  +-------------------------+    +----------------------------+   |  |
|                 |               | (ABI 不匹配/受限系统自动 Fallback)                |  |
|                 |               +-----------------------------+--------------------+  |
|                 |                                             v (Tier 3: 零依赖保底)   |
|                 |                                 +----------------------------+      |
|                 |                                 |     ReadStatWasmEngine     |      |
|                 |                                 | (Emscripten readstat.wasm  |      |
|                 |                                 |  + 自定义 Seek/Read 流式IO) |      |
|                 |                                 +----------------------------+      |
+-----------------|---------------------------------------------------------------------+
                  v
+---------------------------------------------------------------------------------------+
|                            VS Code Webview (React + Canvas Data Grid)                 |
|  +---------------------------------------------------------------------------------+  |
|  | Toolbar: [Table | Variables | SQL | Diff] [WHERE IntelliSense] [Catalog] [UTF-8]|  |
|  +--------------------------------------------------+------------------------------+  |
|  | Virtualized Canvas Grid (@glideapps/glide-grid)  | Side Drawer (按需切换):       |  |
|  | - 三行临床表头 (Name / Label / SAS Format)        | - Column Inspector (统计/频数)|  |
|  | - 500行/块 LRU 窗口缓存 + AbortController 预取   | - Record Transpose (纵向单行) |  |
|  +--------------------------------------------------+------------------------------+  |
+---------------------------------------------------------------------------------------+
```

#### 三级引擎分工与自动降级链路：

1. **Tier 1 — `DuckDBReadStatEngine`（默认主力引擎）**
   - **原理**：在桌面端插件包中按平台内置 `@duckdb/node-api` 与严格同版本编译的 `read_stat.duckdb_extension`（源自 `dylanmeysmans/duckdb-read-stat`）。
   - **工作流**：
     - **冷启动秒开**：首次打开数据集时，先通过轻量 Header 解析提取完整表头元数据，随后执行分页查询 `SELECT * FROM read_stat('adlb.sas7bdat') LIMIT 500 OFFSET 0`，首屏耗时 **< 30ms** 且读取完毕立即释放文件句柄。
     - **按需物化加速（Lazy Materialization）**：当用户触发全表排序、复杂 `WHERE` 过滤、单列分布统计或双表 Diff 时，引擎将数据载入 DuckDB 内存列式表（超大文件自动启用加密临时目录溢出 `.tmp.duckdb`），随后的百万行聚合查询稳定在 **10~50ms**，且原 `.sas7bdat` 文件处于完全无锁状态。
2. **Tier 2 — `PyReadStatDaemonEngine`（Python 生态增强引擎）**
   - **原理**：通过 `vscode.extensions.getExtension('ms-python.python')` 自动探测工作区 Python 解释器是否装有 `pyreadstat` 与 `pyarrow`。
   - **工作流**：启动单个复用型后台 Python Worker，使用 `pyarrow.RecordBatchStreamWriter` 向 Node 宿主输出二进制流；擅长深度解析复杂的 `formats.sas7bcat`、提取全部 28 种特殊缺失值标签（`missing_ranges`）以及一键向 VS Code Jupyter Notebook 发送分析代码。
3. **Tier 3 — `ReadStatWasmEngine`（纯 WebAssembly 流式零依赖保底引擎）**
   - **原理**：将 `WizardMac/ReadStat` 编译为约 180KB 的 `readstat.wasm`。
   - **核心防 OOM 机制**：**弃用 Emscripten 默认 `MEMFS` 全量文件加载**，改为实现 ReadStat 原生自定义流式 I/O 接口（`open`/`seek`/`read`），每次仅将解析所需的 64KB 数据页（Page）读入缓冲区，配合 `row_offset` 与 `row_limit` 实现 **< 16MB 恒定内存** 浏览 GB 级文件。在 `vscode.dev` 网页端或 Linux 特殊发行版（如老旧 CentOS glibc 不兼容原生模块）时自动无缝接管。

---

### 2.3 文件格式、压缩算法与特性兼容矩阵


| 文件格式 / 特性                        | 扩展名              | Tier 1 (`DuckDB`) | Tier 2 (`pyreadstat`) | Tier 3 (`ReadStat WASM`) | 兼容细节与容错策略                                                                  |
| :--------------------------------------- | :-------------------- | :-----------------: | :---------------------: | :-------------------------: | :------------------------------------------------------------------------------------ |
| **SAS 7~9.4 标准未压缩数据集**         | `.sas7bdat`         |        ✅        |          ✅          |            ✅            | 完整支持 32-bit / 64-bit Header，Little / Big Endian 字节序                         |
| **SAS 字符压缩 (`COMPRESS=CHAR`)**     | `.sas7bdat`         |        ✅        |          ✅          |            ✅            | ReadStat 内核原生支持 RLE（Run-Length Encoding）实时解压                            |
| **SAS 二进制压缩 (`COMPRESS=BINARY`)** | `.sas7bdat`         |        ✅        |          ✅          |            ✅            | ReadStat 内核原生支持 RDC（Ross Data Compression）实时解压                          |
| **SAS XPORT v5 传输文件**              | `.xpt`              |        ✅        |          ✅          |            ✅            | FDA 传统递交格式（8 字符变量名上限，200 字节字符宽度上限）                          |
| **SAS XPORT v8 传输文件**              | `.xpt`, `.v8xpt`    |        ✅        |          ✅          |            ✅            | CDISC 现代递交格式（支持 32 字符长变量名、长 Label 与长文本）                       |
| **SAS Format Catalog 值标签库**        | `.sas7bcat`         |    🔗 协同解析    |          ✅          |            ✅            | Tier 1 通过内置 WASM 解析器读取 `.sas7bcat` 码表并注册为 DuckDB 映射字典            |
| **SAS 扩展缺失值 (`.A`~`.Z`, `._`)**   | `.sas7bdat`, `.xpt` |    🔗 协同解析    |  ✅ (`user_missing`)  | ✅ (`readstat_value_tag`) | 保留缺失值原始 tag 字节，前端以差异化琥珀色徽章渲染                                 |
| **SAS 加密数据集 (`ENCRYPT=YES/AES`)** | `.sas7bdat`         |   🛡️ 预检拦截   |     🛡️ 预检拦截     |       🛡️ 预检拦截       | 文件头预检识别加密标志位，UI 展示明确“不支持受密码加密的数据集”提示，杜绝底层崩溃 |

---

## 3. UI / UX 界面设计规范（深度对标 SAS Viya / SAS Studio 体验）

围绕临床统计（SDTM / ADaM）审阅与双编程 QC 场景，深度融合 **SAS Viya Table Viewer** 的高效交互范式，采用 **“左侧变量勾选侧边栏 + 中央虚拟数据网格 + 右侧统计/转置抽屉”** 的经典三栏弹性布局，并配备 **SAS Viya 双模条件筛选器**。

### 3.1 整体界面布局原型（SAS Viya 风格三栏式 ASCII Wireframe）

```text
+-------------------------------------------------------------------------------------------------------------+
| [☷ 变量栏] [Table] [Variables] [SQL] [🔀 Diff] | 🔍 筛选: PARAMCD in ("ALT" "AST") and ^missing(AVAL) [🪄构建器]|
| [📑 Catalog: formats.sas7bcat ✓] [123/Fmt] [Aa 表头: 三行 v] [🌐 UTF-8 v] [🧹 清除筛选/排序]         [⬇导出] |
+----------------------+--------------------------------------------------------------+-----------------------+
| ☷ 变量清单 (6/48 已选)| 📌 # | 📌 USUBJID  [A] ▲1 ⧩ | PARAMCD     [A] ⧩ | AVAL [#] ▼2 ⧩ | [📊 列分布] [📄 单行] |
| 🔍 搜名称或Label...  |      | Unique Subject ID    | Parameter Code    | Analysis Val  | ------------------ |
| [全选][清空][仅搜结果]|      | $20.                 | $8.               | 8.2           | 变量: AVAL         |
| [All][#Num][AChar]   +------+----------------------+-------------------+---------------+ 缺失: 14 (.:2,.A:12|
| -------------------- | 1    | 01-701-1015          | ALT               |         98.40 | 唯一: 856          |
| [✓] 📌 STUDYID   [A] | 2    | 01-701-1015          | ALT               |         68.00 | ------------------ |
| [✓] 📌 USUBJID   [A] | 3    | 01-701-1015          | AST               |         54.20 | Min:  4.10         |
| [ ]    SUBJID    [A] | 4    | 01-701-1023          | ALT               |         49.10 | Med:  28.50        |
| [ ]    SITEID    [A] | 5    | 01-701-1028          | AST               |         42.00 | Max:  312.00       |
| [✓]    PARAMCD   [A] | ...  | ... (右键单元格支持: 以此值筛选 / 排除此值) ...          | [▁▂▇█▅▃▂▁]         |
| [✓]    PARAM     [A] |                                                                 |                    |
| [✓]    ADT       [D] |      +-----------------------------------+                      |                    |
| [✓]    AVAL      [#] |      | ⧩ 列头快速筛选弹窗 (PARAMCD)       |                      |                    |
| [ ]    ANRLO     [#] |      | 🔍 搜索唯一值...                   |                      |                    |
| [ ]    ANRHI     [#] |      | [✓] ALT (1,240)  [✓] AST (1,238)  |                      |                    |
| [ ]    ANL01FL   [A] |      | [ ] BILI (1,240) [ ] CREAT (1,240)|                      |                    |
| (拖拽手柄可调列顺序) |      +-----------------------------------+                      |                    |
+----------------------+--------------------------------------------------------------+-----------------------+
| 🟢 无锁就绪 | 📁 ADLB (Lab Results) | 10,000 行 (筛选: 245) × 显示 6/48 列 | DuckDB 引擎 | SAS 9.4 | 12ms   |
+-------------------------------------------------------------------------------------------------------------+
```

---

### 3.2 十大关键 UI 组件与行业专属特性设计

#### 1. 左侧变量清单勾选侧边栏（SAS Viya Columns Checklist Sidebar — 支持多方式随时关闭）

完全对齐 SAS Viya / SAS Studio 左侧 Columns 面板的高频操作习惯，同时针对 VS Code 左右分屏写代码场景保证数据区视野最大化：

- **多途径一键关闭与自适应折叠（核心体验保障）**：
  - **显式关闭与胶囊唤醒**：侧边栏标题栏右上角配备独立 `[×]` 关闭按钮；顶部工具栏最左侧常驻 `[☷ 变量栏 (6/48)]` 状态切换按钮——关闭侧边栏后表格立即铺满 100% 宽度，且工具栏胶囊仍高亮提示当前为部分列子集视图（如 `6/48 列`）。
  - **防冲突快捷键与拖拽吸合**：使用局部快捷键 `Alt+V` 随时展开/关闭变量栏（**刻意避开 VS Code 原生切换主资源管理器的 `Ctrl+B` 快捷键冲突**）；向右拖拽分隔条可自由调节宽度（`180px ~ 420px`），向左拖至 `< 120px` 时自动吸合关闭。
  - **分屏智能默认策略**：通过 `sasdatasetsViewer.defaultColumnsSidebarMode` 支持 `"auto"`（Webview 宽度 `>= 900px` 时默认展开，左右分屏窄窗口 `< 900px` 时自动默认收起）、`"expanded"`、`"collapsed"` 或记忆上次状态。
- **即勾即显与底层列裁剪**：勾选或取消勾选变量复选框时，主表格瞬间增删对应列，并在底层驱动 DuckDB 列裁剪（`SELECT "STUDYID", "USUBJID", ...`），在 200+ 列的 `ADSL` / `ADLB` 宽表上大幅降低数据传输量。
- **批量选择快捷动作**：
  - `[全选]` / `[清空]` / `[反选]`；
  - **搜索联动勾选（临床审阅利器）**：在上方输入框搜索关键字（如搜 `"FL"` 找所有 Flag 变量，或搜 `"日期"` / `"Date"`），点击 **`[仅选搜索结果]`** 或 **`[追加勾选结果]`**，1 秒配出目标审阅列组合。
  - **类型胶囊过滤**：一键过滤列表仅看 `[All]`、`[# 数值]`、`[A 字符]`、`[D 日期时间]` 变量。
- **拖拽重排与常用列预设（Column Views）**：在清单中上下拖拽即可改变表格列展示顺序，点击图钉图标 `📌` 冻结列至左侧，并支持保存当前勾选组合为命名视图（如 `核心疗效列视图`）。

#### 2. 列头漏斗快速筛选与多级快速排序（Quick Filter & Multi-Column Sort）

无需编写代码即可完成 80% 的日常交互探索：

- **快速排序（Quick Sort）**：
  - **单列三态切换**：点击表头排序热区，按 `升序 (▲) -> 降序 (▼) -> 取消排序` 循环切换（支持配置数值缺失值 `.` / `.A`~`.Z` 升序时排在最前以对齐 SAS `PROC SORT`，或排在末尾）。
  - **多列组合排序**：按住 `Shift` 依次点击多个列头（例如先点 `USUBJID`，再 `Shift+点击` `PARAMCD` 和 `ADT`），表头显示优先级角标 `▲1`、`▲2`、`▼3`。
- **列头漏斗弹窗筛选（Excel / Viya Style Popover）**：
  - 点击任意列头右侧的 `⧩` 漏斗图标弹出快速筛选面板：
  - **分类/字符列**：通过 DuckDB 毫秒级拉取该列唯一值及频数列表（如 `[✓] ALT (1,240)`），支持搜索勾选、以及 `包含 (Contains)` / `开头是 (Starts with)` / `正则匹配` 规则切换，底部独立提供 `[✓] 仅看空值/缺失值` 快捷开关。
  - **数值/日期列**：提供 `大于`、`小于`、`介于区间 (Between)` 双滑块输入及缺失值（含 `.A`~`.Z`）勾选框。
- **单元格右键极速筛选（Context Menu Filter）**：在表格任意单元格右键，直接提供 **“以此值筛选 (`Filter = 'ALT'`)”**、**“排除此值 (`Filter != 'ALT'`)”**、**“筛选大于/小于此值”**，一步下钻异常数据。

#### 3. SAS Viya 双模条件筛选器（Visual Filter Builder + 常用 SAS `WHERE` 子集）

同时满足偏好图形化交互与偏好手写 SAS 表达式的两类用户，且双向联动：

- **模式 A：SAS Viya 可视化条件树构建器（点击 `[🪄构建器]` 弹出）**：
  - 支持无限层级的 `AND / OR` 逻辑组嵌套，每行通过下拉框选择 **变量（同时显示 Name 与 Label）** → **操作符（等于、不等于、属于列表 In、介于 Between、为空 Is Missing、包含 Contains）** → **候选值下拉/输入**（自动从当前列采样枚举值供点选），点击应用后自动生成可读表达式回填至顶部筛选栏。
- **模式 B：常用 SAS `WHERE` 表达式栏**：
  - 临床 SAS 程序员可直接输入 `PARAMCD = "ALT" and AVAL ^= . and ADT >= "01MAY2023"d` 或 `PARAMCD in ("ALT" "AST")`；而在标准 DuckDB SQL 中，双引号 `"ALT"` 会被当作**列名标识符**报错。
  - 插件内置 **SAS-to-SQL 轻量语法转译器（`sasWhereTranspiler.ts`）**，支持常用比较/逻辑、`IN`、`BETWEEN`、`missing`、字符 `contains`、SAS 缺失码、日期/时间常量，以及已列出的数值和字符函数。它是筛选子集，不承诺完整 SAS WHERE 方言。
- **模式 C：Full SQL Console（`SQL` 视图）**：支持完整 `SELECT ... GROUP BY ... HAVING` 及同目录多数据集 `LEFT JOIN read_stat('adsl.sas7bdat') USING (USUBJID)` 跨表核对。

#### 4. 多层临床表头（Multi-line Clinical Header）

支持 3 种显示模式一键切换（快捷键 `Alt+L`）：

- **Name + Label + Format（默认推荐）**：第一行加粗展示变量名 `USUBJID`、类型图标、排序序号 `▲1` 与漏斗图标 `⧩`；第二行次要字色展示变量标签 `Unique Subject Identifier`；第三行紧凑徽章展示 SAS Format `$20.` / `DATE9.`。
- **Name Only（紧凑模式）**：单行仅展示变量名，悬停 Tooltip 展示完整 Label 与 Format。
- **Label Only（业务/医学审阅模式）**：主显示业务标签，方便非编程背景的医学监察员（MM）与统计师审阅。

#### 5. 变量字典全览视图（Variables Metadata Tab）

- 切换至顶部 `[Variables]` 标签页时，以全屏元数据表展示 `#序号`、`勾选状态`、`Variable Name`、`Variable Label`、`Data Type`、`SAS Format`、`Storage Width (Bytes)`、`Missing %`（支持一键扫描全表各列缺失率与唯一值基数），双击任意变量行可直接跳回主表格并聚焦该列。

#### 6. 右侧变量探查抽屉（Column Inspector Drawer）

单击表头选中列时展开：

- **字符/分类变量**：执行 `GROUP BY` 计算频数与构成比 Top 50 条形图；点击任一分类项（如 `ANRIND = 'HIGH'`）可一键追加至顶部筛选条件。
- **数值/日期变量**：展示有效样本量 `N`、缺失值细分统计（区分系统缺失 `.` 与 `.A`~`.Z` 计数）、均值 `Mean`、标准差 `SD`、五数概括（`Min / Q25 / Median / Q75 / Max`）及交互式分箱直方图。

#### 7. SAS 特殊格式、扩展缺失值、`.sas7bcat` 值标签与编码热切换

- **格式化值 vs 原始值一键切换 (`[123/Fmt]`)**：自动将 SAS 日期/时间偏移数值格式化为 ISO 日期时间字符串，并允许随时切回原始底层浮点数核对精度。
- **关联 `formats.sas7bcat` 值标签映射**：自动探测同级/父级目录 `formats.sas7bcat`，支持 **原始编码 (`1`)**、**解码标签 (`Active Treatment`)** 与 **对照模式 (`1 | Active Treatment`)** 三态切换。
- **28 种缺失值精准区分与编码热切换**：普通缺失 `.` 浅灰显示，特殊缺失 `.A`~`.Z` 琥珀色徽章高亮；编码下拉框支持 `UTF-8` / `GB18030` / `Big5` / `Shift-JIS` / `Windows-1252` 实时热切换。

#### 8. 纵向单行记录检视器（Record / Transpose Drawer）

- 双击任意行号或按空格键，右侧面板切入 **单行纵向转置视图**，按 `序号 | 变量名 | 变量 Label | 格式化值 | 原始底层值` 纵向排列当前观测，支持隐藏未勾选/空值列、字段实时过滤及 `Alt+↑` / `Alt+↓` 逐条翻页。

#### 9. 独立双编程质控比对视图（Dataset Diff / 类 `PROC COMPARE`）

- 支持资源管理器右键两个 `.sas7bdat` / `.xpt` 执行比对，输出 **表级概览卡片**、**变量元数据差异表** 与支持联合主键及 `1e-8` 浮点容差的 **观测级并排高亮比对网格**。

#### 10. 高性能 Canvas 表格与 VS Code 主题深度融合

- 基于 `@glideapps/glide-data-grid` 构建 HTML5 Canvas 网格，支持长文本悬浮预览、框选复制带表头 TSV，并通过 `MutationObserver` 动态提取 VS Code 原生主题 CSS 变量重绘网格。

---

### 3.3 高阶实用拓展功能池（Clinical & Data Productivity Extensions）

基于临床统计编程、TFL 报表质控与监管递交（FDA / NMPA / PMDA）的真实痛点，规划以下高价值拓展模块（可按优先级纳入后续迭代）：

1. **跨数据集“受试者一键穿透追踪”（Cross-Dataset `USUBJID` Drill-through / Patient Profile）**

   - **场景**：审阅 `ADAE` 发现某例受试者（如 `USUBJID = '01-701-1015'`）发生严重不良事件，急需同时核查其人口学基线（`ADSL`）、同期用药（`CM`）、给药暴露（`EX`）与肝肾功化验（`ADLB`）。
   - **体验**：右键单元格中的受试者编号选择 **“跨表追踪该受试者（Drill-through Subject）”**，插件自动扫描同目录及平行 `sdtm/`、`adam/` 目录下的关联数据集，弹窗供勾选目标表后批量打开（或同步已打开标签页）并自动注入 `USUBJID = "01-701-1015"` 筛选条件。
2. **框选区域底部状态栏即时汇总（Excel-style Selection Quick Aggregation）**

   - **场景**：核对 TFL 局部均值、总剂量或计数时，无需打开侧边栏或写 SQL。
   - **体验**：鼠标在表格中拖选任意一片单元格区域后，底部状态栏右侧像 Excel 一样实时浮现选中区域的 **`计数 (Count)`、`有效数值 N`、`缺失数 (Missing)`、`求和 (Sum)`、`均值 (Mean)`、`最小值 (Min)`、`最大值 (Max)`**，单击任一指标即可复制结果。
3. **联合主键唯一性与重复观测质检（Duplicate Key / Grain Checker）**

   - **场景**：SDTM / ADaM 衍生合并（`MERGE` / `JOIN`）最怕键值不唯一导致记录翻倍。
   - **体验**：工具栏提供 `[🔑 查重校验]` 按钮，勾选预期唯一键组合（如 `STUDYID + USUBJID + PARAMCD + AVISITN + ATPTN`），底层通过 DuckDB 窗口函数 `QUALIFY COUNT(*) OVER (PARTITION BY ...) > 1` 在 **20ms 内直接筛出全部重复键异常观测** 并按组交替着色。
4. **轻量交叉频数透视表（Quick `PROC FREQ` / Big N & Small n Crosstab）**

   - **场景**：TFL 质控中最高频的操作是核对分类交叉表（既要算事件例次数 `n`，又要算去重受试者例数 `COUNT(DISTINCT USUBJID)` 及百分比）。
   - **体验**：在弹窗中拖入行变量（如 `AEBODSYS`, `AEDECOD`）、列分组变量（如 `TRT01PN`）与去重受试者键（默认 `USUBJID`），秒级生成 `n (Subjects) [Events]` 交叉汇总表，一键对照报表数字。
5. **对接 CDISC `define.xml` / Excel Spec 规范一致性校验与瘦身建议**

   - **场景**：递交前需核对实际数据集属性是否与编程规格书（`ADaM_Spec.xlsx` 或 `define.xml`）完全一致，并压缩冗余字符列宽。
   - **体验**：导入 Excel Spec 或 `define.xml` 后，自动标红数据集与规范不一致的 **变量缺失/多余、Label 大小写或拼写偏差、Type/Format 冲突、受控术语（Controlled Terminology）码值越界**；同时扫描全表字符列实际最大字节长度（类似 SAS `%trim_length` 宏），给出无损缩减字符宽度与文件体积的量化建议。
6. **FDA / NMPA 递交 `.xpt` 合规性预检（Submission Readiness Quick Check）**

   - **体验**：打开 `.xpt` 文件时支持一键运行监管合规性扫描：检测是否存在变量名 > 8 字符（XPT v5）、Variable Label > 40 字节（尤其警惕 UTF-8 中文占 3 字节导致的截断乱码）、字符值达到 200 字节上限疑似截断、不可见 ASCII 控制字符（`0x00-0x1F`）以及单文件体积逼近 5GB 拆分阈值预警。
7. **与 VS Code `.sas` / `.R` 代码编辑器智能联动（Workspace Hover & Completion）**

   - **体验**：插件可向 VS Code 注册轻量 `HoverProvider`：当程序员在旁边的编辑器编写 `.sas` 或 `.R` 代码并将鼠标悬停在 `adlb` 或 `PARAMCD` 标识符上时，悬浮窗直接展示工作区对应数据集的维度信息、变量 Label、SAS Format 及前 5 个高频取值示例。

---

## 4. 核心技术方案、代码结构与防坑工程实现

### 4.1 生产级项目目录结构

```text
trial-dataset-workbench/
├── package.json                      # 插件清单 (桌面端 main + 网页端 browser 双入口)
├── tsconfig.json
├── build/                            # 跨平台二进制与 WASM 自动化构建脚本
│   ├── lockfile.duckdb.json          # 锁死 @duckdb/node-api 与 read_stat 扩展的精确版本与 SHA256
│   ├── fetch-duckdb-readstat.ts      # 按 target 平台拉取/校验对应架构 .duckdb_extension
│   ├── readstat_wasm_io.c            # C 胶水层：自定义流式 open/seek/read I/O 与缺失值提取
│   └── build-readstat-wasm.sh        # Emscripten 编译 ReadStat -> dist/readstat.wasm
├── python/
│   └── pyreadstat_worker.py          # Tier 2: pyreadstat + pyarrow IPC 常驻守护进程
├── src/
│   ├── extension.ts                  # Node 桌面端激活入口
│   ├── extension.web.ts              # VS Code Web (vscode.dev) 纯 WASM 激活入口
│   ├── editor/
│   │   ├── SasEditorProvider.ts      # Webview 生命周期、CSP 注入与消息总线
│   │   ├── DatasetSessionManager.ts  # 会话池管理与后台闲置 LRU 内存自动回收
│   │   └── FileWatchManager.ts       # 监听磁盘数据集重生成并触发无锁热重载
│   ├── engines/
│   │   ├── ISasDataEngine.ts         # 统一解析、统计与比对引擎接口
│   │   ├── EngineFactory.ts          # 引擎探测、ABI 校验与 Tier 1->2->3 自动优雅降级
│   │   ├── DuckDBEngine.ts           # Tier 1: DuckDB + read_stat + Arrow IPC 输出
│   │   ├── PyReadStatEngine.ts       # Tier 2: Python Worker 进程池通信
│   │   ├── ReadStatWasmEngine.ts     # Tier 3: WASM 流式分页引擎
│   │   ├── CatalogManager.ts         # 解析与缓存 .sas7bcat 值标签映射字典
│   │   ├── sasWhereTranspiler.ts     # 常用 SAS WHERE 子集 -> DuckDB SQL 安全转译器
│   │   └── DatasetDiffService.ts     # 基于 DuckDB 的双数据集元数据与观测级比对服务
│   ├── protocol/
│   │   └── messages.ts               # Ext <-> Webview 强类型协议 (支持 Transferable ArrayBuffer)
│   └── exporters/
│       └── DataExporter.ts           # 流式导出 CSV / Parquet / Excel (.xlsx) 及生成 R/Python 代码
└── webview-ui/                       # React 18 + TypeScript + Vite 前端工程
    ├── src/
    │   ├── App.tsx
    │   ├── components/
    │   │   ├── Toolbar.tsx               # 视图切换、SAS/SQL 智能筛选栏、Catalog/编码控制
    │   │   ├── ColumnsSidebar.tsx        # 左侧 SAS Viya 风格变量勾选清单、搜索联动与列视图预设
    │   │   ├── ColumnFilterPopover.tsx   # 列头漏斗快速筛选弹窗 (唯一值勾选/区间滑块)
    │   │   ├── ViyaFilterBuilderModal.tsx# SAS Viya 可视化 AND/OR 条件树构建器弹窗
    │   │   ├── ClinicalDataGrid.tsx      # Canvas 三行表头虚拟网格 + 多列排序 + 右键筛选
    │   │   ├── VariablesDictionary.tsx   # 变量字典检索、缺失率扫描与列冻结配置
    │   │   ├── ColumnInspector.tsx       # 右侧单列统计卡片、分位数与频数条形图
    │   │   ├── RecordTransposeDrawer.tsx # 纵向单行键值转置检视抽屉
    │   │   ├── SqlConsole.tsx            # 跨表 JOIN SQL 终端视图
    │   │   ├── DatasetDiffView.tsx       # 类 PROC COMPARE 双数据集差异可视化视图
    │   │   └── StatusBar.tsx             # 无锁状态指示器、行列计数与查询耗时栏
    │   ├── hooks/
    │   │   ├── useVirtualDataset.ts      # 500行/块 LRU 缓存、预取与 AbortController 取消控制
    │   │   └── useVsCodeState.ts         # 基于 vscode.getState/setState 的视口状态持久化
    │   └── utils/
    │       ├── arrowDecoder.ts           # 前端 Apache Arrow IPC 零拷贝列式解码器
    │       └── sasFormatters.ts          # SAS 日期时间、数值精度与 Catalog 值标签格式化器
```

---

### 4.2 统一引擎与比对接口定义 (`src/engines/ISasDataEngine.ts`)

```typescript
export type SasFileType = 'sas7bdat' | 'xpt' | 'v8xpt';

export interface SasVariableMetadata {
  index: number;
  name: string;                 // 变量名，如 "AVAL"
  label: string;                // 变量标签，如 "Analysis Value"
  type: 'string' | 'number' | 'date' | 'datetime' | 'time';
  rawType: 'character' | 'numeric';
  sasFormat: string;            // 如 "DATE9.", "$20.", "8.2", "SEXFMT."
  sasInformat?: string;
  storageWidth: number;         // 存储字节宽度
}

export interface SasDatasetMetadata {
  filePath: string;
  fileType: SasFileType;
  datasetName: string;
  datasetLabel: string;
  rowCount: number;
  columnCount: number;
  encoding: string;
  compression?: 'NONE' | 'CHAR (RLE)' | 'BINARY (RDC)';
  createdAt?: string;
  modifiedAt?: string;
  sasRelease?: string;
  engineName: 'duckdb-read-stat' | 'pyreadstat' | 'readstat-wasm';
  variables: SasVariableMetadata[];
}

/** .sas7bcat 解析出的格式字典: formatName -> (rawKey -> label) */
export type FormatCatalogMap = Record<string, Record<string, string>>;

export interface DataQueryRequest {
  requestId: string;
  offset: number;
  limit: number;
  columns?: string[];
  whereClause?: string;
  orderBy?: Array<{ column: string; direction: 'ASC' | 'DESC' }>;
  signal?: AbortSignal;         // 快速滚动时中止过期的排队查询
}

export interface DataQueryResult {
  requestId: string;
  /** 优先采用 Apache Arrow IPC 二进制流零拷贝传输；降级时可用轻量二维数组 */
  arrowBuffer?: Uint8Array;
  rowsFallback?: Record<string, unknown>[];
  /** 特殊缺失值坐标映射: `${rowOffset}:${colIndex}` -> 'A' | 'B' | ... | '_' */
  specialMissingTags?: Record<string, string>;
  totalFilteredRows: number;
  executionTimeMs: number;
}

export interface DatasetDiffOptions {
  baseFilePath: string;         // Production 数据集路径
  compareFilePath: string;      // QC 数据集路径
  keyColumns?: string[];        // 对齐主键，如 ['STUDYID', 'USUBJID', 'AVISITN']
  numericTolerance?: number;    // 浮点比对容差，默认 1e-8
  maxDiffRows?: number;         // 最大返回差异观测数，默认 1000
}

export interface DatasetDiffResult {
  summary: {
    baseRows: number;
    compareRows: number;
    commonColumns: number;
    onlyInBaseColumns: string[];
    onlyInCompareColumns: string[];
    metadataDiffCount: number;
    valueDiffRowCount: number;
    unmatchedBaseKeyCount: number;
    unmatchedCompareKeyCount: number;
  };
  attributeDiffs: Array<{
    column: string;
    property: 'type' | 'storageWidth' | 'label' | 'sasFormat';
    baseValue: string | number;
    compareValue: string | number;
  }>;
  rowDiffs: Array<{
    keyValues: Record<string, unknown>;
    diffs: Array<{ column: string; baseVal: unknown; compareVal: unknown }>;
  }>;
}

export interface ISasDataEngine {
  open(filePath: string, options?: { encoding?: string }): Promise<SasDatasetMetadata>;
  queryRows(request: DataQueryRequest): Promise<DataQueryResult>;
  profileColumn(columnName: string, whereClause?: string): Promise<unknown>;
  attachFormatCatalog?(catalogPath: string, encoding?: string): Promise<FormatCatalogMap>;
  executeSql?(sql: string, limit?: number, offset?: number): Promise<DataQueryResult>;
  compareDatasets?(options: DatasetDiffOptions): Promise<DatasetDiffResult>;
  exportTo(targetPath: string, format: 'csv' | 'parquet' | 'xlsx', whereClause?: string): Promise<void>;
  /** 外部文件重新生成后触发热重载，释放旧缓存并重读 */
  reload(): Promise<SasDatasetMetadata>;
  dispose(): Promise<void>;
}
```

---

### 4.3 关键工程设计：Windows 无锁读取与文件热重载（Zero-Lock & Live Reload）

为彻底避免 SAS / R 重新输出同名数据集时遭遇 `ERROR: File is in use` 排他锁冲突，插件严格遵循以下文件生命周期准则：

1. **短生命周期句柄与快照隔离**：
   - **小于阈值文件（默认 `< 256MB`）**：`DuckDBReadStatEngine` 在 `open()` 阶段直接执行 `CREATE OR REPLACE TEMP TABLE mat_dataset AS SELECT * FROM read_stat($1)`，在 **数十毫秒内完成读取并立即关闭底层 `.sas7bdat` 文件句柄**。此后所有查询完全基于 DuckDB 内存/临时库运行，原磁盘文件处于 100% 无锁空闲状态。
   - **超大文件（`>= 256MB`）**：每次分页查询在独立短连接中读取指定块并立即析构 Table Function 游标，绝不跨空闲周期持有打开的 `FILE*` 描述符。
2. **自动热监听与视口无感恢复（`FileWatchManager.ts`）**：
   - 使用 `vscode.workspace.createFileSystemWatcher` 监听当前打开文件的 `onDidChange` 事件（设置 `300ms` 去抖加上文件写入完成大小稳定检测，防止 SAS 正在写盘中途触发半截读取）。
   - 写入完成后调用 `engine.reload()`，向前端发送 `DATASET_RELOADED` 通知：前端自动保留用户当前的**横向/纵向滚动条偏移量、冻结列、编码选项及 `WHERE` 过滤表达式**，原地刷新最新数据并在右下角状态栏闪烁“已同步最新磁盘数据”。

---

### 4.4 Tier 1: `DuckDBReadStatEngine` 安全转义与 ABI 防御实现

```typescript
import { DuckDBInstance } from '@duckdb/node-api';

/** 安全转义 SQL 标识符（列名/表名），防止双引号注入 */
function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

/** 安全转义 SQL 字符串字面量（Windows/Unix 路径含单引号场景） */
function quoteLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

export class DuckDBReadStatEngine implements ISasDataEngine {
  private db: DuckDBInstance | null = null;
  private filePath = '';
  private isMaterialized = false;

  constructor(private readonly extensionBinaryPath: string) {}

  async open(filePath: string, options?: { encoding?: string }): Promise<SasDatasetMetadata> {
    this.filePath = filePath.replace(/\\/g, '/');

    this.db = await DuckDBInstance.create(':memory:', {
      allow_unsigned_extensions: 'true',
      threads: '4',
      // 限制内存上限，超出时自动溢出至系统临时目录，防止撑爆 Extension Host
      max_memory: '2GB',
    });
    const conn = await this.db.connect();

    // 1. 加载经 SHA256 与 DuckDB 内核版本严格匹配的 read_stat.duckdb_extension
    // 若抛出 ABI mismatch 异常，上层 EngineFactory 捕获并自动无缝切换至 Tier 2 / Tier 3
    await conn.run(`LOAD ${quoteLiteral(this.extensionBinaryPath.replace(/\\/g, '/'))};`);

    // 2. 小于 256MB 直接物化至内存表以立即释放磁盘文件锁；超大文件创建零拷贝视图
    const stat = await import('fs/promises').then(fs => fs.stat(filePath));
    if (stat.size < 256 * 1024 * 1024) {
      await conn.run(`
        CREATE OR REPLACE TEMP TABLE current_dataset AS
        SELECT * FROM read_stat(${quoteLiteral(this.filePath)});
      `);
      this.isMaterialized = true;
    } else {
      await conn.run(`
        CREATE OR REPLACE VIEW current_dataset AS
        SELECT * FROM read_stat(${quoteLiteral(this.filePath)});
      `);
      this.isMaterialized = false;
    }

    // 3. 开启安全防护：禁止自定义 SQL 通过 COPY TO 等指令意外覆盖用户工作区文件
    await conn.run(`SET enable_external_access = false;`);

    // 4. 合并 ReadStat Header 提取的完整 Label、Format 与压缩标志并返回
    return this.extractFullMetadata(options?.encoding);
  }

  async queryRows(req: DataQueryRequest): Promise<DataQueryResult> {
    const start = performance.now();
    const conn = await this.db!.connect();

    const cols = req.columns?.length
      ? req.columns.map(quoteIdent).join(', ')
      : '*';
    // 使用子查询包裹当前表，避免 WHERE 子句优先级篡改外层分页
    const baseSource = req.whereClause?.trim()
      ? `(SELECT * FROM current_dataset WHERE ${req.whereClause})`
      : 'current_dataset';
    const orderBy = req.orderBy?.length
      ? 'ORDER BY ' + req.orderBy.map(o => `${quoteIdent(o.column)} ${o.direction} NULLS LAST`).join(', ')
      : '';

    const countRes = await conn.runAndReadAll(
      `SELECT COUNT(*)::INTEGER AS cnt FROM ${baseSource};`
    );
    const totalFilteredRows = countRes.getRows()[0][0] as number;

    const dataSql = `
      SELECT ${cols}
      FROM ${baseSource}
      ${orderBy}
      LIMIT ${Math.max(0, Math.trunc(req.limit))}
      OFFSET ${Math.max(0, Math.trunc(req.offset))};
    `;
    const reader = await conn.runAndReadAll(dataSql);

    return {
      requestId: req.requestId,
      rowsFallback: reader.getRowObjects(), // 生产实现可替换为 Arrow IPC RecordBatch Buffer
      totalFilteredRows,
      executionTimeMs: Math.round(performance.now() - start),
    };
  }
  // ...其余方法实现
}
```

#### 4.4.1 SAS Viya `WHERE` 语法到 DuckDB SQL 转译器 (`src/engines/sasWhereTranspiler.ts`)

为了支持常见的 SAS 条件表达式，同时兼容标准 SQL `WHERE` 语法，在送入 DuckDB 执行前经过一层词法级转译：


| SAS 原生 `WHERE` 写法示例                         | 标准 SQL 冲突原因                         | 转译后 DuckDB SQL 表达式                                      |
| :-------------------------------------------------- | :------------------------------------------ | :-------------------------------------------------------------- |
| `PARAMCD = "ALT"`                                 | SQL 将双引号 `"ALT"` 视为列名而非字符串   | `"PARAMCD" = 'ALT'`（根据元数据列字典区分列名与字符串字面量） |
| `AVAL ^= .` 或 `AVAL ~= .` 或 `missing(AVAL)`     | SQL 不识别 `^=` / `~=` 及单独的点号 `.`   | `"AVAL" IS NOT NULL` / `"AVAL" IS NULL`                       |
| `^missing(USUBJID)`                               | 字符串列在 SAS 中空串 `""` 也视为 missing | `("USUBJID" IS NOT NULL AND "USUBJID" <> '')`                 |
| `AVAL gt 40 and ANRIND eq "HIGH"`                 | SQL 不支持助记比较符 `eq/ne/gt/lt/ge/le`  | `"AVAL" > 40 AND "ANRIND" = 'HIGH'`                           |
| `PARAMCD in ("ALT" "AST" "BILI")`                 | SAS `IN` 列表允许用空格代替逗号分隔       | `"PARAMCD" IN ('ALT', 'AST', 'BILI')`                         |
| `AETERM contains "HEADACHE"` 或 `AETERM ? "HEAD"` | SQL 无 `contains` / `?` 二元运算符        | `CONTAINS("AETERM", 'HEADACHE')`                              |
| `ADT >= "01MAY2023"d`                             | SAS 特有 `DATE9.` 日期字面量后缀 `d`      | `"ADT" >= DATE '2023-05-01'`                                  |

```typescript
// src/engines/sasWhereTranspiler.ts
import { SasVariableMetadata } from './ISasDataEngine';

export function transpileSasWhereToSql(
  rawExpr: string,
  variables: SasVariableMetadata[]
): string {
  const colMap = new Map(variables.map(v => [v.name.toUpperCase(), v]));
  // 1. 解析 SAS 日期常量: "01MAY2023"d / '01MAY2023'd -> DATE '2023-05-01'
  let sql = replaceSasDateLiterals(rawExpr);

  // 2. 将非已知列名的双引号字面量 "ALT" 安全转换为单引号字符串 'ALT'
  sql = sql.replace(/"([^"]*)"/g, (match, inner: string) => {
    if (colMap.has(inner.toUpperCase())) {
      return `"${colMap.get(inner.toUpperCase())!.name}"`;
    }
    return `'${inner.replace(/'/g, "''")}'`;
  });

  // 3. 转换 missing(col) / ^missing(col) 与 SAS 数值缺失点号 (= . / ^= .)
  sql = replaceMissingExpressions(sql, colMap);

  // 4. 转换助记操作符 (eq/ne/gt/lt/ge/le/^=/~=)、空格分隔 IN 列表与 contains/?
  sql = replaceSasOperators(sql);
  return sql;
}
```

---

### 4.5 Tier 2: `PyReadStatDaemonEngine` 常驻进程与 `.sas7bcat` 深度解析

```python
# python/pyreadstat_worker.py
import pyreadstat
import pyarrow as pa

class SasWorker:
    def load_catalog(self, catalog_path: str, encoding: str = None) -> dict:
        """解析 formats.sas7bcat 并返回变量值标签字典"""
        kwargs = {"encoding": encoding} if encoding else {}
        _, meta = pyreadstat.read_sas7bcat(catalog_path, **kwargs)
        # meta.value_labels 结构: {'SEXFMT': {1: 'Male', 2: 'Female'}, ...}
        return {
            fmt_name: {str(k): str(v) for k, v in mapping.items()}
            for fmt_name, mapping in (meta.value_labels or {}).items()
        }

    def read_arrow_slice(self, file_path: str, offset: int, limit: int, encoding: str = None) -> bytes:
        """按偏移量分页读取并序列化为 Apache Arrow IPC 二进制流返回给 Node.js"""
        ext = file_path.lower().rsplit('.', 1)[-1]
        read_fn = pyreadstat.read_xport if ext in ('xpt', 'v8xpt') else pyreadstat.read_sas7bdat
        kwargs = {
            "row_offset": offset,
            "row_limit": limit,
            "user_missing": True,  # 保留 .A ~ .Z 扩展缺失值
        }
        if encoding and encoding != "auto":
            kwargs["encoding"] = encoding

        df, meta = read_fn(file_path, **kwargs)
        table = pa.Table.from_pandas(df, preserve_index=False)
        sink = pa.BufferOutputStream()
        with pa.ipc.new_stream(sink, table.schema) as writer:
            writer.write_table(table)
        return sink.getvalue().to_pybytes()
```

---

### 4.6 ReadStat WASM：Node 随机读取分页

已实现独立 Node 分页引擎 [ReadStatWasmEngine](src/engines/ReadStatWasmEngine.ts) 与 [C I/O 桥](wasm/readstat_bridge.c)。桥接层保持 64 位偏移，支持从起点、当前位置和文件尾寻址，并将请求拆为最多 64 KiB 的宿主读取，直接填入 WASM 内存；不把源文件挂载到 MEMFS。每次操作独立以只读方式打开并关闭文件，文件变更后须重新打开会话。

会话返回元数据与支持列投影的分页函数，保留 SAS 原始值与特殊缺失标签。XPT 首次打开需扫描观测以获得精确行数；非零行偏移不等同于字节级索引，深页仍可能扫描。

构建：检出 ReadStat v1.1.9 到 .wasm-tools/ReadStat（固定提交见 [构建脚本](scripts/build-readstat-wasm.mjs)），激活 Emscripten 4.0.10，执行 **npm run build:wasm**、**npm run test:wasm**。构建输出在 dist/readstat，同时复制 ReadStat 上游许可。

桌面版可将 `sasdatasetsViewer.engine` 设为 `wasm` 并重新打开文件。独立 Worker 执行解析，不启动 Python；提供原序分页、列投影、变量字典和单行检视。筛选、排序、列统计、Catalog 和导出仍需默认的 Python + DuckDB 引擎；未接入 VS Code Web。

---

## 5. Webview 通信、内存配额与安全架构

### 5.1 Apache Arrow IPC 零拷贝与请求取消控制

- **滑动窗口块缓存（Block LRU Cache）**：前端以 `500` 行为一个数据块（Block），在 Webview 内存中维护容量为 `20` 个 Block（10,000 行）的 LRU 缓存池。
- **滚动去抖与过期请求中止**：用户快速拖拽百万行滚动条时，中间掠过的视口块会在 `40ms` 去抖窗口内直接丢弃，已发出的过期 `FETCH_ROWS` 请求通过 `CANCEL_REQUEST` 消息通知后端中止查询，确保当前停靠视口在 **< 25ms** 内优先返回。
- **零拷贝二进制传输**：`Ext -> Webview` 通过 `webview.postMessage({ type: 'ROWS_RESULT', arrowBuffer: buffer.buffer })` 传递二进制缓冲区，前端利用轻量 `@apache-arrow/ts` 直接按列索引读取，避免大宽表 JSON 解析开销。

### 5.2 消息通信协议 (`src/protocol/messages.ts`)


| 方向           | `type`             | `payload` 说明                                                                       |
| :--------------- | :------------------- | :------------------------------------------------------------------------------------- |
| Webview → Ext | `READY`            | Webview 初始化完成，携带 `savedViewportState` 请求首屏元数据与数据块                 |
| Ext → Webview | `INIT_METADATA`    | 返回 `SasDatasetMetadata` 及同目录探测到的候选 `formats.sas7bcat` 路径               |
| Ext → Webview | `DATASET_RELOADED` | 磁盘文件被 SAS/R 更新后推送最新 `SasDatasetMetadata`，触发前端原地热刷新             |
| Webview → Ext | `FETCH_ROWS`       | `{ requestId, offset, limit, columns, whereClause, orderBy }`                        |
| Webview → Ext | `CANCEL_REQUEST`   | `{ requestId }`（快速滚动掠过时取消未完成的分页查询）                                |
| Ext → Webview | `ROWS_RESULT`      | `{ requestId, arrowBuffer, specialMissingTags, totalFilteredRows, executionTimeMs }` |
| Webview → Ext | `ATTACH_CATALOG`   | `{ catalogPath, encoding }`（挂载 `.sas7bcat` 值标签目录）                           |
| Webview → Ext | `RUN_DATASET_DIFF` | `DatasetDiffOptions`（执行 Prod vs QC 双数据集元数据与观测级比对）                   |
| Ext → Webview | `DIFF_RESULT`      | 返回 `DatasetDiffResult` 三级差异报告                                                |
| Webview → Ext | `PROFILE_COLUMN`   | `{ columnName, whereClause }`（请求右侧统计抽屉数据）                                |
| Webview → Ext | `CHANGE_ENCODING`  | `{ encoding }`（热切换字符集重解码）                                                 |
| Webview → Ext | `EXPORT_DATA`      | `{ format: 'csv' | 'parquet' | 'xlsx', whereClause }`                                |

### 5.3 Webview 状态持久化、LRU 内存回收与 CSP 安全规范

- **禁用全局 `retainContextWhenHidden`**：临床程序员常同时打开 10~20 个 SDTM/ADaM 数据集标签页。若开启 `retainContextWhenHidden: true`，每个后台隐藏的 Canvas + React 实例将常驻占用 80~150MB 渲染进程内存。插件改为使用前端 `vscode.setState()` 实时持久化轻量视口状态（`{ scrollRow, scrollCol, pinnedCols, whereClause, orderBy, activeTab, encoding, catalogPath }`，体积 < 2KB），切回标签页时瞬间重建 UI 并从后端会话缓存拉取当前块。
- **后端会话池空闲回收（`DatasetSessionManager.ts`）**：后端对隐藏超过 `10 分钟` 且无活动查询的 `DuckDBInstance` 自动释放内存物化表，仅保留几 KB 的文件头 Metadata，将多标签页总内存严格控制在安全水位内。
- **严格内容安全策略（CSP）**：Webview HTML 强制注入基于随机 `nonce` 的 CSP 头：`default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval';`，杜绝恶意数据集中夹带 HTML/XSS 脚本执行风险。

---

## 6. VS Code 插件配置清单 (`package.json` 完整设计)

支持桌面端（`main`）与网页端（`browser`）双入口，注册自定义只读编辑器与资源管理器右键双表比对菜单：

```json
{
  "name": "trial-dataset-viewer",
  "displayName": "Trial Dataset Viewer",
  "author": { "name": "Albert.Huan" },
  "description": "High-performance SAS (.sas7bdat), XPORT (.xpt/.v8xpt) & Catalog (.sas7bcat) viewer, SQL analyzer, and QC comparator powered by DuckDB, ReadStat, and pyreadstat.",
  "version": "0.2.0",
  "engines": {
    "vscode": "^1.85.0"
  },
  "main": "./dist/extension.js",
  "browser": "./dist/extension.web.js",
  "extensionKind": [
    "workspace",
    "ui"
  ],
  "activationEvents": [
    "onCustomEditor:sasdatasetsViewer.editor"
  ],
  "contributes": {
    "customEditors": [
      {
        "viewType": "sasdatasetsViewer.editor",
        "displayName": "Trial Dataset Viewer",
        "selector": [
          {
            "filenamePattern": "*.{sas7bdat,SAS7BDAT,xpt,XPT,v8xpt,V8XPT}"
          }
        ],
        "priority": "default"
      }
    ],
    "commands": [
      {
        "command": "sasdatasetsViewer.selectForCompare",
        "title": "SAS Viewer: Select Dataset for QC Compare"
      },
      {
        "command": "sasdatasetsViewer.compareWithSelected",
        "title": "SAS Viewer: Compare with Selected Dataset (PROC COMPARE)"
      },
      {
        "command": "sasdatasetsViewer.attachCatalog",
        "title": "SAS Viewer: Attach SAS Format Catalog (.sas7bcat)..."
      },
      {
        "command": "sasdatasetsViewer.exportParquet",
        "title": "SAS Viewer: Export Dataset to Parquet..."
      },
      {
        "command": "sasdatasetsViewer.exportCsv",
        "title": "SAS Viewer: Export Dataset to CSV..."
      },
      {
        "command": "sasdatasetsViewer.copyLoadSnippet",
        "title": "SAS Viewer: Copy R (haven) / Python (pyreadstat) Load Snippet"
      }
    ],
    "menus": {
      "explorer/context": [
        {
          "command": "sasdatasetsViewer.selectForCompare",
          "when": "resourceExtname =~ /\\.(sas7bdat|xpt|v8xpt)$/i",
          "group": "3_compare@1"
        },
        {
          "command": "sasdatasetsViewer.compareWithSelected",
          "when": "resourceExtname =~ /\\.(sas7bdat|xpt|v8xpt)$/i && sasdatasetsViewer.hasSelectedCompareTarget",
          "group": "3_compare@2"
        }
      ]
    },
    "configuration": {
      "title": "Trial Dataset Viewer",
      "properties": {
        "sasdatasetsViewer.preferredEngine": {
          "type": "string",
          "enum": ["auto", "duckdb-read-stat", "pyreadstat", "readstat-wasm"],
          "default": "auto",
          "description": "Preferred engine. 'auto' prioritizes duckdb-read-stat, falling back to pyreadstat or readstat-wasm."
        },
        "sasdatasetsViewer.headerDisplayMode": {
          "type": "string",
          "enum": ["name-label-format", "name-label", "name-only", "label-only"],
          "default": "name-label-format",
          "description": "Default clinical column header display style."
        },
        "sasdatasetsViewer.defaultColumnsSidebarMode": {
          "type": "string",
          "enum": ["auto", "expanded", "collapsed", "remember"],
          "default": "auto",
          "description": "Initial visibility of the left Columns checklist sidebar ('auto' collapses automatically in narrow split views < 900px)."
        },
        "sasdatasetsViewer.autoPinKeyColumns": {
          "type": "array",
          "default": ["STUDYID", "USUBJID"],
          "description": "Automatically pin matching CDISC key columns to the left on open."
        },
        "sasdatasetsViewer.autoDetectFormatCatalog": {
          "type": "boolean",
          "default": true,
          "description": "Automatically detect and prompt to attach formats.sas7bcat in the same or parent folder."
        },
        "sasdatasetsViewer.compareNumericTolerance": {
          "type": "number",
          "default": 1e-8,
          "description": "Default numeric absolute tolerance when comparing two datasets."
        },
        "sasdatasetsViewer.materializeThresholdMB": {
          "type": "number",
          "default": 256,
          "description": "Files smaller than this size (MB) are materialized into DuckDB immediately so the disk file handle is released (Zero-Lock)."
        }
      }
    }
  }
}
```

---

## 7. 跨平台打包与 Marketplace 分发架构（Platform-Specific VSIX）

当前生产引擎由 Python Worker + DuckDB 和 ReadStat WASM 组成，不直接打包 `@duckdb/node-api` 或 `read_stat.duckdb_extension`。Phase 4 使用 VS Code 官方 `vsce --target` 生成目标标识包，平台差异由宿主 Python 环境承担：


| 目标平台标识符 (`vsce --target`) | 运行时组成与状态 |
| :--------------------------------- | :---------------- |
| `universal` / `win32-x64` / `darwin-arm64` / `darwin-x64` / `linux-x64` | 同一份 Python Worker + `readstat.wasm` 运行时，目标字段不同；Phase 4 自动生成并附 SHA256 清单 |
| `web` | 当前没有真正的 Web Extension 入口，暂不发布 |

---

## 8. 黄金测试集（Golden Test Suite）与性能 SLA 基准

### 8.1 自动化回归黄金测试集矩阵

在 `test/fixtures/` 中构建覆盖临床与统计边界场景的标准测试文件集（可通过 R `haven`、Python `pyreadstat` 及 SAS 脚本生成）：

1. **标准 CDISC 数据集**：`dm.sas7bdat`、`adsl.sas7bdat`（200+ 列超宽表）、`adlb.sas7bdat`（长表）、`adae.xpt`（XPT v5）与 `adpc.v8xpt`（XPT v8 长变量名）。
2. **压缩算法验证集**：`comp_char.sas7bdat`（`COMPRESS=CHAR` RLE 压缩）与 `comp_bin.sas7bdat`（`COMPRESS=BINARY` RDC 压缩）。
3. **28 种缺失值全集**：包含 `.`、`._` 以及 `.A` 至 `.Z` 的数值测试表，验证三套引擎缺失值标签一致性。
4. **多语言编码异常集**：包含中文 GB18030（但 Header 编码字段为空或 Latin1）、日文 Shift-JIS、法/德文重音字符的数据集。
5. **Catalog 码表联动集**：配对的 `formats.sas7bcat` 与引用自定义 Format 的数据集。
6. **极端边界与防御集**：0 行空表（仅有表头元数据）、单格超长字符串（32,767 字节长文本）、文件尾部截断损坏表、SAS 加密表（验证友好错误提示不崩溃）以及路径含空格/单引号/中文的文件。

### 8.2 性能 SLA 目标基准（测试基准机：4 核 CPU / 16GB RAM / NVMe SSD）


| 核心操作场景                                       | 测试数据规模                           |     目标响应耗时 (P95)     |     峰值增量内存上限     |
| :--------------------------------------------------- | :--------------------------------------- | :---------------------------: | :------------------------: |
| **冷启动打开并渲染首屏表格**                       | 100 万行 × 50 列 (`~400MB .sas7bdat`) |        **< 150 ms**        | < 80 MB (View 流式模式) |
| **物化完成后执行复合 `WHERE` + `ORDER BY`**        | 100 万行 × 50 列 (Tier 1 DuckDB)      |         **< 45 ms**         |         < 450 MB         |
| **单列频数分布 / 直方图探查 (`Column Inspector`)** | 100 万行单列聚合                       |         **< 35 ms**         |        无显著增长        |
| **双数据集全量比对 (`Dataset Diff`)**              | 50 万行 × 60 列 Prod vs QC 按主键比对 |        **< 600 ms**        |         < 600 MB         |
| **Tier 3 WASM 纯流式跳转至第 90 万行分页**         | 100 万行 × 50 列 (`readstat.wasm`)    |        **< 250 ms**        | **< 20 MB** (恒定页缓冲) |
| **磁盘文件句柄释放延迟（防 `File is in use`）**    | `< 256MB` 数据集打开后                 | **< 500 ms 内完全释放句柄** |            —            |

---

## 9. 迭代开发路线图（Roadmap）

### Phase 1：核心骨架、无锁引擎与 SAS Viya 三栏表格 MVP（Week 1 - 2）

- [x]  搭建 Extension Host (`TypeScript`) + Webview (`React` + `esbuild`) 工程骨架、CustomReadonlyEditorProvider 与 nonce CSP。
- [x]  实现并在 Windows Node 环境回归 ReadStat WASM 与随机读取桥；VS Code 接入、Worker 隔离与 Web 支持待完成，默认插件仍使用 Python + DuckDB。
- [x]  完成左侧 SAS Viya 风格变量勾选清单（支持显式关闭、搜索、勾选与冻结）、快速筛选/排序、条件构建器及框选区域即时汇总的 MVP UI。
- [x]  数据区改用视口大小的 Canvas，表头仍为 DOM。保留冻结列、框选、右键菜单与行号双击；分页仅返回已勾选列，隐藏列仍可参与筛选和排序。
- [x]  框选汇总仅对完整加载且不超过 5,000 格的选区显示统计；后台重载先建立新快照，读取失败时保留上一份快照。
- [x]  用固定版本的 pyreadstat 公开样本回归普通及 RDC 压缩 SAS7BDAT、1960 年前日期及其原始值、7 种特殊缺失标签、筛选范围内的标签计数，以及离散值 Catalog 映射与原始编码保留。运行 `python -m unittest discover -s test -p test_sas_worker.py -v`；样本来源见 `test/fixtures/upstream/README.md`。
- [x]  Windows 后端完成百万行窄表基准：XPT v8 100 万行 × 3 数值列，24 MB，500 行 × 2 列分页，每项 30 次、含 JSON 序列化。打开约 6.65 秒，首屏、末页、筛选加排序的 P95 分别为 2.91、3.16、4.65 毫秒。复测：`python -m scripts.benchmark_million`。不含 Webview、IPC 或帧率；不代表宽表 SLA，后端仍整表物化。
- [x]  Catalog 支持从 `.sas7bcat` 读取离散标签，保留原始值，在刷新时恢复手动挂载。另可挂载从 SAS `PROC FORMAT CNTLOUT=` 导出的 UTF-8 CSV，以处理普通数值/字符区间、开闭端点、`LOW` / `HIGH` / `OTHER` 及显式缺失值规则。CSV 需含 `FMTNAME,TYPE,START,END,LABEL,HLO`，并可提供 `SEXCL,EEXCL,FUZZ`。当前标签用于显示，不重写筛选、排序和导出底层值。
- [x]  Windows 后端补测百万行宽表：`python -m scripts.benchmark_million --columns 50` 生成 100 万行 × 50 数值列的合成 XPT v8（约 400 MB）。打开 11.85 秒；500 行 × 2 列查询的首屏、末页、筛选加排序 P95 分别为 6.07、5.23、7.81 毫秒（每项 30 次，含 JSON 序列化，不含 IPC 和绘制）。打开耗时仍明显超过首屏目标，不作为 SLA 通过的依据。
- [x]  Apache Arrow IPC 传输评估：`npm run benchmark:ipc` 在 Windows 上以 100 万行 × 50 列合成 XPT（约 400 MB）测量真实 Python Worker → Node stdin/stdout 链路（每项 12 次）。500 行 × 2 列平均 5.50 ms（Worker 4.02 ms，Worker 外 1.47 ms）；500 行 × 50 列平均 42.95 ms（28.13 + 14.82 ms，响应约 714 KB）；5,000 行 × 50 列平均 335.32 ms（194.66 + 140.66 ms，响应约 7.2 MB）；筛选加排序的 500 行 × 50 列平均 53.19 ms（36.37 + 16.81 ms）。Worker 外差额包含 Python `json.dumps`、stdout/管道、Node 行读取、`JSON.parse` 和调度，不能单独等同于传输耗时；大页约占总耗时 42%，尚未稳定超过查询和行对象构造，因此暂不引入 Arrow 依赖。生产默认 500 行分页可继续使用；若将来提高页大小或 Webview 消息消费成为瓶颈，再复测并评估 Arrow IPC。
- [x]  Windows VS Code 1.148.0 开发窗口实测：1,000 行 × 18 列 ADLB XPT，DPR 1.25，约 4 秒内纵向滚动 10,000 CSS 像素。WASM：469 次 Canvas 绘制、117.1 次/秒，RAF 帧间隔 P95 8.5 ms；Python：473 次、118.1 次/秒，P95 8.6 ms。这是 Webview Canvas 绘制回调计数，并非 GPU 呈现帧率，也不代表百万行冷翻页。复测脚本：`scripts/benchmark_canvas_windows.ps1`，以 `-Engine wasm` 或 `-Engine python` 运行。
- [x]  400 MB 合成 XPT v8（100 万行 × 50 数值列）的 Python 后端峰值工作集为 1,150,988,288 字节（约 1.07 GiB），加载前约 108.6 MiB；复测打开 14.53 秒。样本生成在子进程中，不计入该测量；未计入 VS Code、Webview 或 WASM 进程，冷打开仍未达到目标。
- [x]  独立 ReadStat WASM 原序浏览已接入桌面编辑器并完成上述 Windows 冒烟测试。Remote-SSH 界面实测后置；复杂 Catalog 的兼容边界见 Phase 2。

### Phase 2：快速筛选/排序、SAS Viya 条件筛选器与临床增强（Week 3 - 4）

- [x]  MVP 已实现列头漏斗快速筛选（`ColumnFilterPopover.tsx`）、Shift 多列组合排序与单元格右键筛选。
- [x]  增加轻量快速筛选条（`QuickFilterBar.tsx`）：按变量下拉选择“包含/开头是/等于/不等于/缺失”，字符列候选值使用当前结果的唯一值列表；生成的条件复用现有 SAS WHERE 转译链并追加到当前筛选。
- [x]  MVP 已实现 SAS Viya 可视化 `AND/OR` 条件构建器（`ViyaFilterBuilderModal.tsx`）与常用 SAS `WHERE` 转译器（`sasWhereTranspiler.ts`）；支持清单见 README，未列出的 SAS 方言不保证兼容。
- [x]  MVP 已实现基础 Column Inspector、纵向单行转置抽屉及字符编码切换入口。筛选或重新加载数据集后，列统计按当前结果重算；过期统计与候选值响应不覆盖新请求。十箱直方图在一次聚合查询中计算，回归断言分箱计数合计等于有效数值数。漏斗搜索输入去抖，追加条件保留逻辑分组。
- [x]  用 SAS 9.4 生成的 SAS7BDAT 验证数值缺失 `.`、`._`、`.A`–`.Z` 共 28 种编码。Canvas 和记录检视保留缺失码；列统计与漏斗分组区分各码；数值统计排除全部缺失。`VALUE = .` 只匹配普通缺失，`VALUE = .A` 只匹配 `.A`，`missing(VALUE)` 匹配所有数值缺失。
- [x]  复制 TSV 保留缺失码；CSV/Parquet 在保留原数据列的同时为每个导出的数值列追加 `<变量名>__sas_missing` 文本列。有效值的标记为空，数值缺失的标记为对应 SAS 编码；如列名冲突则追加下划线。
- [x]  `.sas7bcat` 仍可单独挂载读取离散映射。复杂规则可将 SAS `PROC FORMAT CNTLOUT=` 导出的 UTF-8 CSV 与目录放在同一文件夹且使用相同基本名（如 `formats.sas7bcat` 与 `formats.csv`）；挂载目录时优先使用同名控制表，也可单独挂载 CSV。已验证显式缺失码、开区间、`HIGH` 与 `OTHER`。控制表以源值匹配，仅改变显示，不修改原数据或分组键。
- [x]  单元格右键筛选、排除及复制保留具体数值缺失码，与列统计入口一致；新增覆盖全部 28 种码的表达式回归。
- [x]  数值列直接与缺失字面量比较时支持 `=`, `^=`, `<`, `<=`, `>`, `>=` 及相应助记符（如 `VALUE LE .A`）。默认升序按 `._ < . < .A < … < .Z < 非缺失值`，降序反转；如调整缺失组位置设置，表格及 CSV/Parquet 导出遵循同一设置，组内仍保留缺失码顺序。
- [x]  含 SAS 缺失码的常量筛选支持 `IN`、`NOT IN`、`BETWEEN` 和 `NOT BETWEEN`。常量列表允许逗号或空格分隔；普通数值列可混用缺失码与数值。可视化条件构建器保留数值变量输入中的缺失码。
- [x]  日期、日期时间和时间列的常量列表及区间可混用缺失码和对应的 SAS `d`、`dt`、`t` 字面量；拒绝混用不匹配的类型或无效日期时间。回归测试在 DuckDB 执行表达式并核对命中行。
- [x]  缺失字面量可放在直接比较的任一侧，如 `.A GE VALUE` 等价于 `VALUE LE .A`；不支持的含缺失码算术比较会明确报错。
- [x]  普通数值列与非缺失数值常量的直接比较遵循 SAS 缺失值顺序（所有缺失码均小于任何非缺失数值）。支持常量在任一侧、带符号常量、科学计数法及逻辑取反；回归使用包含全部 28 种缺失码的 SAS 9.4 样本核对命中行。
- [x]  普通数值列之间的比较、括号及基础四则运算表达式比较按 SAS 数值缺失顺序求值。直接比较保留操作数原来的缺失码；算术结果缺失时使用普通缺失，除零也按普通缺失处理。回归覆盖列间比较、计算后比较和全部 28 种缺失码的数据。
- [x]  数值比较表达式支持单参数函数 `ABS`、`SQRT`、`LOG`（自然对数）、`LOG10` 和 `EXP`，可与四则运算及括号组合。支持的函数在输入缺失、定义域无效或结果非有限时产生普通缺失 `.`；通过 DuckDB 回归核对了嵌套函数、缺失码、定义域和溢出的实际命中行。
- [x]  增加单参数 `CEIL`、`FLOOR`、`INT`、`CEILZ`、`FLOORZ`、`INTZ` 和 `SIGN` 数值函数；前三项在与最近整数的距离小于 1e-12 时按该整数处理，`*Z` 变体直接采用 DuckDB 的无容差整数函数。DuckDB 回归覆盖正负数、容差内外边界与缺失输入；SAS 运行时一致性仍待独立验收。
- [x]  普通数值列及已支持的数值表达式可作为 `IN` / `NOT IN` 的左操作数。`BETWEEN` / `NOT BETWEEN` 的被比较值和两端均可使用已支持的数值表达式。比较时保留 SAS 缺失顺序，逻辑取反不会因 SQL NULL 丢失本应命中的观测。
- [x]  `IN` / `NOT IN` 列表项也支持已实现的数值列、数值函数和四则运算／幂运算表达式；每项按 SAS 数值缺失顺序比较，表达式计算产生的缺失归一为普通缺失。该支持仅覆盖插件已实现的数值表达式语法。
- [x]  扩展数值表达式支持 SAS `**` 幂运算（右结合、可嵌套在 `IN` / `BETWEEN` 及列间比较中）；无效、溢出或缺失输入归一为普通缺失 `.`。补充 `UPCASE`、`LOWCASE`、`STRIP`、`TRIMN` 和 `INDEX` 的 DuckDB 安全别名，仅在函数调用位置转换，避免同名数据列被误改写。
- [x]  已明确收敛为常用 SAS WHERE 子集：比较、逻辑、IN/BETWEEN、missing、字符 contains、SAS 缺失码、日期/时间常量及已验证函数。
- [ ]  不实现完整 SAS WHERE 方言；宏变量、数组、子查询、跨表 JOIN、用户自定义函数、完整 DATA step 语义及未列出的函数不在范围内。
- [x]  [SAS 格式标签物化脚本](scripts/materialize_catalog_labels.sas) 可在 SAS 9.4 中直接打开二进制格式目录，由 SAS 对一个指定变量求值，并在新数据集中保留源列和显示标签。已用二进制目录（未提供 CSV 控制表）验证 30 行显示值与 SAS 基准一致。
- [x]  限定 Catalog 支持范围：二进制目录提示仅提取离散标签；CNTLOUT 中识别到 `PICTURE`、`MULTILABEL`、嵌套格式或 `NOTSORTED` 时，整个对应格式不应用标签，其他支持的格式继续显示。插件不独立执行复杂格式；按下表使用 SAS 输出。

| 核对需求 | 处理方式 |
| --- | --- |
| 普通离散值、区间和默认标签 | 挂载 `.sas7bcat` 或优先使用同名 `CNTLOUT` CSV；区间以 CSV 为准。 |
| 嵌套格式或 `PICTURE` 的单个显示结果 | 在能加载所需格式及其依赖的 SAS 环境中，用下方脚本生成显示列。 |
| `MULTILABEL` 分组统计 | 在 SAS 中用支持 `CLASS … / MLF` 的过程生成结果表后打开；一条记录可能计入多个组。 |
| `MULTILABEL` 逐条归属 | 如确有需要，在 SAS 侧另出每行一个“记录键 × 标签”的明细表；现有脚本不生成此表。 |
| `NOTSORTED` 或特定 SAS 过程的分组顺序 | 在目标 SAS 过程中生成最终顺序，并保留顺序号列供查看器排序。 |

#### 直接用 SAS 二进制目录生成显示标签

在有 SAS 9.4 且能读取该目录的平台上，于启动 SAS 前设置以下环境变量，然后以批处理方式运行 [物化脚本](scripts/materialize_catalog_labels.sas)。原数据集和格式目录以只读方式打开；扩展本身不启动 SAS。

| 环境变量 | 填写内容 |
| --- | --- |
| `SAS_VIEWER_INPUT_DIR` | 源数据集所在目录 |
| `SAS_VIEWER_CATALOG_DIR` | 二进制格式目录文件所在目录，可与源目录相同 |
| `SAS_VIEWER_OUTPUT_DIR` | 已存在的输出目录，建议使用新建空目录 |
| `SAS_VIEWER_DATASET` | 源数据集成员名，不含扩展名 |
| `SAS_VIEWER_CATALOG` | 格式目录成员名，不含扩展名 |
| `SAS_VIEWER_VARIABLE` | 已绑定目标 SAS 格式的变量名 |

打开输出目录中的 `viewer_labeled.sas7bdat` 查看结果；原始变量与新增的 `_SAS_DISPLAY_LABEL` 可并排显示。脚本不会覆盖已有的同名输出数据集。

复现 28 种缺失码保真需要先执行 `npm run build:wasm`。构建生成随插件打包的 ReadStat 补充扫描器；Python 读取发现歧义空值时调用它校验 `._`。不包含该构建产物的开发环境可继续使用基础读取，但部分 SAS 编写器生成的 `._` 会被上游 Python 解析器当成普通缺失。验证样本由 [`generate_missing_fixture.sas`](scripts/generate_missing_fixture.sas) 生成。

### Phase 3：数据导出与脚本衔接（Week 5 - 6）

- [x]  MVP 已实现 CSV / Parquet 导出入口及一键复制 R (`haven`) / Python (`pyreadstat`) 读取代码；大数据流式导出与 Excel 格式仍待验证/实现。

### Phase 4：黄金测试集回归与多平台 VSIX 自动化发布（Week 7）

- [x]  构建 8 类黄金回归矩阵，清单在 `test/golden_manifest.json`，由 `npm run test:golden` 统一执行 TypeScript、Node Worker、Python Worker 和零锁重载回归；WASM 交叉引擎由 `npm run test:wasm` 执行。
- [x]  增加 `.vscodeignore` 发布边界和 `npm run package:check` 预检。VSIX 只发布运行时所需的 `package.json`、README、许可证、`dist/extension.js`、`dist/webview.*`、`dist/readstatWorker.cjs`、`dist/readstat/*`、`python/sas_worker.py`。
- [x]  增加 `npm run package:release -- <target>`，生成 `release/github/trial-dataset-viewer-<target>.vsix` 和 SHA256 清单；GitHub Actions 在 `phase4.yml` 执行黄金回归，在 `release.yml` 生成 `universal`、`win32-x64`、`darwin-arm64`、`darwin-x64` 和 `linux-x64` 包并上传 GitHub Release 资产。`web` 暂不发布，因为当前清单没有真正的 Web Extension 入口。
- [x]  当前运行时不直接加载 DuckDB 原生扩展，平台目标包共享 Python + DuckDB + WASM 运行边界，因此本阶段生成 VSIX 目标包和校验清单，不虚构不存在的 DuckDB ABI 二进制产物。

### Phase 5：CDISC Dataset-JSON v1.1 / NDJSON 浏览（进行中）

**目标：**在现有只读表格中查看 CDISC Dataset-JSON v1.1 数据，并保留标准列类型和数据精度。CDISC 已于 2024-12-05 发布 v1.1；实现与测试以 [官方 v1.1 规范](https://cdisc-org.github.io/DataExchange-DatasetJson/doc/dataset-json1-1.html)、[官方 JSON/NDJSON Schema 与示例](https://github.com/cdisc-org/DataExchange-DatasetJson)为准。不得把旧版 Trial Dataset Workbench 的 v1.0.0 导出结构当作 v1.1，也不在本阶段承诺生成合规递交文件。

- [x] **格式识别与打开：**为 `.json` / `.ndjson` 增加明确的「Trial Dataset Viewer: Open Dataset-JSON / NDJSON」命令和资源管理器入口；只有 `datasetJSONVersion` 为 `1.1` 或 `1.1.x` 且结构受支持时才作为临床数据打开，普通 JSON 和 v1.0 不会自动进入查看器。
- [x] **标准元数据映射：**映射单文件单数据集顶层信息及列级 `itemOID`、`name`、`label`、`dataType`、`length`、`targetDataType`、`displayFormat`、`keySequence`。变量字典显示 CDISC 列属性，状态栏保留顶层 Dataset-JSON 元数据。
- [x] **有界读取管道：**NDJSON 按行解析；JSON 使用标准库增量解析器逐行读取 `rows`，避免将完整文件变成前端数组。记录先写入临时磁盘文件，再按 500 行批次导入 DuckDB，以支持元数据字段与 `rows` 的不同排列顺序。
- [x] **类型与精度：**按列声明检查 `string`、`integer`、`decimal`、`float`、`double`、`boolean`、日期/时间及 `URI` 值；数值以精确文本在 Worker、DuckDB 和 Webview 间传递，`decimal` 不转为二进制浮点。日期/时间保留标准字符串，JSON null 显示为空白。
- [x] **结构错误呈现：**检查 v1.1 核心必需字段、已知属性、列定义、行宽、声明类型及 `records` 数量；ISO 8601 时间戳要求秒字段，时区可选，并拒绝无效日历日期；NDJSON 错误报告行号，标准 JSON 错误报告 `rows[index]`。不静默跳过错误行；`rows` 缺省且 `records=0` 的 metadata-only 数据集可打开。
- [x] **官方样本回归：**固定 CDISC 官方仓库中的 SDTM DM 与 ADaM ADSL JSON/NDJSON 样本到 `test/fixtures/datasetjson/cdisc-v1.1/`，四种文件均以真实数据完成打开、元数据读取和分页回归。
- [x] **代表性官方 Schema 与样本验收：**两份官方 JSON 样本通过 `dataset.schema.json`；两份 NDJSON metadata header 使用官方 `dataset-ndjson-schema.json`，并从同仓库配套 Schema 补齐其缺失的 `Column`、`SourceSystem`、`DataTypesEnum` 引用后通过 Draft 2019-09 校验。四个 JSON/NDJSON 文件的完整数据内容均通过查看器打开及分页检查。
- [x] **范围控制：**首版只读，不从 SAS 数据集导出 Dataset-JSON，不提供筛选、排序、统计、Catalog 或导出；可打开表格不等于完整 CDISC 一致性或监管递交验收。
- **运行资源边界：**JSON 解析和行暂存是增量的，但 DuckDB 使用内存数据库保存当前表；大文件最终仍会占用扩展宿主内存，且临时磁盘暂存约与输入记录体量同阶。此版本不宣称零拷贝或端到端低内存。

### Phase 6：R `.rds` 数据框预览（首版已实现）

**目标：**可选支持打开 R 保存的 `.rds` 文件，在现有表格中预览常规 `data.frame`/`tibble`，不要求安装 SAS。RDS 是 R 对象序列化文件，不保证对象一定是二维表；R 不可用或对象不是受支持的表格时，应明确提示。设计参考 Positron 对磁盘文件查看与 R 会话对象查看的分层：RDS 由 R 解释并检查对象类型，再交给表格数据提供层；Positron 原生 Data Explorer 属于可选的宿主集成，不应成为普通 VS Code 用户预览 RDS 的前置条件。参考 [Positron 扩展开发文档](https://positron.posit.co/extension-development.html) 与 [Data Explorer 文档](https://positron.posit.co/data-explorer.html)。

- [x] **运行时探测与设置：**新增 `sasdatasetsViewer.rscriptPath`；为空时 Windows 优先探测 `Program Files\R` 下已安装的最高版本，再回退到 PATH 中的 `Rscript`；其他系统通过 PATH 探测。未找到时给出设置提示，不影响其他格式。扩展将文件路径作为参数交给独立 `Rscript --vanilla` Worker，不拼接进 R 源码。Positron 原生 Data Explorer 尚未接入，仍是可选后续工作。
- [x] **对象边界与列类型：**只接受 `data.frame`（含 `tibble`）；支持 factor、logical、integer/numeric、character、`Date`、`POSIXct` 与 NA。list-column、其他带类列及复杂对象明确拒绝，不使用 `as.data.frame()` 强制转换。
- [x] **与现有查询界面集成：**R Worker 将元数据与行以 JSON Lines 逐条输出，Python Worker 分批写入 DuckDB，复用现有只读表格和分页。RDS 仍由 `readRDS()` 在 R 进程中整体恢复，再复制进扩展侧 DuckDB 内存表；文件达到 256 MiB 时打开前显示内存提示，实际峰值内存可能远大于压缩文件大小。此设计不是磁盘流式随机访问；首版不支持筛选、排序、统计、导出和 Catalog。
- [x] **本机真实 Worker 与数据夹具：**R 4.6.2 集成测试覆盖常见列类型、NA、Unicode/空格路径、空表、零列数据框、list/matrix 列、非表格对象及损坏文件；`scripts/convert_test_data_to_rds.R` 使用 `haven` / `jsonlite` 将 SAS7BDAT、XPT 和 Dataset-JSON 的 DM 数据转换为三份 306 × 25 RDS，并验证真实分页。安装两个 R 包后可用 `Rscript --vanilla scripts/convert_test_data_to_rds.R` 重建。
- [ ] **剩余验收：**其他操作系统的 R/编码回归，以及在 VS Code/Positron 界面中实际打开并检查预览仍待完成；本轮已在两种宿主的隔离配置中成功安装 VSIX。Windows 本机已完成约 8 MB、10,000 × 100 数值 RDS 的加载与首尾分页测量；这不替代跨平台或更大对象验收。
- [x] **范围控制：**只读预览，不执行任意用户 R 代码，不修改/重写 RDS，不承诺还原任意 R 对象或所有类属性。

#### 本轮验收记录（2026-12-02）

- **Phase 5：代表性官方样本验收通过；全量标准一致性不作宣称。**Dataset-JSON 定向测试 11 项通过；CDISC 官方 SDTM DM 与 ADaM ADSL JSON/NDJSON 样本已固定并全部打开、分页。两份 JSON 通过官方 `dataset.schema.json` Draft 2019-09 校验；两份 NDJSON metadata header 通过官方 `dataset-ndjson-schema.json` 校验，校验前依据同仓库的官方 Dataset Schema 为未解析的 `#/$defs/Column`、`SourceSystem`、`DataTypesEnum` 补上引用定义。此操作只修复校验器输入中的引用，不修改样本或标准；其余完整标准矩阵仍未穷尽。
- **Phase 6：本机 R Worker 与代表性规模验收通过；跨平台和宿主 UI 验收未完成。**R 4.6.2 真实 Worker 覆盖常见列类型、NA、中文/Unicode 与空格路径、时区、空表、零列数据框、list/matrix 列拒绝、非表格对象和损坏文件；三份从 SAS7BDAT、XPT、Dataset-JSON 样本转换的 306 × 25 RDS 夹具全部通过分页打开。`test_rds_integration.py` 两项测试通过。另以同一个 8,002,152 字节、10,000 × 100 数值 RDS（未压缩）对比上一版 VSIX Worker 与当前矩阵批处理 Worker：R 4.6.2 下分别为 50.57 秒和 27.58 秒；两版首尾分页结果一致。该基准是本机单次测量，不构成跨平台或更大对象 SLA。此前修复 Windows `C.UTF-8` 路径编码和缺失文件大小导致的非法 JSON。其他操作系统的 R/编码回归和在宿主 UI 内实际打开文件并检查表格渲染仍未验收；VS Code 与 Positron 的隔离配置 CLI 安装均通过。Positron 原生 Data Explorer 集成为可选项。
- **构建与回归：**TypeScript 类型检查、Node 13 项、WASM 5 项、完整 Python 24 项、黄金回归 9 类及 VSIX 包边界检查通过。重新构建的候选 VSIX 包含 19 个运行时文件；在隔离配置中 VS Code 和 Positron 均成功安装 `albert-huan.trial-dataset-workbench@0.1.10`。尚未在宿主 UI 实际打开数据文件检查渲染。候选文件 `release/trial-dataset-workbench-0.1.10-phase56-rds-batch.vsix`，SHA-256：`342431a45c9eab860ad7f9f5de1963489d145ebe2aa6732492ad54aab51ad8fe`。
- **本轮网络与 Schema 证据：**使用 GitHub 官方 `cdisc-org/DataExchange-DatasetJson` 仓库样本及 Schema；本地 `test/datasetjson` 中 26 个 JSON 文件经官方 Dataset Schema 检查均无效（21 个顶层 `label` 类型错误，5 个 `dbLastModifiedDateTime` 不符合模式），不将其冒充为官方有效样本。官方 NDJSON Schema 的原始引用缺口及本轮采用的同源定义解析方式已记录。

#### 发布排除清单

以下路径不会进入 VSIX：`src/**`、`scripts/**`、`test/**`（含 `test/data/**` 与黄金夹具）、`wasm/**`、`.github/**`、`.vscode/**`、`.wasm-tools/**`、`release/**`、`.scratch-sas-mlf/**`、`tmp*/**`、`node_modules/**`、`dist/**/*.map`、`dist/sasWhereTranspiler.mjs`、`**/__pycache__/**`、`**/*.pyc`、`*.vsix`、`package-lock.json`、`ARCHITECTURE_AND_DEVELOPMENT.md`、`tsconfig.json`、`.gitignore` 和 `.vscodeignore`。`npm run package:check` 会同时验证这些禁止路径不存在以及运行时文件齐全。

### 未来计划（暂不排期）

以下均为候选工作，尚未排期，也不构成版本或发布日期承诺；实施前会按需求和验收条件重新确认范围。

- [ ] **Dataset-JSON v1.1 / NDJSON 一致性扩展**：在已通过的官方 SDTM/ADaM 代表性样本基础上，补充更多官方数据集、列类型与元数据组合；覆盖非法版本、缺失或冲突元数据、错误行、截断输入和大文件分页。验收时记录样本来源、Schema 校验结果及明确不支持的结构，不宣称穷尽整个标准。
- [ ] **RDS 跨平台与宿主界面验收**：当前本机 R 4.6.2 Worker 和隔离安装检查已通过。后续验证 Windows、macOS、Linux 的 Rscript 探测、路径和编码行为，并在 VS Code 中实际打开代表性小型及大型数据框检查分页和错误提示；记录峰值内存边界。Positron Data Explorer 继续作为独立可选集成，不作为 VS Code 预览的验收前提。
- [ ] **Dataset Diff 双数据集质控比对**：允许用户明确选择两份数据集；先展示列名、类型及标签等元数据差异，再按用户指定的复合键对齐记录。对重复键、缺失键和不兼容列给出可解释结果；数值差异使用可配置绝对容差（默认 `1e-8`）。验收覆盖相同数据、增删记录、元数据变化、重复键及容差边界，整个流程保持只读。
- [ ] **SQL 分析视图**：允许用户明确选取参与查询的数据集，复用现有 Python + DuckDB 引擎执行只读 SQL 和 `JOIN`。首版范围、可访问表名、结果分页和错误提示需在实现前定稿；验收确认查询不会修改源文件，并覆盖多表关联、空结果和语法错误。
- [x] **Apache Arrow IPC 传输评估**：已完成 Python Worker → Node stdin/stdout 的宽表测量；当前 500 行 × 50 列分页的 Worker 外差额平均约 15 ms，暂不进入 Arrow IPC 改造。完整 VS Code Webview `postMessage` 与 Canvas 绘制仍需独立宿主基准；SQL 分析视图不依赖此项。
