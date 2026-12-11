<p align="center">
  <img src="docs/readme/brand/betterspice-banner.svg" width="100%" alt="BetterSPICE，实时电路仿真器">
</p>

<p align="center">
  <a href="README.md" aria-label="切换到英文"><img src="docs/readme/brand/language-en.svg" alt="English" height="26"></a>
  <a href="README.zh-CN.md" aria-label="简体中文"><img src="docs/readme/brand/language-zh-CN.svg" alt="简体中文" height="26"></a>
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

#### 2026-12-08 更新：AI 工作区、密钥保护与打包版联网

- **AI 工作区与技能**：新对话在右侧追加并自动滚动到激活标签，关闭当前标签优先选择右邻；修正历史和技能图标。已在界面中执行或打开 12 个内置技能：电路解释、摘要、工作点、瞬态、结果、诊断、活动、MCP 历史、审查、测量、器件向导和模型助手。空电路的工作点/瞬态操作会提示先放置并连接元件，不会启动仿真。
- **OpenAI 兼容连接更可靠**：粘贴完整 `/v1/chat/completions` 地址时会自动规范化为 API 根地址，避免重复拼接；连接测试不携带电路、历史或附加提示词。上游错误详情有限长展示和密钥脱敏，网络失败、超时提示更明确。设置页显示实际响应模型、耗时和保存状态。
- **输出上限由用户控制**：AI 服务设置中的输出上限默认 **4096**，可填 **64–131072** 的整数，统一用于聊天、技能和连接测试；聊天请求超时为 120 秒，连接测试为 60 秒。已移除“16 token 失败后自动改为 256”的隐藏重试，客户端不会自行放大或修改限制。`finish_reason=length` 且已有正文时保留部分回复并显示截断警告；没有正文时明确提示提高上限或改用直接返回聊天内容的模型。
- **完整 AI 设置**：新增模型展示名称；高级配置包含上下文窗口输入（快捷 128k/256k/512k/1M）、输出上限（4k/16k/32k/128k）、工具调用轮数、图片输入能力、思考模式与采样参数 Temperature/Top P/Top K；工具权限包含总开关和只读、仿真、修改电路、文件读取、保存五类授权。数值越界或留空按最佳默认值处理，旧配置自动补齐新字段。
- **工具调用与权限**：AI 工作区可调用与本地 MCP 同名的 43 个工具，覆盖电路读写、仿真、测量、波形、诊断、库、示例、导入、报告和事件；另有受控工程文件读取与 MCP 交互历史两个扩展工具。只读查询自动执行；仿真、修改电路、文件读取和保存按权限询问，可选择“允许一次”或“本次会话始终允许”；拒绝会回填模型且不重试。调用与结果写入 MCP 历史，工具消息可重跑。模型连续三次重复同一调用后自动停止，避免额度失控。
- **用量与思考强度**：聊天头部显示会话累计 `↑输入 ↓输出`，每条回答显示包含全部工具轮次的累计用量与推理 token；工具栏可在 default/low/medium/high 间切换，默认不发送 `reasoning_effort` 以保持服务兼容。
- **聊天排版与交互修正**：AI 回复通过受限 Markdown 组件渲染标题、列表、粗体、斜体、行内代码、代码块、引用和 HTTPS 链接，不使用 HTML 注入，原始 HTML 只作为文本显示。用户标题与气泡对齐，长代码在块内滚动；输入框随多行输入在 48–160px 间增高，发送后复位。其他会话仍在请求时，当前会话禁止发送并提示回到原会话取消，避免把取消操作误用于新会话。窄窗口下技能栏、消息区、MCP 侧栏和输入区分别保持在窗口内。
- **API Key 不在设置界面显示原文**：输入框始终为密码框，移除显示按钮和 Edge/IE 原生揭示按钮，禁用自动补全，保存成功后立即清空草稿；已保存密钥不回填，留空继续使用、输入新值即可替换。错误信息、成功回复和响应模型名中的当前密钥也会在展示或写入会话前脱敏。
- **桌面与 Web 网络策略**：Tauri 和 Web CSP 允许用户配置的 HTTPS AI 服务及回环 HTTP 服务，同时保留脚本、对象、base-uri 和表单限制，避免开发服务器可连接、正式打包或部署后却被 CSP 拦截。
- **验证与打包**：15 项 AI 工作区/技能测试、10 项模型助手测试和 7 项国际化测试通过，TypeScript 类型检查及 viewer/single/完整前端生产构建通过。使用临时 Edge 浏览器和模拟 Chat Completions 服务验证 Markdown/HTML 安全、用户标题对齐、截断警告、跨会话等待提示、输入框增高与复位以及 760×560 窄屏布局；连接测试、普通聊天、截断请求和取消请求共 4 次调用均发送设置中的 2048 token 上限，没有隐藏重试，页面脚本异常为 0。此前隔离的 1.1.0 桌面测试程序成功打开 `Rectifier and LDO` 示例，向回环模拟服务完成真实 HTTP 请求、保存并自动复测连接，显示响应模型且无 CSP 违规；保存后及关闭重开设置，Key 输入框均为空。已构建并核对 1.1.0 NSIS 安装包和 `betterspice.exe`。随后已实际运行安装包并确认安装后的主程序为 1.1.0；安装版成功启动并恢复电路，实时 MNA/ngspice 测量正常，界面瞬态分析和 FFT 均生成曲线。通过 `ws://127.0.0.1:47801` 验证控制 API（1.1.0、UI 已连接、30 个方法），并通过标准 MCP stdio 完成协议 `2025-06-18` 握手、43 个工具枚举以及 `get_circuit`、`get_measurements`、`run_analysis`、`get_waveform` 调用；一次 1.5 ms 瞬态分析生成 81,003 个点，`OUT` 波形读取成功，诊断为 0。上述真实仿真和 MCP 结果来自本轮聊天排版修复之前的安装包。包含本轮修复的安装包已于 20:23 覆盖安装，安装后的 `betterspice.exe` 为 81,408,512 字节，与新构建一致，并已正常启动、恢复示例和渲染电路图；AI 面板的最终桌面目视及真实服务复测仍待进行。本轮新增的完整 AI 设置与工具调用链通过 41 项测试、TypeScript 类型检查、前端生产构建和 Rust `cargo check`；浏览器模拟服务验证了设置页全部字段、只读自动执行、修改类确认卡片、允许一次、工具结果回填、累计用量 `↑70 ↓18` 与最终回复，无页面脚本异常。包含这些改动的新安装包为 79,132,804 字节（SHA-256 `78E56A79A7611D5217836F34E7CA1E64928DC4F4FDECDE1DA6208606C3544978`），尚未覆盖安装。

#### 2026-12-09 更新：分析运行后的引擎信号名

- **`run_analysis` 之后 `get_waveform` 与 `measure` 接受 `V(OUT)`、`I(R1)` 和 `@M1[rpm]`**：分析视图的结果系列以探针标签命名（`VOUT`、`V OUT`），工具文档承诺的引擎信号名在该结果中并不存在，`get_waveform` 因而返回 “No signal”。桥接层现在为瞬态、直流和交流结果补上每个探针所读的引擎信号名，并与探针自定义名、自动名一起作为同一组数值的别名；`simulate` 的引擎结果保持原有读取方式。已通过 TypeScript 类型检查、15 项探针命名测试、一次针对性命名校验，以及开发版桌面实例上的 RC 场景完整回归：13 次工具调用全部成功，`get_waveform {name:"V(VOUT)"}` 返回 0–5 ms 的真实波形，`get_waveform {name:"VOUT"}` 按探针名读取到同一探针；安装包已重新构建并安装，安装版上同样通过该 RC 场景回归。
- **修正光敏三极管、可调电感与可调电容的符号**：光敏三极管的发射极箭头沿发射极斜线内移，顶点落在圆圈内部；可调电感改用与光敏器件相同的实心三角箭头，斜线止于三角底边；可调电容的短斜线与长斜线垂直，长斜线端头正好落在短斜线中点。已通过 TypeScript 类型检查、5 项符号测试和渲染截图核对。
- **原理图不可见时停止动画重绘（省电）**：编辑器循环原先在窗口失焦、最小化或分析视图占满窗口时仍继续绘制（高亮脉冲每帧重建静态层、悬停 30 fps、仿真运行 25 fps），WebView2 GPU 进程可长期维持 80% 以上。现在编辑器跟踪窗口焦点，原理图不可见时只更新状态、不重绘，回到前台强制补一帧；已通过 TypeScript 类型检查。

### 未完成或未验收

- 未执行所有 UI、动态消息、引擎错误和文档的全量翻译；当前仅覆盖主要工作流及全部教程文本。
- 第三方 `api.apimodels.app` 早期聊天请求曾返回 **401 Invalid or missing API key**；随后用户截图显示已收到 `deepseek-v4.1-flash` 的中文部分回复，说明后来至少完成了一次真实内容生成。但该回复在半句处停止，旧界面没有截断标记，因此一次完整回复、全部技能的真实模型效果以及模型质量、速度和稳定性仍未验收，也无法仅凭客户端确定中转服务的实际上游渠道。输出上限和截断提示已在模拟服务下验证，仍需安装新版后用真实服务复测。
- 尚未完成真实桌面跨标签页保存/撤销的端到端验收；1.1.0 安装包实际安装、启动、实时仿真、瞬态/FFT 和 MCP 调用已验证。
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
# 桌面应用（在仓库根目录执行；Rust 需已安装）
node ui/node_modules/@tauri-apps/cli/tauri.js dev

# 正式 NSIS 安装包
node ui/node_modules/@tauri-apps/cli/tauri.js build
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
- 本修改版未完成全量翻译，真实外部 AI 也尚未完成完整回复与全部技能验收，具体见[未完成或未验收](#未完成或未验收)。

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
