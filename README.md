# Trial Dataset Viewer

> 只想了解扩展能做什么？参见[插件功能介绍](README.extension.md)。

在 VS Code 中只读查看临床数据文件：SAS7BDAT、XPT v5/v8、CDISC Dataset-JSON v1.1 JSON/NDJSON，以及 R 保存的 `.rds` data.frame/tibble。Dataset-JSON 与 RDS 通过右键菜单或命令面板明确打开，普通 JSON 不会自动交给临床数据查看器。

运行 `npm run package:release -- universal` 后，可在 `release/github/` 找到通用 VSIX 安装包和 SHA-256 校验清单。当前未发布到 VS Code Marketplace 或 Open VSX。项目采用 [Apache 2.0 许可证](LICENSE)。

## 安装与快速开始

1. 准备 **VS Code 1.85 或以上版本**。使用默认分析引擎时，用准备供扩展使用的 Python 解释器安装以下依赖；Dataset-JSON/NDJSON 和 RDS 预览也需要该 Python 环境。若只浏览 SAS/XPORT 并使用 WASM 原序模式，可跳过 Python 依赖安装。`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-x64`、`darwin-arm64` 安装包已内置对应平台的 Python 运行时与依赖，`universal` 包同时内置这六份运行时，使用这些包可跳过此步并离线使用。无需安装 SAS；只有预览 RDS 时才需要本机 R。

   ```shell
   python -m pip install pyreadstat duckdb pandas
   ```

2. 在 VS Code 命令面板中选择 **Extensions: Install from VSIX…**，选中上面的安装包。
3. 在资源管理器中打开 SAS/XPORT 文件。Dataset-JSON/NDJSON 和 `.rds` 请右键文件，选择对应的 **Trial Dataset Viewer: Open ...** 命令；也可在命令面板运行。RDS 首版只读预览 data.frame/tibble，R 会在内存中恢复完整对象；文件达到 256 MiB 时会先提示内存成本。
4. 如果扩展找不到正确的解释器，在设置中搜索 `sasdatasetsViewer.pythonPath`，填写解释器可执行文件的绝对路径，而不是 Python 安装目录。RDS 预览会自动探测 Windows 上的 R 安装或 PATH 中的 `Rscript`；如需指定版本，在设置中填写 `sasdatasetsViewer.rscriptPath`。

本地窗口使用本机 Python。Remote-SSH 场景中，扩展和 Python 依赖应安装在远程工作区所在主机；Remote-SSH 界面实测尚未完成。

### 查看器主题与首次加载

在工具栏第二行的「主题」下拉框中选择跟随 VS Code（默认）、明亮、暗黑或暖纸。也可以在 VS Code 设置中搜索 `sasdatasetsViewer.theme`，对应值为 `auto`、`light`、`dark`、`sepia`。选择会自动保存并同步到打开的数据集，无需重新加载文件。已有工作区主题设置时更新该设置，否则保存到用户设置。

首次打开 SAS、XPORT 或 Dataset-JSON 时，查看器加载界面的同时开始读取数据。Python 引擎直接由工作进程检查依赖，后续数据集复用该进程。首次导入依赖和读取大文件仍需要时间。底部状态栏的加载耗时统计到元数据就绪为止。

### 各平台离线使用（内嵌 Python 运行时）

打包出的逐平台安装包与 `universal` 安装包均内嵌可重定位的 CPython 3.12.16 运行时与固定版本的 `pyreadstat`、`duckdb`、`pandas` 等依赖（解压后 Windows x64/ARM64 约 137–146 MB、Linux x64/ARM64 约 175–199 MB、macOS x64/ARM64 约 148–203 MB），安装后无需系统 Python、pip 或联网即可使用全部功能。

- `win32-x64` 包包含 `runtime/win32-x64/python.exe`，适用于 64 位 Intel/AMD Windows。
- `win32-arm64` 包包含 `runtime/win32-arm64/python.exe`，适用于 Windows on ARM（ARM64）。
- `linux-x64` 包包含 `runtime/linux-x64/bin/python3`，要求 x86_64 Linux 且 glibc 2.28 及以上（Ubuntu 20.04/22.04/24.04 等）。
- `linux-arm64` 包包含 `runtime/linux-arm64/bin/python3`，要求 aarch64 Linux 且 glibc 2.28 及以上（如 Ubuntu 22.04/24.04 ARM64 服务器）。
- `darwin-x64` 包包含 `runtime/darwin-x64/bin/python3`，适用于 Intel Mac（macOS 10.13 及以上）。
- `darwin-arm64` 包包含 `runtime/darwin-arm64/bin/python3`，适用于 Apple Silicon Mac（macOS 11 及以上）。
- `universal` 包同时包含上述六份运行时，按宿主平台与 CPU 架构自动选择。

扩展按“`sasdatasetsViewer.pythonPath`（显式设置）→ 随包运行时 → VS Code Python 扩展 → PATH”的顺序选择解释器，并以 `PYTHONNOUSERSITE=1`、清除 `PYTHONPATH`/`PYTHONHOME`、禁用字节码写入等方式隔离启动；Linux 与 macOS 上若安装目录丢失可执行位会自动补上 `0755`。内嵌运行时覆盖 Windows、Linux、macOS 的 x64 与 ARM64 宿主；未内置运行时的包、其他架构或按源码运行仍需自行准备 Python 环境。通过 Remote-SSH 连接远程主机或使用远程容器时，需在远程主机安装对应平台包（如 `linux-x64`、`linux-arm64`）或 `universal` 包。RDS 预览仍需要 R。构建步骤见「从源码开发」。

### 在 Ubuntu 中隔离安装 Python 依赖（不写入系统 Python）

若使用包含内嵌运行时的逐平台包或 `universal` 安装包，可跳过本节；以下步骤适用于未内置运行时的安装包或希望指定自管解释器的场景。

如果不希望向系统 Python 安装包，可以只在用户目录创建一个独立虚拟环境。需要 Python 3.10 或更高版本，以及可用的 `python3 -m venv`。

```bash
mkdir -p ~/.local/share/trial-dataset-viewer
python3 -m venv ~/.local/share/trial-dataset-viewer/venv
~/.local/share/trial-dataset-viewer/venv/bin/python -m pip install --upgrade pip
~/.local/share/trial-dataset-viewer/venv/bin/python -m pip install pyreadstat duckdb pandas
~/.local/share/trial-dataset-viewer/venv/bin/python -c "import pyreadstat, duckdb, pandas; print('OK')"
```

最后一条命令输出 `OK` 后，将解释器可执行文件的绝对路径填入扩展设置 `sasdatasetsViewer.pythonPath`（在 VS Code 设置中搜索该名称，或写入 settings.json）。路径不是目录，也不要使用 `~`；可在终端执行 `echo "$HOME/.local/share/trial-dataset-viewer/venv/bin/python3"` 复制实际路径：

```json
"sasdatasetsViewer.pythonPath": "/home/你的用户名/.local/share/trial-dataset-viewer/venv/bin/python3"
```

保存后关闭并重新打开数据集文件即可。依赖只存在于用户目录的虚拟环境中，不会修改系统 Python 或系统 site-packages；删除该目录即可完整移除。

如果 Ubuntu 缺少 `python3-venv`（`python3 -m venv` 报错提示无法安装 pip），可任选其一：

- 安装系统包 `python3-venv` 后重试上述步骤；或
- 若已安装 pip，改用用户级安装（同样不写入系统目录）：
  ```bash
  python3 -m pip install --user pyreadstat duckdb pandas
  ```
  此时将 `sasdatasetsViewer.pythonPath` 设为 `/usr/bin/python3`，并保持该用户启用 Python 的 user site（默认启用）。

若通过 Remote-SSH 连接远程 Ubuntu，扩展运行在远程主机上，应在远程主机上创建虚拟环境，并把 `sasdatasetsViewer.pythonPath` 配置在远程设置中；若远程主机为 x86_64 或 aarch64 Linux 且安装了对应内嵌运行时包（`linux-x64`、`linux-arm64` 或 `universal`），则可直接使用内嵌运行时。RDS 预览仍需要该 Ubuntu 主机上有可用的 `Rscript`（可通过 `sasdatasetsViewer.rscriptPath` 指定）。

## 界面截图

### SAS7BDAT（UTF-8）

打开 ADADAS 数据集后，左侧变量栏可搜索、选择和冻结列，表头可同时显示变量名、标签和格式。工具栏提供快速筛选和 WHERE 条件输入。

![SAS7BDAT 的 UTF-8 浏览界面，显示变量栏、WHERE 工具栏和数据表格](png/sas_u8.png)

<details>
<summary>SAS7BDAT（GB18030）</summary>

同一数据集的 GB18030 编码版本。工具栏的编码选项显示「自动 (GB18030)」，可用来确认查看器采用的解码方式。

![SAS7BDAT 浏览界面，编码选项显示自动识别 GB18030](png/sas_cn.png)

</details>

<details>
<summary>SAS7BDAT（较大数据集）</summary>

浏览包含 59,580 行、23 列的 SDTM 实验室检查（LB）示例。关闭左侧变量栏后，表格可同时显示更多列，便于对照检查结果、单位和参考范围。

![浏览 59,580 行的 SAS7BDAT 实验室检查数据集](png/sas_large.png)

</details>

<details>
<summary>SAS XPORT（XPT）</summary>

在同一表格界面中打开 XPT 版 ADADAS，可查看变量标签和格式化日期。默认分析引擎还提供筛选及 CSV、Parquet 导出。

![SAS XPORT 数据表格，显示变量标签、日期列和导出按钮](png/xpt.png)

</details>

<details>
<summary>CDISC Dataset-JSON v1.1（JSON）</summary>

以只读方式分页浏览 ADSL 示例，表头显示列名、标签与格式，底部状态栏显示记录数、列数和 Dataset-JSON 元数据入口。

![CDISC Dataset-JSON v1.1 的 ADSL 只读浏览界面](png/datasetjson.png)

</details>

<details>
<summary>CDISC Dataset-JSON v1.1（NDJSON）</summary>

同一 ADSL 示例的逐行 JSON 版本。查看器沿用相同的只读分页界面，无需在文本编辑器里逐行查找记录。

![以 NDJSON 格式打开的 ADSL 分页表格](png/ndjson.png)

</details>

<details>
<summary>RDS（R 数据框）</summary>

借助本机 R 读取保存为 RDS 的 SDTM DM 示例，在 VS Code 中只读分页查看记录和变量信息。

![RDS 只读预览界面，展示 SDTM DM 数据和变量栏](png/rds.png)

</details>

## 常用操作

| 需求 | 操作 |
| --- | --- |
| 查看、隐藏或冻结变量 | 打开顶部 **变量栏**，按名称、Label 或 Format 搜索并勾选变量。用面板的 **×** 或工具栏按钮关闭，关闭不会清空勾选。 |
| 快速筛选、排序 | 点击工具栏中的 **快速筛选** 按钮展开筛选栏（默认收起），再选择变量、操作和候选值；也可点列头漏斗勾选取值，或右键单元格按值筛选、排除。单击变量名切换排序，按住 **Shift** 添加多列排序。 |
| 输入组合条件 | 在 **WHERE** 栏输入支持的常用 SAS 风格表达式，也可以用条件构建器组合 AND／OR。 |
| 查看统计和原始值 | 右侧检视栏显示变量频数、缺失值分组和数值分布；双击行号打开单行检视。工具栏可切换格式化值与原始值。 |
| 质控和导出 | 拖选单元格查看状态栏汇总，并复制为 TSV；也可将当前筛选及所选列导出为 CSV、Parquet 或 Excel 工作簿（XLSX）。 |

### 筛选示例

以下示例使用 [ADLB 样本](test/fixtures/adlb.xpt)的变量名。输入 WHERE **栏中的条件**即可，不需要编写 SAS 程序。

不想记 SAS 语法时，点击工具栏中的 **快速筛选** 按钮展开筛选栏（默认收起）：字符列支持“包含文本”和“开头是”，所有列支持“等于”“不等于”“为空/缺失”“非空/非缺失”；候选值会从当前筛选结果中加载到下拉输入框。它生成的条件会追加到已有筛选，复杂场景仍可直接使用 WHERE 栏或条件构建器。

WHERE 栏支持的是一组常用 SAS 风格子集，按类型归纳如下：

| 类型 | 支持的写法 | 示例 / 说明 |
| --- | --- | --- |
| 字面量与列引用 | 列名（大小写不敏感）、名称字面量 `'列名'n`、单引号/双引号字符串、数值、括号 | `'PARAM CD'n = 'ALT'` |
| 逻辑组合 | `AND`、`OR`、`NOT`；前缀否定 `^`、`~`、`¬` | `NOT MISSING(AVAL)`、`^MISSING(USUBJID)` |
| 比较运算 | `=`、`==`、`eq`；`^=`、`~=`、`¬=`、`!=`、`<>`、`ne`；`>`、`>=`、`gt`、`<`、`<=`、`lt`、`le` | `AVAL GE 40` |
| 集合与区间 | `IN` / `NOT IN`（逗号或空格分隔）、`BETWEEN` / `NOT BETWEEN` | `PARAMCD IN ('ALT' 'AST')` |
| 字符匹配 | `contains`、`?`、`not contains`、前缀匹配 `=:`（含 `not =:`）、`LIKE` / `ILIKE` | `AETERM contains 'HEAD'`、`USUBJID =: '01-'` |
| 缺失判断 | `missing()`、`ismissing()`、`not missing()`、`^missing()`、`~missing()`、`¬missing()`；字符空串按缺失处理 | `MISSING(AVAL)` |
| SAS 缺失码 | 数值 `.`、`._`、`.A`–`.Z` 可直接比较，也可用于 `IN` 列表与 `BETWEEN` 区间；缺失码可位于比较左侧 | `AVAL = .A`、`.A GE AVAL`、`AVAL IN (._, .A, 40)` |
| 日期/时间常量 | SAS `d` / `dt` / `t` 字面量，支持两位年份与秒字段 | `"01MAY2023"d`、`"01MAY2023:12:00:00"dt`、`"08:30:00"t` |
| 数值表达式 | `+`、`-`、`*`、`/`、`**` 与括号；函数 `ABS`、`SQRT`、`LOG`、`LOG10`、`EXP`、`CEIL`、`FLOOR`、`INT`、`CEILZ`、`FLOORZ`、`INTZ`、`SIGN` | `ABS(AVAL) > 5` |
| 字符函数 | `UPCASE`、`LOWCASE`、`STRIP`、`TRIMN`、`INDEX` | `UPCASE(PARAMCD) = 'ALT'` |

未列出的 SAS 函数、宏变量、数组、子查询、跨表 JOIN、用户自定义函数和完整 DATA step 语义不在筛选器支持范围内；遇到语法错误时请改用快速筛选或条件构建器。

完整的逐类兼容边界、DuckDB 语义说明及新增语法的验证约定见[WHERE 兼容矩阵](docs/FILTER_WHERE_COMPATIBILITY.md)。筛选条件最多 16,384 个字符。

```sas
PARAMCD IN ('ALT', 'AST') AND AVAL > 40
ADT >= '01MAY2023'd AND NOT MISSING(AVAL)
AVAL = .A
AVAL LE .A
.A GE AVAL
AVAL IN (._, .A, 40)
AVAL NOT BETWEEN ._ AND .Z
ADT IN (.A, '01MAY2023'd)
ADT BETWEEN .A AND '01MAY2023'd
```

普通数值缺失 `.` 与特殊缺失 `._`、`.A`–`.Z` 分开显示和计数。直接比较时，`AVAL = .` 只匹配普通缺失；`MISSING(AVAL)` 则匹配所有数值缺失。默认数值升序为 `._ < . < .A < … < .Z < 非缺失值`。CSV／Parquet 另附缺失码文本列，原数值列保持原类型，不将缺失码混入有效数值。

普通数值列与数值常量直接比较时，缺失值按 SAS 规则排在所有非缺失数值之前。例如，`AVAL < 40` 会包含缺失行；若只需要有效记录，请输入 `NOT MISSING(AVAL) AND AVAL < 40`。这项规则不扩展到任意算术表达式或列与列之间的比较。

### SAS Format Catalog

- **离散值标签**：挂载二进制 `.sas7bcat` 可以显示解析器提取的点标签。仅凭二进制文件无法判断这些标签能否完整复现原格式，不宜作为复杂格式的核对依据。
- **区间和默认标签**：挂载 SAS `PROC FORMAT CNTLOUT=` 导出的 UTF-8 CSV，或将 CSV 放在目录旁并使用相同基本名。插件支持开闭端点、`LOW`／`HIGH`／`OTHER` 和显式缺失码。识别到多标签、嵌套、`PICTURE` 或 `NOTSORTED` 时，跳过整个对应格式并在 Catalog 按钮提示；其他支持的格式仍可用。
- **复杂格式的 SAS 输出**：用[物化脚本](scripts/materialize_catalog_labels.sas)为指定变量生成 `_SAS_DISPLAY_LABEL` 列，然后打开输出数据集核对。若要检查多标签成员关系或复现特定 SAS 过程的分组顺序，应在 SAS 中生成相应的结果表。Catalog 标签本身仅用于显示；筛选、排序、统计和导出依据数据列中的值。

## 大文件与兼容性

数据区由 Canvas 绘制，只渲染可见区域；Python + DuckDB 后端目前仍会在打开时整表加载。分页请求限制为每页 1–1000 行，单页最多 250,000 个单元格，WHERE 表达式最多 16,384 个字符。Windows 上对 **100 万行 × 50 列**、约 **400 MB** 的合成 XPT v8 实测，后端打开约 **11.85 秒**；打开后，返回 500 行 × 2 列的三种查询后端 P95 约 **5–8 毫秒**。结果不含 VS Code 界面绘制和进程通信，也不代表内存上限。WHERE 筛选只支持前文列出的常用子集。

默认 Python + DuckDB 引擎支持分析操作，随包提供的 ReadStat WASM 也用于补扫特殊缺失码。仅需浏览时，可在设置中将 [`sasdatasetsViewer.engine`](package.json:71) 设为 `wasm`，然后重新打开文件：此模式无需 Python，支持原序分页、列投影和单行检视；筛选、排序、列统计、Catalog 和导出仍需切换回 Python 引擎。目前没有 VS Code Web 版本。

Dataset-JSON v1.1 和 Dataset-NDJSON 使用 Python + DuckDB 只读分页；首版保留列级 CDISC 元数据和数值精度，不提供筛选、排序、统计或导出。JSON 会先做 v1.1 版本及结构检查；普通 JSON、旧版 v1.0 和不支持的结构会显示错误，不会静默略过坏行。

## 从源码开发

需要 Node.js、npm 和上述 Python 依赖。在项目根目录执行：

```shell
npm ci
npm run typecheck
npm run build
```

按 **F5** 启动扩展开发宿主。若需运行完整回归或打包带缺失码补扫功能的 VSIX，先按 [WASM 构建说明](ARCHITECTURE_AND_DEVELOPMENT.md:628)准备 ReadStat 和 Emscripten，然后执行：

```shell
npm run build:wasm
npm test
python -m unittest discover -s test -p test_sas_worker.py
python -m unittest discover -s test -p test_dataset_json.py
npm run test:wasm
npm run test:golden
npm run runtime:python:all
npm run package:check -- universal
npm run package:release -- universal
```

`package:release` 将 VSIX 和 SHA-256 校验清单写入 `release/github/`，供本地安装或上传为 GitHub Release 附件。VSIX 只包含运行时文件；测试数据、黄金夹具、源码、构建脚本、CI 配置、WASM 源码、source map、缓存和旧 VSIX 均不会发布。

打包内嵌运行时的安装包前，先准备所需的运行时目录（下载固定版本的 python-build-standalone 与固定版本依赖；`runtime/` 已被 Git 忽略，六份运行时合计约 1 GB）：

```shell
npm run runtime:python:all                     # 准备全部六个目标，等价于 npm run runtime:python -- all
npm run runtime:python -- win32-x64 darwin-arm64
npm run package:check -- universal               # 校验 universal 同时包含六份运行时
npm run package:release -- universal
npm run package:release -- win32-x64
npm run package:release -- win32-arm64
npm run package:release -- linux-x64
npm run package:release -- linux-arm64
npm run package:release -- darwin-x64
npm run package:release -- darwin-arm64
```

`runtime:python` 在当前平台与目标匹配时（如 Windows 上准备 `win32-x64`、Linux x64 上准备 `linux-x64`）直接运行内置解释器安装依赖；其余包括所有跨平台与跨架构目标会使用宿主 Python 与 pip 交叉下载对应 wheel（例如准备 `linux-x64` 时限定 `manylinux_2_28_x86_64` / `manylinux_2_17_x86_64` / `manylinux2014_x86_64` 平台标签，`linux-arm64` 使用 `aarch64` 标签，macOS 使用 `macosx_11_0_arm64` 或 `macosx_10_13_x86_64`）。`win32-arm64` 的 NumPy 固定为 `2.5.5`（上游提供 cp312 `win_arm64` wheel；其余平台仍为 `2.2.4`）。重复执行会复用已准备好的运行时，加 `--force` 可重新生成。缺少运行时，`package:release -- <target>` 会列出缺失文件并要求先运行对应目标；`-- universal` 要求六个目标全部就绪。跨架构/跨平台的 ARM64 与 macOS 运行时在打包机器上只验证目录布局与架构，发布前应在对应真实平台运行一次导入检查。

当前不生成 Web Extension 包，`web` 目标尚未具备真正的 Web 入口。

Git 仓库保留测试代码和夹具来源说明，但不跟踪测试数据。运行上述完整回归前，需要在本地准备相应夹具；GitHub Actions 执行类型检查、WASM 与扩展构建及 VSIX 内容检查。推送与扩展版本一致的 `v*` 标签会触发 GitHub Release 构建。

路线图、协议、测试样本来源与性能基准均见 [架构与开发文档](ARCHITECTURE_AND_DEVELOPMENT.md)。

## 上游项目与致谢

| 仓库 | 与本项目的关系 |
| --- | --- |
| [WizardMac/ReadStat](https://github.com/WizardMac/ReadStat) | 提供底层 SAS 文件解析能力；本项目将其编译为 WASM，用于独立浏览和特殊缺失码补扫，分发时保留上游许可证。 |
| [Roche/pyreadstat](https://github.com/Roche/pyreadstat) | ReadStat 的 Python 封装，是默认分析模式的运行时依赖，负责读取数据、变量元数据和格式目录的离散值标签。 |
| [dylanmeysmans/duckdb-read-stat](https://github.com/dylanmeysmans/duckdb-read-stat) | 为 DuckDB 读取统计数据文件提供参考实现；当前版本不直接依赖或加载该扩展，而是将 pyreadstat 读出的数据交给 DuckDB 查询。 |

**开发者：Albert.Huan**
