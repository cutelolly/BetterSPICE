# 命名规范化与实现整改现状

> 本文件记录当前工作区的**实际整改进度和验证证据**，不是完整平台的目标架构。目标规范见
> [从零构建指南附录 G](FROM_ZERO_SIMULATION_PLATFORM_GUIDE.md#附录-g-语义化命名字典与旧契约迁移工作单)。
> 引擎与 ngspice 的对照结果仍以 [VERIFICATION.md](VERIFICATION.md) 为准，本文件不替代该报告。
>
> 最后更新：2026-12-10。相关改动尚未提交，不能把下表解释为某个已发布版本的能力。

## 1. 状态口径

- **已覆盖**：该范围的内部声明、引用和必要兼容层已处理，并有类型检查及相关行为测试证据。
- **部分覆盖**：主体已处理，但仍有明确列出的文件、函数或局部变量未完成。
- **未开始**：尚未进行逐作用域审查；扫描到的短名不必然是缺陷。
- **明确保留**：持久化字段、外部协议、模型参数、框架覆写、生成代码或数学符号，不做机械改名。

“已覆盖”仅适用于表中列出的范围，不表示全仓库所有变量、所有语言或所有生成代码均已完成。

## 2. 已完成范围

| 范围 | 实际内容 | 状态与注意事项 |
|---|---|---|
| UI 未使用符号 | `calc` 多数定义与高级模块、`panels`、`shell`、`engine/js`、`guide`、`editor`、Agent 等 | **已覆盖本轮审查范围**；常规与 `noUnused` 检查均为零诊断 |
| 多引脚电流探针 | `probeEngineNames()`、Agent 别名展开、差分探针防护 | **已覆盖**；`kind === 'vd'` 不返回单端网络别名，避免把差分波形错配到单端名称 |
| 高亮与闪动 | `drawTransientOverlays()` 将每帧变化的脉冲和淡出移出静态缓存；导出时单独绘制 | **已覆盖**；曾用浏览器连续帧哈希确认脉冲变化 |
| Buck/Boost 简单计算器 | 解析纹波极值、占空比、功率级、电感/电容选型及标准值函数 | **已覆盖**；保留必要旧函数别名，公式与持久化字段分开处理 |
| Buck/Boost 状态契约 | 新语义字段、旧键归一化、新键优先、未知键保留、旧 `solve` 映射、会话与 preset 迁移 | **已覆盖**；实现位于 `ui/src/calc/adv/buck/keys.ts` 和各加载入口 |
| Buck 高级模型与链接 | 输入、工作点、放置、视图、Simple/Advanced 链接切换到新字段；旧 `Design` 输入在模型入口归一化 | **已覆盖**；曾修复旧工作范围下 `placed()` 仍使用默认 5 V/2 A 的问题 |
| 其他简单计算器 | dB、衰减器、晶振、滤波器、LC、电抗、RC、LED、运放、热、via、wire、555 公式层等 | **部分覆盖**；导出函数采用新名和必要旧别名，`CalcState.v/c`、字段键与结果结构保留 |
| 分压器 | 输入/输出、上下电阻、负载、候选对和求解参数语义化 | **已覆盖**；`vout()` 作为兼容别名保留，持久化字段未改 |
| 波形源与自动步长 | `funcShape`、`squareShape`、自动频率/占空比局部变量 | **已覆盖本轮函数**；`freq/duty/vpp` 等器件参数键未改 |
| Python 模板与 QA | 模板字段/曲线构造器、taxonomy 分类器、`cases1–6` 的电压/频率/范围/电阻/电源辅助函数 | **已覆盖本轮清单**；旧名仅在 `cases1.py` 作为薄别名保留 |
| PCB 走线与阻抗 | `trace.ts`、`impedance.ts` 的 IPC 拟合、求解、单位换算、几何和 SVG 局部名称；旧导出函数保留薄别名 | **已覆盖**；`CalcState.v/c`、求解值、`extra` 结果键和 SVG 文本未改。`calc-pcb` 35/35、`calc-hunt-hf` 27/27、交叉导线 2/2 通过；未做 SVG 逐字节对比 |
| 555 视图、模型与放置 | `view.tsx`、`model.ts`、`place.ts`、`defs/timer555.ts` 的 visuals/placeOps/openFor、求解过程、蒙特卡洛和波形局部名称 | **已覆盖本批函数**；坐标、颜色、器件参数、持久化结构未改。`N/P/S0/W/C` 等返回键及 `r.N/r.P/r.s/r.H/r.des/r.cUsed` 外层结构保留。高级时序测试 43 通过、1 跳过；未做浏览器像素级视觉回归 |
| 本地 AI 中继 | 场景状态机、服务请求/响应、请求体上限、PSpice 库定位，以及波形统计、CSV、WebSocket 和测试客户端内部名称 | **已覆盖本轮三个文件**；协议字段和场景顺序未变。语法、状态机、模拟 WebSocket、随机端口健康检查通过；真实 GUI、真实上游 SSE 和真实电路仿真未运行 |
| 示例验证脚本 | `lib/build.mjs`、`lib/check.mjs`、`conn-hier.mjs`、`measure.mjs` 的内部名称 | **部分覆盖**；四文件 `node --check` 与 `git diff --check` 通过，另有代理回报的 AST/内存差分和三个示例静态校验。完整 `validate.mjs` 仍被既有 `editor-pins` 适配问题阻塞，未获得全量运行验证 |
| 引擎格式化与占空比 | `format.ts`、`duty.ts`、`pot.ts`、`wiregeom.ts` 的解析、格式化、脉宽、电位器分压和导线几何内部名称 | **已覆盖本批四个文件**；`TS`、`eng/engv/parseEng/engineValue/partNum`、`PulseTiming`、`WireGeom` 等导出 API 与返回键未改。U+2009 窄空格及全部数字字面量经码点比对保持一致。相关 6 个测试文件通过；`pot.ts`/`wiregeom.ts` 无直接单元测试，由类型检查和生产构建兜底 |
| 引擎波形与探针 | `funcgen.ts`、`sourcewave.ts`、`probepair.ts`、`probeName.ts`、`powerSource.ts` 的波形形状、PWL 重复、电池曲线、SPICE EXP/SFFM/AM、探针配对/命名和电源旗标内部名称 | **已覆盖本批五个文件**；`FuncShape`、`SourceWave`、`PowerConflict` 字段键、全部导出函数名、`p:` 探针 id 前缀和器件参数键未改。非 ASCII 字符与数字字面量经码点比对一致。7 个测试文件共 74 项通过；严格类型检查和生产构建通过 |
| 引擎探针、参数与拓扑 | `probe.ts`、`paramtext.ts`、`spiceNames.ts`、`mcuDebugCore.ts`、`topology.ts`、`types.ts` 的探针取值/单位、SPICE 参数规范化、MCU 调试状态、拓扑并查集/生成树电流计算和总线/图页几何辅助函数 | **已覆盖本批六个文件**；`Topology`/`TreeEdge`/`WirePlan` 公开字段、`BscDoc`/`Frame` 等类型字段、调试消息 `t/op` 和全部导出 API 未改。非 ASCII 字符与数字字面量守恒；参数/网络/连接测试 30 项及层次化测试 168 项通过；严格类型检查通过 |
| WASM 引擎适配器 | `wasm.ts` 的诊断转换、能力探测、模块加载、部件映射、帧/采样/批量运行和网表导出内部变量、参数及私有字段 | **已覆盖**；导出 API、`LiveEngine` 公开方法、WASM/JSON 属性访问和全部字符串字面量经比较保持一致。`tNow`、`iters`、`lazy` 保留：`live/core.ts`、`live/bandCore.ts` 经 `any` 读取前两者，`live/core.ts` 直接写 `lazy`，属于隐式跨模块契约。非 ASCII 字符与数字字面量守恒，最终 326 增/326 删；严格类型检查、`no-wasm-analyses` 3/3 和生产构建通过；代理另完成归一化 AST 对照（268 个字面量片段、64 条注释及导出/属性键一致）。未做真实 WASM 电路性能/像素回归 |
| 实时核心外围 | `live/snaps.ts`、`client.ts`、`live.worker.ts`、`band.worker.ts` 的快照环、Worker 客户端和消息循环内部名称；`protocol.ts` 为纯消息契约，未改 | **已覆盖四个文件**；`SnapRing.range()/at()` 返回的 `n/rec/nv/data`、Worker 消息 `t/gen/req` 等字段保持不变。数字、字符串和非 ASCII 字符守恒；`energy` 26/26、`live-native` 8/8 通过 |
| 实时推进、容差角与原生传输 | `live/core.ts`、`bandCore.ts`、`native.ts` 的调度、命令代次、采样/峰值、快照、引擎停靠、容差角事件循环、二进制回复解码和 XHR/会话变量 | **已覆盖**；导出 API、协议键、`tNow/iters/lazy`、SnapRing API 和数值时序保留。`chan` 已恢复：`tol-band.test.mjs` 通过 `core['chan']` 关闭 MessageChannel 端口，属于测试隐式契约；改成 `messageChannel` 会导致断言通过后进程不退出，已修复并加注释。最终严格类型检查、生产构建、`tol-band` 5/5、`packed-worker` 1/1、`energy` 26/26、`live-native` 8/8 通过。未做真实桌面 exe 与浏览器性能回归 |
| JS 求解器与器件模型 | `engine/js/dutyMeter.ts`、`dioModel.ts`、`solver.ts` 的占空比表、二极管温度/击穿/电荷公式和稀疏 LU 求解内部变量 | **已覆盖三个文件**；`DutyMeter` 公开状态、`DioT`/`DioModel` 全部字段、ngspice 参数键、`Lu` 等导出 API 和求解器公开成员未改。数字、字符串、非 ASCII 字符守恒，差异分别为 14/14、146/146、252/252；`duty-meter` 9/9、`parity-devices` 1/1 通过 |
| JS 引擎入口与 Rhai | `engine/js/JsEngine.ts`、`rhai.ts` 的格式化、拓扑/求解/Newton 循环、诊断和脚本词法/解析/求值局部命名 | **已覆盖两个文件**；导出 API、`JsEngine` 公开成员、`Tok` 与 AST 判别字段、ScriptError 行列和错误文本、`iters/steps/rejected/lteDev` 等字段保留；测试方括号依赖 `devOfPart` 也已保留并加说明。`JsEngine` 最终 736/735（净增一行为保留说明注释），`rhai` 382/382；严格类型检查和生产构建通过，`js-op-source-step` 最终 1/1、`js-fallback-f17` 6/6、`params-js-parity` 11/11 通过 |
| JS 共享器件模型 | `engine/js/devices.ts` 的无源/开关/保险丝、独立与受控/多项式源、Diode/BJT/MOS/JFET、运放/比较器/555/电源块、PWM/控制器/行为数字、变压器/门电路/扩展无源、传输线/LDO/电机/晶体/太阳能/热敏/Hall 等函数内部局部名称 | **主体已覆盖，论文/ngspice 公式短名按约束保留；不等于所有短名均已消除**。未改顶层导出、类名/方法名/字段、参数属性、`this` 属性、对象键、`p` 键、诊断码、`Edge`/`FdOut` 结构、注册表及 `save/restore/snap` 布局。相对 HEAD 为 2739 增/2740 删，其中包含任务开始前已有的 `const vth = von;` 一行删除，未恢复、未归因于本批。Babel AST 序列核对：4700 数字、742 字符串/正则、7728 属性访问、1341 对象键、1154 类成员、45 导出均一致；严格类型检查、生产构建和 `git diff --check` 通过。运行证据见下表；未做真实桌面 exe、浏览器像素或全量 UI 回归 |
| JS 器件子域 | `engine/js/j1/`、`j2/`、`j4/`、`j6/` 各器件实现文件的局部变量、普通参数与回调参数 | **已覆盖 63 个实现文件，合计 9377 增/9379 删**；j1 7 个、j2 12 个、j4 16 个、j6 28 个。`index.ts` 与 `reg-*.ts` 注册表、`common-d.ts` 纯重导出未为改而改。保留全部导出名、类/方法/字段、参数属性、`this` 属性、对象键、`p` 键、器件/事件/诊断 code、协议常量、`Edge`/`AST` 判别字段、脚本错误文本、`save/restore/snap/extra` 键与数组布局；`mcu.ts`、`ctrl.ts`、`relay.ts`、`power2.ts` 工作区原有的未使用导入删除已保留。Babel 序列核对 63 个文件全部 MATCH；严格类型检查、生产构建和 `git diff --check` 通过。运行证据见下表 |
| Rust | `cargo check --workspace` 未报告命名或未使用警告；`bs-unzip` 的参数迭代、路径、错误和复制计数局部变量已语义化 | **检查通过不等于逐符号审查完成**；`bs-unzip` 12 项测试通过。严格 clippy 仍有 2 个修改前已存在的 `bool_comparison`，全文件 `rustfmt --check` 另有 3 处既有测试排版差异，均未借命名任务扩大修改 |

## 3. 后续队列

| 优先级 | 范围 | 下一步 |
|---|---|---|
| 高 | `tools/validate-examples/lib/editor-pins.mjs` | **既有阻塞**：当前 `pins.ts` 使用静态 `extMod` 导入，加载器仍只替换旧的 `import.meta.glob`，导致临时目录缺少 `ext-pins`。HEAD 中两者已处于该状态，与本轮改名无关；应另立修复并添加加载冒烟测试 |
| 中 | `tools/validate-examples` 其余脚本 | 当前四个文件仅语法检查通过；修复加载器后运行 `validate.mjs`，再决定是否继续扩大命名范围 |
| 低 | `calc/defs/impedance.ts` 的空操作条件 | 既有 `if (targetWidthM == null && state.solve !== 'w') targetWidthM = null;` 不改变状态，需另立缺陷任务确认原意；本批只报告，未改行为 |
| 中 | 其余 `ui/src/**` 的高歧义数学变量 | 按编辑器几何、仿真、波形、状态、Agent 分域处理；先用引用分析确认作用域 |
| 低 | `engine/js/j1/`、`j2/`、`j4/`、`j6/` 剩余短名 | 实现文件主体局部命名已完成；后续仅处理按约束保留的公式/协议短名，须逐项确认物理含义后再动，不得批量替换 |
| 中 | `tools/` 其他 Node/Python 脚本 | 排除外部 CLI 字段、模型字典、Win32 ABI 和生成代码后逐文件整理 |
| 低 | 测试辅助变量和夹具 | 只改代码变量，不改测试用例名、网表、协议载荷和黄金数据 |
| 高（校准格式） | `.lock` 及带标注的仿真案例/黄金数据 | **后续必须先确认实际样例与标注语法，再单独实施**。当前仓库版本控制中的 `.lock` 仅为 Cargo/flake 依赖锁；`app_cmd.rs` 的哈希命名 `.lock` 是电路编辑互斥锁，不是校准案例。若后续提供带标注的 `.lock` 案例：冻结文件后缀、标注段、引脚/节点锚点、期望通道/数值、容差和锁定语义；不重命名、不格式化、不迁移案例数据，不纳入全仓替换。接入时另立解析/加载任务，明确校准运行器、版本与哈希校验、失败差异输出，并区分“编辑锁”和“锁定基线”，不得把锁文件当可清理临时文件 |
| 明确保留 | `.bsc/.bspart`、会话、i18n、模型参数、网表、MCP/IPC/WASM、框架覆写 | 除非另立版本化迁移任务，否则不改名；校准案例的标注、期望字段和黄金数据同样适用 |

不得仅凭短名扫描数量宣称剩余工作量；同一 `q` 可能表示电荷、队列或器件对象，同一 `fs` 可能表示开关频率或文件系统。

## 4. 已执行验证

以下为 2026-12-10 已实际执行并观察到结果的命令/场景。测试数量按对应文件的最终统计记录；“跳过”不计为通过。标注“执行代理回报”的项目由对应子任务运行，主会话未再独立复跑。

| 验证 | 结果 | 备注 |
|---|---:|---|
| `npx tsc --noEmit --pretty false` | 通过，0 诊断 | 555 模型及 engine 两批共九个文件改名后复跑 |
| `npx tsc --noEmit --noUnusedLocals --noUnusedParameters --pretty false` | 通过，0 诊断 | 555 模型及 engine 两批共九个文件改名后复跑；未修改 `tsconfig` 或关闭检查 |
| `npx vite build` | 通过 | 555 模型及 engine 两批共九个文件改名后复跑；仅有既有 Vite `configLoader: 'native'` 兼容性警告 |
| `cargo check --workspace --message-format=short` | 通过，退出码 0 | 补充 cargo PATH 后执行；`bs-wasm`、`bs-models`、`bs-verify`、`bs-cli`、`betterspice` 出现增量元数据复制文件占用警告（os error 32），不是编译错误，不能记为无警告通过 |
| `engv-text` / `golden-values` / `value-text` | 6/6、4/4、4/4 通过 | `format.ts` 改名后串行复跑，覆盖数值文本解析和格式化 |
| `duty.test.mjs` | 5/5 通过 | `duty.ts` 与 `funcgen.ts` 改名后复跑；含真实仿真占空比对照 |
| `calc-divider.test.mjs` | 24/24 通过 | 依赖 `parseEng`；改名后复跑 |
| `fuse-label.test.mjs` | 1/1 通过 | 依赖 `engv`；改名后复跑 |
| `probe-names` / `probe-signals` / `probepair` | 15/15、5/5、10/10 通过 | `probeName.ts`、`probepair.ts` 改名后串行复跑；含真实探针放置 |
| `power-source-flag.test.mjs` | 10/10 通过 | `powerSource.ts` 改名后复跑 |
| `parity-sources.test.mjs` | 3/3 通过 | `sourcewave.ts` 改名后复跑，覆盖 PWL、EXP、SFFM 和电池波形 |
| `auto-step.test.mjs`（本批） | 26/26 通过 | `funcgen.ts` 改名后复跑；与上文 31 项联合统计口径不同 |
| `param-text` / `spice-names` | 6/6、2/2 通过 | `paramtext.ts`、`spiceNames.ts` 改名后复跑 |
| `hn1-wire-net` / `ha-wire-join` / `paste-wire` | 1/1、1/1、12/12 通过 | `topology.ts` 改名后复跑，覆盖网络合并和导线连接 |
| `physical-signals`（本批） | 8/8 通过 | `probe.ts`、`topology.ts` 改名后复跑；与此前记录为不同轮次 |
| `h1-globals` / `h1-modules` | 2/2、166/166 通过 | `types.ts` 的图页引脚、地域名和总线辅助函数改名后复跑 |
| `no-wasm-analyses.test.mjs` | 3/3 通过 | `wasm.ts` 改名后复跑，覆盖缺少 WASM 时的分析提示；未运行真实 WASM 性能测试 |
| `energy.test.mjs` / `live-native.test.mjs` | 26/26、8/8 通过 | `snaps.ts`、`client.ts` 和 Worker 外围改名后复跑；native 测试使用 mock transport，不是真实桌面 exe |
| `tol-band.test.mjs` | 5/5 通过，约 2.3 秒 | 真实 WASM 容差角与 nominal/offline 逐位对照；首次运行因 `chan` 被改名导致测试清理失效、断言通过后进程不退出，恢复该隐式字段后完整通过 |
| `packed-worker.test.mjs` | 1/1 通过 | Worker 启动失败回退路径；最终复跑 |
| `duty-meter.test.mjs` | 9/9 通过 | `dutyMeter.ts`、`dioModel.ts` 改名后复跑，含 WASM/JS 真实电机 H 桥对照 |
| `parity-devices.test.mjs` | 1/1 通过，约 230 秒 | `dioModel.ts`、`solver.ts` 改名后复跑，逐类型比较 JS/WASM `capabilities()`；不是所有电路的全量数值一致性证明 |
| `js-op-source-step` / `js-fallback-f17` / `params-js-parity` | 1/1、6/6、11/11 通过 | `JsEngine.ts`、`rhai.ts` 改名后串行复跑；首次运行遇到 Vite `fetchModule` 60 秒 transport 超时（尚未进入断言），缓存稳定并构建后复跑通过，不计为数值回归 |
| `parity-sources` + `p2-js-poly` + `references` + `js-source-freq-range` | 合计 19/19 通过 | `devices.ts` 无源/源段后一次串行 Node 测试；覆盖全部源波形矢量、多项式、参考源和频率边界。`parity-sources` 首次单独运行遇到 Vite 60 秒加载超时，复跑通过 |
| `fuse-pop` + `fuse-label` | 7/7 通过 | 覆盖保险丝 I²t 熔断、更换、编辑保持和标签 |
| `js-mos-derivs` / `mosfet-caps` / `params-semis` + BJT 测试 | MOS 导数 16/16、MOS 预置 11/11；同批共 26 项通过、1 个套件加载失败后单独复跑 11/11 | 覆盖 MOS 电平 1/3 导数、预置/旧文档兼容、BJT Ise 乘法器和半导体参数文档。并行启动多个 Vite 测试进程会触发 `fetchModule` 超时，后续均单进程串行 |
| `v4-comparator` / `js-fallback-j1` / `js-fallback-f13` | 3/3、12/12、7/7 通过 | 覆盖比较器 overdrive/延迟、MOS level 2/3、VDMOS、稳压器、VSwitch 和门电路 |
| `js-fallback-j6` / `j4` / `j2` / `j3` | 98/98、27/27、17/17、16/16 通过 | 覆盖扩展模拟、机电热/RF、驱动与步进电机、MCU/显示/WS2812/差分传输线、Rhai 与帧缓冲隐式状态；j1/j2/j4/j6 改名完成后均为最终复跑 |
| `js-fallback-j1` / `p3-gap-fields` / `mcu-code` | 12/12、7/7、11/11 通过 | j1 与 j2 改名后复跑；覆盖 VDMOS、继电器/绕组字段、MCU 语言识别与单元解析 |
| `v4-bsrc` / `ic3-param-edges` | 5/5、4/4 通过 | j6 行为源模块改名后复跑；覆盖行为源表达式和 LDO/inamp 参数边界 |
| `he-ui.test.mjs` | **失败，基线既有** | 失败项为 `panels/model-assistant` 中带分号的既有文案；这些源文件和测试本轮均未修改，HEAD 中同样存在同样文案，与本批 `engine/` 改名无关 |
| `node --test tests/physical-signals.test.mjs` | 8/8 通过 | 最终串行复跑，含差分别名防护 |
| `node --test tests/calc-parts.test.mjs` | 25/25 通过 | 含 Buck/Boost 实际放置和仿真、解析纹波对照 |
| `node --test tests/calc-adv-power.test.mjs` | 25 通过、0 失败、2 跳过 | 跳过原因：未配置 `BSPICE_MODELS`；含真实仿真和会话迁移 |
| `node --test tests/calc-circuit.test.mjs` | 17/17 通过 | 含电路放置、分析和测量 |
| 电抗/dB/滤波/分压联合测试 | 24/24 通过 | `calc-reactance`、`calc-db`、`calc-filter`、`calc-divider` |
| `auto-step` 与 `duty` | 31/31 通过 | 代码冻结后复跑；此前并发编辑导致的模块加载超时未计为失败 |
| `calc-adv-timing.test.mjs` | 43 通过、0 失败、1 跳过 | 跳过原因：没有支持 `tdelay` 的指定新引擎；555 视图、放置和模型最终修改后独立复跑，含真实仿真、放置和容差测试 |
| `calc-pcb.test.mjs` | 35/35 通过 | 覆盖 IPC 公式、阻抗、SVG 流程和电路动作 |
| `calc-hunt-hf.test.mjs` | 27/27 通过 | 覆盖极端状态、IPC-2152、差分模型和注册契约 |
| `series-on-crossed-wire.test.mjs` | 2/2 通过 | 交叉导线相关放置回归 |
| `cargo test -p bs-unzip` | 12/12 通过 | 覆盖路径穿越、CRC、限额、长路径和临时文件清理 |
| 示例脚本 `node --check` | 4/4 通过 | 最终版本由主会话复跑；仅语法验证，完整 `validate.mjs` 仍被下述既有 `editor-pins` 问题阻塞 |
| 示例脚本 AST 与内存差分（执行代理回报） | 通过 | HEAD/工作区归一化 AST 仅标识符和等价简写不同；21 组 `checkCircuit` 输入、构建器/`dumpBsc`、`partition/compare` 和测量格式化结果一致。主会话未独立复跑 |
| 三个示例静态校验（执行代理回报） | 3 circuits，0 errors，0 warnings | `voltage-divider`、`audio-mixer-three-inputs`、`carry-lookahead-adder-4bit`；通过单次进程内临时 `.ts` 解析钩子绕过 `ext-pins`，未修改加载器。另完成同文件层次化连通性比较：32 parts、36 nets 一致；未运行真实仿真 |
| 重命名差异数字字面量抽查 | 通过 | 555 模型数字计数与 HEAD 完全一致；四个示例脚本的数字和正则字符串计数一致。PCB/555/中继差异已逐项检查为注释、模板变量改名或删除未使用常量；完整模板字符串扫描受嵌套反引号干扰，未将其作为字符串守恒证据。该检查不替代行为测试 |
| 示例 `validate.mjs` | **未通过，未进入示例检查** | 启动时找不到临时目录中的 `./ext-pins`；相关加载器和 `pins.ts` 在 HEAD 中未被本轮修改，需独立修复 |
| Python QA 抽样真实 native 仿真 | 两轮共 16/16 通过 | 不是完整 part-battery；未运行 headless Chrome/live 全路径 |
| Python 模板与 taxonomy 内存生成对照 | 输出一致 | 未重写大量生成 JSON；taxonomy 既有 `check()` 数据断言失败在基线同样存在 |
| 本地中继健康检查 | 通过，7 个场景 | 使用随机端口，未重启用户的 47990/47801 服务 |
| 中继超限请求 | 连接关闭后健康检查仍通过 | 验证进程未被超大请求拖垮 |
| 三个绘图场景状态机 | RC 13、divider 13、rectifier 19 次调用 | 使用模拟工具返回的 `points=5012`，是控制流测试，**不是真实电路仿真** |
| `git diff --check` | 通过 | 555 模型和文档更新后再次执行；未发现空白错误，已跟踪改动 114 个文件 |
| 冲突标记与未跟踪文件 | 检查通过 | 改动源码/文档未发现冲突标记；未跟踪项为两份文档、Buck `keys.ts` 和两张既有用户截图，未删除截图 |

### 未作为通过证据的运行

- 在大量文件并发编辑期间启动的 UI `quick` 全套被主动停止，出现过 Vite 模块加载超时，**不计入通过**。
- 高级功率测试在迁移中间态曾出现 7 项、随后 3 项、2 项失败；这些失败用于定位旧输入未归一化、`placed()` 工作点和测试字段迁移问题。最终修复后才采用上表结果。
- 未运行完整 Python part-battery、完整 UI 全量测试、所有浏览器交互、完整安装包验证或真实厂商模型库测试。

## 5. 文档维护规则

1. 每完成一个批次，只更新本文件的对应行和实际测试结果，不把“计划修改”写成“已完成”。
2. 命令必须注明执行目录、测试文件和跳过原因；没有运行的检查写“未运行”。
3. 提交后补充提交哈希；未提交时明确写“工作区改动”，不能写“已发布”。
4. 若某既有失败与本次修改无关，记录基线证据和独立问题编号，不得通过放宽断言或删除测试消除。
5. 新增外部字段迁移时，同时链接契约文档、迁移实现和回归测试；只改内部变量不需要伪造版本迁移。
