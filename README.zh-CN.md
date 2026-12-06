<p align="center">
  <img src="docs/readme/brand/betterspice-banner.svg" width="100%" alt="BetterSPICE，实时电路仿真器">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

> **修改版分支，非官方发布。** 本副本由 [cutelolly/BetterSPICE](https://github.com/cutelolly/BetterSPICE) 维护。原作者与许可方为 **Arwid Vasilev**（[@arwidcool](https://github.com/arwidcool)），上游项目为 [arwidcool/BetterSPICE](https://github.com/arwidcool/BetterSPICE)。本分支所做修改列于[原作者与本修改版](#原作者与本修改版)，不属于原版 BetterSPICE 1.0.0 发布内容，也不应被视为上游官方发布或已获原作者认可。
>
> Based on BetterSPICE, https://github.com/arwidcool/BetterSPICE

<p align="center">
  <b>一边绘制一边运行；需要精确数值时，可交给 ngspice 分析。</b><br>
  编辑过程中，导线显示电压、电流以动画呈现，单片机可在电路中运行你的程序。<br>
  同一个原理图，按一个键即可运行完整瞬态、交流或直流分析。<br>
  提供 Windows、macOS 和 Linux 桌面应用。
</p>

<p align="center">
  <img src="docs/readme/brand/badge-engine.svg" alt="引擎：Rust 与 WebAssembly">
  <img src="docs/readme/brand/badge-systems.svg" alt="支持 Windows、macOS 和 Linux">
  <img src="docs/readme/brand/badge-status.svg" alt="版本：1.0.0">
  <br>
  <img src="docs/readme/brand/badge-ngspice.svg" alt="4,647/4,647 个信号在容差内符合 ngspice">
  <img src="docs/readme/brand/badge-models.svg" alt="160,784 个厂商模型">
  <img src="docs/readme/brand/badge-examples.svg" alt="1,000 个示例">
</p>

<p align="center">
  <a href="https://app.bspicesim.com"><b>在浏览器中使用完整应用：app.bspicesim.com</b></a><br>
  免费，无需安装
</p>

<p align="center">
  <a href="https://bspicesim.com">网站</a> ·
  <a href="https://bspicesim.com/manual/">在线手册</a> ·
  <a href="https://bspicesim.com/calculators.html">计算器</a>
</p>

<p align="center">
  <sub>BetterSPICE 最初源于作者参加 <a href="https://oshwlab.com/activities/easyeda-spark-2026">EasyEDA Spark 2026</a> 的<a href="https://oshwlab.com/arwidvasilev/project_ouufawou">项目</a>：一台使用 <a href="https://easyeda.com">EasyEDA Pro</a> 设计的 15 V / 3 A 功率分析仪。感谢 EasyEDA 与 EasyEDA Spark；EasyEDA Pro 原理图可直接导入 BetterSPICE。</sub>
</p>

<br>

<p align="center">
  <img src="docs/readme/digital-buck.gif" width="100%" alt="由程序控制的降压转换器：检查器中打开控制器代码，示波器显示开关节点、输出和电感电流">
</p>

<p align="center"><sub>没有模拟控制环的降压转换器。U1 在检查器中运行程序：每秒采样输出 20,000 次，执行 PI 环路，并设置 100 kHz PWM，将 12 V 降至 5.00 V。录自真实应用。</sub></p>

## 功能概览

| | | |
|---|---|---|
| **455 个测试电路的 5,767/5,767 个信号通过**，其中 4,647 个对照 ngspice | **160,784** 个厂商 SPICE 模型，来自 70 多家制造商 | **1,000** 个可直接打开运行的示例电路，每种元件至少有 3 个示例 |
| 示波器最高 **144 FPS**，在 Windows 应用、1600×1000 下测得 | 元件向导提供 **132** 种元件类型，从电阻到步进电机驱动器 | 支持 **5** 个系统：Windows、Apple Silicon macOS、Ubuntu、Arch 和 NixOS |

- **实时仿真**：电路有电源和地后即开始运行。导线颜色表示电压，电流点表示电流；编辑参数时，示波器以及每个元件的电压、电流、功率随之更新。
- **精确分析**：按 **F5** 运行瞬态，**F7** 运行 AC 扫描，**F9** 计算工作点；另有 DC 扫描、FFT、参数步进、噪声、零极点和环路增益。
- **示波器与测量**：游标、光标读数、命名测量、PASS/FAIL 限值、参考曲线、CSV/表格导出、FFT/THD/SNR/SINAD/SFDR/ENOB、逻辑分析和能耗视图。
- **容差与温度**：蒙特卡洛/最坏情况分析、温度与电源角点、元件旁路、容差带和蒙特卡洛直方图。
- **厂商模型**：搜索、筛选和分配模型，查看数据手册参数与模型曲线；支持多厂商库、`.lib` 小节和 ngspice 47。
- **单片机与逻辑**：在电路中运行类 Arduino 程序，支持 GPIO、ADC、DAC、PWM、定时器、UART、I²C、SPI、CAN、断点和变量面板。
- **导入与编辑**：导入 KiCad 6–10、EasyEDA Pro、LTspice、Altium、Multisim 和 SPICE 网表；支持层次图、移动引脚、全局撤销/重做、会话恢复和共享链接。
- **计算器**：17 种电路、元件、PCB 和单位计算器，可将结果写回元件、放置电路并运行验证。
- **AI/脚本接口**：可通过 `bspice mcp`、WebSocket 控制 API 和命令行驱动编辑与仿真；所有修改以相同文档操作进入撤销栈。

## 原作者与本修改版

### 原作者：Arwid Vasilev

BetterSPICE 由 **Arwid Vasilev**（[@arwidcool](https://github.com/arwidcool)）创建并在上游维护，原项目为 <https://github.com/arwidcool/BetterSPICE>。他也是 [LICENSE](LICENSE) 中列明的许可方。仿真引擎、实时视图、分析功能、导入器、模型库集成、单片机支持、计算器、示例、桌面与 Web 应用、更新系统，以及下文所述的 1.0.0 版本，均属于原作者及上游贡献者的工作。

本副本的上游基线是 2026 年 12 月 5 日的提交 [`0d925e0`](https://github.com/arwidcool/BetterSPICE/commit/0d925e03e9d02bd9a162702235cc1a372f7718a6)。英文 README 中的 [What's new](README.md#whats-new) 是**原作者的版本发布历史**，不是本分支的变更清单。

### 本修改版的变更

本副本是维护于 [cutelolly/BetterSPICE](https://github.com/cutelolly/BetterSPICE) 的修改分支，不是上游正式发布。以下变更于 2026 年 12 月 6 日在 `0d925e0` 之上完成，**不属于原版 BetterSPICE 1.0.0**：

- **本地服务与归档安全**：调整请求方法、Host/Origin、令牌、路由和长度校验顺序，未认证请求不会先读取完整请求体；连接增加读超时；模型库解压限制条目数、路径和展开后大小，拒绝链接与 Windows reparse point，并让名称不可用的条目也计入限额。
- **ngspice 下载完整性**：两个下载归档均强制 SHA-256 校验；console 包更新时同时替换 ngspice DLL 及其依赖文件，避免新旧文件混用。
- **许可声明与模型台账**：桌面和 Web 增加法律/第三方声明、About 入口及打包前校验；可复现台账记录 160,784 个 catalog 模型、109,562 条非空描述和 583 个 Web 模型。71 个 `unknown` 来源仍被排除，7 个 crate 仍缺本地许可原文。
- **中文界面与翻译管线**：支持中英文选择、持久化、菜单/命令/Toast/主要面板及全部教程步骤和章节的中文；首次启动确认语言。独立翻译 CLI 支持清单、SPICE/代码占位符保护、缓存哈希校验、失败日志，以及保留其他分片译文的局部 sidecar 导出。
- **本地模型助手**：中英文本地检索、MPN 规范化、类别过滤、参数白名单、单位与范围校验、差异预览、安全派生并另存为用户模型，以及核对原文后的撤销。可选 OpenAI 兼容接口默认关闭，仅允许 HTTPS 或 localhost。
- **正确性修复**：刷新指南中的退役模型计数，固定同毫秒报告的排序；显式参数键按最长完整标识符匹配；V/A/W 的大写 `M` 正确表示兆；IndexedDB 事务中止会返回错误；新文件写入失败时清理半截文件。

### 未完成或未验收

- 未执行所有 UI、动态消息、引擎错误和文档的全量翻译；当前仅覆盖主要工作流及全部教程文本。
- 未调用真实外部 LLM 验证；该功能默认关闭。
- 未执行安装包实际安装启动、真实桌面跨标签页保存/撤销的端到端验收。
- OSV 审计仍有 **7 个包 / 8 条公告**；许可缺口和 `unknown` 模型来源已如实记录，未宣称全部解决。
- 条件删除仍存在“读取—比较—删除”的低概率竞态窗口，需要单写者或可信目录前提。

## 下载与使用

原作者的安装包、更新包和校验值发布在 [arwidcool/BetterSPICE Releases](https://github.com/arwidcool/BetterSPICE/releases)。**这些是上游官方版本，不包含本修改版的修复。**

本分支不提供官方签名安装包，也不把本地构建产物称为上游发布版。需要安装包时，请按下方说明从源码构建。

- 初次使用：[快速开始](docs/QUICK_START.md)
- 安装、SmartScreen/Gatekeeper、依赖与卸载：[安装说明](docs/INSTALL.md)
- 在线手册：<https://bspicesim.com/manual/>
- 浏览器版：<https://app.bspicesim.com>

## 构建源码

环境要求：Node.js 20+；只有引擎发生变化时才需要 Rust 与 `wasm-pack`。桌面构建还需要 Tauri 的平台依赖。

```powershell
# 浏览器 UI
cd ui
npm install
npm run dev            # http://localhost:5173
```

```powershell
# 桌面应用
cd ui
$env:TAURI_APP_PATH = "../src-tauri"
npm run tauri dev
```

```powershell
# 类型检查与前端生产构建
cd ui
npm run typecheck
npm run build
```

```powershell
# 测试分级：quick、prerelease、full
python tools/test/run_tier.py quick
```

完整环境、ngspice、命令行和 MCP 配置见 [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md)。用户手册见 [PDF](docs/manual/BetterSPICE-User-Manual.pdf)，应用内指南见 [docs/USER_GUIDE.md](docs/USER_GUIDE.md)。

## 准确性与模型数据

原作者在 1.0.0 / 2026-11-28 的验证结果：

- 455/455 个验证电路、858/858 个分析通过。
- 5,767/5,767 个信号通过：4,647 个对照 ngspice，1,120 个对照闭式解或数据手册窗口。
- 74/74 个参数电路、417/417 个信号通过。
- 1,000 个示例中的 238 个完成逐点比较，其余因近似类别或厂商元件按规则跳过。
- 9,294/160,784 个模型带数据手册记录；其余仅表示“可运行”，不等于“符合数据手册”。

本分支重新计算的 catalog 口径：19 个分片共 **160,784** 条记录，其中 **109,562** 条描述非空；界面另加载 23 个受支持的内置 `.bspart`，合计显示 **160,807**。Web 构建仅保留 **583** 个通过许可过滤且未加密的模型。可用以下命令复现：

```powershell
node tools/model-index/catalog-stats.mjs --check
```

## 已知限制

- macOS 安装包虽已构建，但原作者记录尚无真实 Mac 用户完成安装和应用内更新验收。
- 数据手册核验覆盖仍低；PSpice 加密的 TI 模型需要 PSpice for TI，或在 Linux 下通过 Wine 使用。
- Linux 主要在 Ubuntu 24.04 与 Arch 的虚拟显示环境测试；其他发行版、真实 GPU 和 Wayland 未完整测试。
- 自动最大步长无法解析所有极快振荡；理想临界平衡振荡器可能需要手动设置步长或使用启动扰动。
- 本修改版未完成全量翻译、真实外部 AI 和桌面端到端验收，具体见[未完成或未验收](#未完成或未验收)。

## 许可证

BetterSPICE 是源码可用项目，采用 [GNU AGPL v3.0 + Commons Clause](LICENSE)，许可方为 **Arwid Vasilev**。

- 可自由用于任何目的，包括工作和企业内部；允许用它设计、销售产品。
- 可免费 fork、修改和分享；包含或基于 BetterSPICE 代码的作品须以相同许可证公开源码，作为服务运行时也适用。
- 不得销售 BetterSPICE，包括程序、修改版，或基于它提供收费服务/支持。
- 必须保留版权与许可声明，并在 About 中显示 “Based on BetterSPICE”；修改版必须明确标注已修改，不得冒充原版。
- BetterSPICE 的名称和标识仅可用于如实说明作品基于本项目。
- 你的电路、元件、结果、报告和导出文件归你所有，不在该许可证范围内。

厂商模型库不适用上述许可，各模型保留其制造商条款。第三方依赖与许可缺口见应用内法律声明及 `library/licenses/`。

## 代码结构

- `crates/bs-engine`：实时瞬态、工作点、DC、AC 等仿真引擎。
- `crates/bs-live`：桌面端重电路使用的原生实时引擎。
- `crates/bs-wasm`：编译为 WebAssembly 的引擎。
- `crates/bs-cli`：`bspice` 命令行、MCP 服务和浏览器中继。
- `crates/bs-import`：KiCad、EasyEDA Pro、LTspice、Altium、Multisim 和 SPICE 网表导入。
- `crates/bs-models`、`crates/bs-ngspice`：厂商模型解析、转换与 ngspice 加载。
- `crates/bs-update`、`crates/bs-unzip`：签名更新、补丁和模型库解压。
- `src-tauri`：Tauri 桌面外壳与本地控制 API。
- `ui`：Preact + TypeScript 界面。
- `examples`、`parts`：示例电路与 `.bspart` 元件库。
- `verification`：对照 ngspice、闭式解和数据手册的准确性套件。
- `tools`：端到端测试、模型索引、翻译管线和 QA 工具。

更完整的代码导览见 [CODEBASE.md](CODEBASE.md)；该文档主要描述原作者的架构，本分支新增的翻译与助手目录各自附有 README。

## 版本历史

英文 [README.md](README.md#whats-new) 完整保留了原作者从 0.2.0 beta 到 1.0.0 的发布说明。概括如下：

- **1.0.0**：问题报告、物理量信号、占空比百分比、更多实时厂商模型、崩溃/更新恢复、每日签名更新检查、9,294 个模型的数据手册标记及 80 余项修复。
- **0.9.0**：SPICE/Multisim/Altium 导入、元件旁路、温度与电源角点、实时视图与 Simulate 数值一致、1,000 个示例。
- **0.8.x**：浏览器应用、网站与共享链接、计算器高级视图、主题、撤销扩容、未保存编辑保护和性能修复。
- **0.7.x**：17 个计算器、数据手册曲线、更多容差模型、真实保险丝、编辑器交互改进和 715 个示例。
- **0.6.x–0.5.x**：原生大电路加速、会话恢复、GPU 绘图、容差带、并行元件求值和统一数学库。
- **0.4.x–0.2.x**：长任务进度、完整结果保留、MCU 调试、噪声/零极点/环路增益、实时电压外观、LTspice 导入、更新与初始公测。

以上均为**原作者及其贡献者**的历史变更。本修改版的新增内容以[本修改版的变更](#本修改版的变更)和 Git 提交记录为准。
