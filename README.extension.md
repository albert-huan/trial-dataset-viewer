# Trial Dataset Viewer

Trial Dataset Viewer 是一款用于 VS Code 的临床数据只读查看扩展，支持 SAS、XPORT、CDISC Dataset-JSON v1.1 和 R 数据框文件。除明确支持的操作外，扩展不会修改数据文件。

**项目地址：**[https://github.com/albert-huan/trial-dataset-viewer](https://github.com/albert-huan/trial-dataset-viewer)

## 支持的数据格式

| 格式 | 打开方式 | 支持范围 |
| --- | --- | --- |
| SAS7BDAT（`.sas7bdat`） | 在 VS Code 中直接打开 | 查看数据和变量元数据；可筛选、排序、统计及导出。 |
| XPORT（`.xpt`、`.v8xpt`） | 在 VS Code 中直接打开 | 查看数据和变量元数据；可筛选、排序、统计及导出。 |
| Dataset-JSON v1.1（`.json`、`.ndjson`） | 默认双击直接在 Trial Dataset Viewer 中打开；也可右键手动选择 **Trial Dataset Viewer: Open Dataset-JSON / NDJSON...** | 只读分页浏览，保留支持的列类型、数值精度及 CDISC 元数据。普通 JSON、v1.0 和不支持的结构不会作为临床数据打开。 |
| RDS（`.rds`） | 默认双击直接在 Trial Dataset Viewer 中打开；也可右键手动选择 **Trial Dataset Viewer: Open RDS Data Frame...** | 只读分页预览 `data.frame` 和 `tibble`，支持 factor、常见原子列、Date、POSIXct 与 NA。复杂列和其他 R 对象会明确拒绝。 |

JSON/NDJSON 和 RDS 默认关联到 Trial Dataset Viewer。若希望某种扩展名继续由 VS Code 文本编辑器或其他编辑器打开，可在设置中修改 **Workbench › Editor: Associations**，将对应模式设为 `default`，例如 `*.json: default` 或 `*.rds: default`。关联也可按扩展名分别调整；右键打开命令仍可手动使用查看器。

## 主要功能

- **切换主题**　在工具栏第二行选择跟随 VS Code（默认）、明亮、暗黑或暖纸。选择自动保存并同步到打开的数据集，不影响其他编辑器。也可在设置中搜索 `sasdatasetsViewer.theme`。
- **浏览数据和变量字典：**表头可显示变量名、Label 和 SAS Format。变量栏支持按名称或标签搜索、选择和冻结列；双击行号可查看该行已选变量。
- **筛选和排序：**可通过列头菜单、单元格右键菜单、快速筛选栏或条件构建器筛选数据，并支持多列排序。快速筛选栏默认收起，可从工具栏按需展开。筛选器兼容常用 SAS 风格条件，包括比较、逻辑组合、列表、区间、缺失值和日期字面量。
- **查看分布和缺失值：**检视栏根据当前结果展示频数、缺失值分组和数值分布。SAS 普通缺失值 `.` 与特殊缺失码 `._`、`.A`–`.Z` 分别保留和显示。
- **核对格式化值：**可切换原始值与格式化值。SAS Format Catalog 可用于显示离散值标签；区间和默认标签可通过 SAS 导出的 CNTLOUT CSV 应用。显示标签不会改写原始数据。
- **复制和导出：**可复制选中单元格为 TSV，或将当前筛选结果及所选列导出为 CSV、Parquet、Excel 工作簿（XLSX）。SAS 数值缺失码会另存为标记列；XLSX 超过单工作表行数限制时会自动拆分工作表。

## 运行模式与依赖

| 模式 | 适用场景 | 能力与限制 |
| --- | --- | --- |
| **Python + DuckDB（默认）** | 需要筛选、排序、统计或导出 | 需要 Python，以及 `pyreadstat`、`duckdb` 和 `pandas`。打开数据时会将整表载入内存。 |
| **ReadStat WASM** | 无需 Python 浏览 SAS/XPORT 文件 | 支持原序分页、列选择、变量字典和单行检视；不支持筛选、排序、列统计、Catalog 或导出。 |

使用 WASM 模式时，在 VS Code 设置中搜索 **Trial Dataset Viewer**，将 `sasdatasetsViewer.engine` 设为 `wasm`，然后关闭并重新打开 SAS/XPORT 文件。Dataset-JSON 和 RDS 仍使用 Python + DuckDB 后端。

`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-x64`、`darwin-arm64` 安装包已内置对应平台的独立 Python 运行时和 `pyreadstat`、`duckdb`、`pandas`；`universal` 安装包同时内置这六份运行时。安装后无需系统 Python 或任何 pip 包，断网也可使用全部功能；详见下文「各平台离线使用」。

RDS 预览还需要本机安装 R。扩展会尝试探测 Windows 上的 R 安装或从 PATH 查找 `Rscript`；也可通过 `sasdatasetsViewer.rscriptPath` 指定其路径。R 会先将完整对象载入内存，随后扩展还会建立查询表，因此实际峰值内存可能明显高于压缩文件大小。RDS 文件达到 256 MiB 时，扩展会在打开前提示内存成本。RDS 预览不受 SAS 引擎设置影响。

## 快速开始

1. 使用 VS Code 1.85 或更高版本。
2. 通过 **Extensions: Install from VSIX...** 安装 VSIX 文件。
3. 如需使用 Python + DuckDB 功能，在扩展所用的 Python 环境中安装依赖（包含内嵌运行时的逐平台包与 `universal` 安装包可跳过此步）：

   ```shell
   python -m pip install pyreadstat duckdb pandas
   ```

   仅使用 SAS/XPORT 的 WASM 浏览模式时，可跳过 Python 依赖。Dataset-JSON、RDS 和默认分析模式需要 Python；RDS 预览还需要 R。
4. 在资源管理器中双击打开 SAS/XPORT、Dataset-JSON 或 RDS 文件；也可右键文件并选择对应的 **Trial Dataset Viewer: Open ...** 命令，或从命令面板执行。

### 各平台离线使用（内嵌 Python 运行时）

内置运行时包含可重定位的 CPython 3.12.16 及固定版本的 `pyreadstat`、`duckdb`、`pandas` 等依赖，无需系统 Python、PATH 中的 Python、pip 或联网：

- `trial-dataset-viewer-win32-x64.vsix` 仅包含 Windows x64 运行时 `runtime/win32-x64/python.exe`，适用于 64 位 Intel/AMD Windows。
- `trial-dataset-viewer-win32-arm64.vsix` 仅包含 Windows ARM64 运行时 `runtime/win32-arm64/python.exe`，适用于 Windows on ARM。
- `trial-dataset-viewer-linux-x64.vsix` 仅包含 Linux x64 运行时 `runtime/linux-x64/bin/python3`，适用于 glibc 2.28 及以上的 x86_64 Linux（如 Ubuntu 20.04/22.04/24.04）。
- `trial-dataset-viewer-linux-arm64.vsix` 仅包含 Linux ARM64 运行时 `runtime/linux-arm64/bin/python3`，适用于 glibc 2.28 及以上的 aarch64 Linux（如 Ubuntu 22.04/24.04 ARM64）。
- `trial-dataset-viewer-darwin-x64.vsix` 仅包含 macOS Intel 运行时 `runtime/darwin-x64/bin/python3`（macOS 10.13 及以上）。
- `trial-dataset-viewer-darwin-arm64.vsix` 仅包含 macOS Apple Silicon 运行时 `runtime/darwin-arm64/bin/python3`（macOS 11 及以上）。
- `trial-dataset-viewer-universal.vsix` 同时包含上述六份运行时，按宿主系统与 CPU 架构自动选择。
- 安装后直接打开 SAS/XPORT、Dataset-JSON 或 RDS 文件即可，逐平台包与 `universal` 包均会优先使用随包运行时。
- 运行时以隔离环境启动：禁用用户 site-packages，忽略外部 `PYTHONPATH`、`PYTHONHOME` 和虚拟环境变量，也不向安装目录写入 `.pyc` 缓存。
- 如需改用其他解释器，在设置中填写 `sasdatasetsViewer.pythonPath`（解释器可执行文件的绝对路径）；留空时才会使用内嵌运行时。显式填写后不会自动回退到内嵌运行时。
- 内嵌运行时覆盖 Windows、Linux、macOS 的 x64 与 ARM64 宿主；其他 CPU 架构，以及按上文直接运行源码或使用未内置运行时的安装包时，仍需自行准备 Python 依赖。通过 Remote-SSH 连接远程主机或使用远程容器时，需在远程主机安装对应平台包（如 `linux-x64`、`linux-arm64`）或 `universal` 包才能使用内嵌运行时。RDS 预览始终还需要可用的 `Rscript`。

### 在 Ubuntu 中隔离安装 Python 依赖（不写入系统 Python）

若使用包含内嵌运行时的逐平台包或 `universal` 安装包，可跳过本节；以下步骤适用于未内置运行时的安装包或希望指定自管解释器的场景。

如果不想向系统 Python 安装包，可以只在用户目录创建独立虚拟环境（需要 Python 3.10+）：

```bash
mkdir -p ~/.local/share/trial-dataset-viewer
python3 -m venv ~/.local/share/trial-dataset-viewer/venv
~/.local/share/trial-dataset-viewer/venv/bin/python -m pip install --upgrade pip
~/.local/share/trial-dataset-viewer/venv/bin/python -m pip install pyreadstat duckdb pandas
~/.local/share/trial-dataset-viewer/venv/bin/python -c "import pyreadstat, duckdb, pandas; print('OK')"
```

确认输出 `OK` 后，在 VS Code 设置中搜索 `sasdatasetsViewer.pythonPath`，填入解释器可执行文件的绝对路径（不是目录，也不要写 `~`）。可执行 `echo "$HOME/.local/share/trial-dataset-viewer/venv/bin/python3"` 获取实际路径，例如：

```json
"sasdatasetsViewer.pythonPath": "/home/你的用户名/.local/share/trial-dataset-viewer/venv/bin/python3"
```

保存后重新打开数据文件生效。全部依赖都只位于用户目录的虚拟环境中，不会修改系统 Python 或系统 site-packages；删除该虚拟环境目录即可移除。

如果 Ubuntu 缺少 `python3-venv` 导致创建虚拟环境失败，可安装 `python3-venv` 后重试；或改用用户级安装（同样不写入系统目录）：`python3 -m pip install --user pyreadstat duckdb pandas`，然后把 `sasdatasetsViewer.pythonPath` 设为 `/usr/bin/python3`。

通过 Remote-SSH 使用远程 Ubuntu 时，扩展运行在远程主机上，请在远程主机创建虚拟环境，并配置远程设置中的 `sasdatasetsViewer.pythonPath`。若远程主机为 x86_64 或 aarch64 Linux 且安装了包含内嵌运行时的对应平台包（`linux-x64`、`linux-arm64` 或 `universal`），则无需手动配置，直接使用内嵌运行时即可。RDS 预览仍需要可用的 `Rscript`（可通过 `sasdatasetsViewer.rscriptPath` 指定）。

## 已知限制

扩展提供只读查看，不支持编辑数据，也不替代完整的 SAS 运行环境。筛选器仅支持部分 SAS 语法，详细兼容范围见仓库中的 `docs/FILTER_WHERE_COMPATIBILITY.md`；单个 WHERE 表达式最多 16,384 个字符。二进制 Format Catalog 不能完整复现所有复杂格式。当前没有 VS Code Web 版本，Remote-SSH 界面尚未完成验证。

## 上游项目与致谢

本项目的实现受益于以下开源工作，特此致谢：

- [WizardMac/ReadStat](https://github.com/WizardMac/ReadStat)：成熟的统计数据格式解析库。本项目将其编译为 WebAssembly，使 SAS/XPORT 文件可在不依赖 Python 的情况下按原始顺序分页浏览，并保留特殊缺失码的识别能力。
- [Roche/pyreadstat](https://github.com/Roche/pyreadstat)：ReadStat 的 Python 绑定。本项目借助其读取 SAS 数据、变量元数据及格式目录中的离散值标签，为默认分析模式提供稳定的数据入口。
- [dylanmeysmans/duckdb-read-stat](https://github.com/dylanmeysmans/duckdb-read-stat)：将统计数据文件接入 DuckDB 的开源扩展，其设计思路为本项目的数据处理架构提供了有益参考。在本项目中，数据读取由 pyreadstat 承担，筛选、排序与统计等查询工作则交由 DuckDB 完成。

**许可证：**[Apache 2.0](LICENSE)\
**作者：**Albert.Huan\
**项目地址：**[https://github.com/albert-huan/trial-dataset-viewer](https://github.com/albert-huan/trial-dataset-viewer)
