/**
 * 命令与菜单路径的显示层翻译。
 *
 * 背景/约束：不能修改 coreCommands.ts 的注册文案和 menuPath，因为快捷键搜索、测试和命令执行
 * 都依赖英文原文。这里按稳定的命令 id 提供中文显示名；未收录的低频命令回退 c.label。
 * 后续模型助手入口也可调用 commandLabel()，无需复制一份翻译。
 */
import { formatMessage, locale, type Language } from './core';

/** 命令 id 到中文显示名；不在表中的 id 保留英文，避免误译模型/SPICE 关键字。 */
const COMMAND_ZH: Readonly<Record<string, string>> = {
  'file.new': '新建电路',
  'file.open': '打开…',
  'file.save': '保存',
  'file.saveAs': '另存为…',
  'file.restoreSession': '启动时重新打开上次会话',
  'file.recoverKept': '恢复未保存的电路',
  'file.quit': '退出 BetterSPICE',
  'file.close': '关闭标签页',
  'tab.next': '下一个标签页',
  'tab.prev': '上一个标签页',
  'file.report': '生成报告…',
  'file.reportAll': '生成包含所有章节的报告',
  'file.import': '导入 KiCad / EasyEDA / LTspice / Altium / Multisim / SPICE…',
  'file.exportNetlist': '导出 SPICE 网表…',
  'file.share': '分享链接…',
  'file.exportHtml': '导出交互式 HTML…',
  'file.exportPng': '导出图像（SVG / PNG）…',
  'edit.undo': '撤销',
  'edit.redo': '重做',
  'edit.cut': '剪切',
  'edit.copy': '复制',
  'edit.paste': '粘贴',
  'edit.delete': '删除',
  'edit.duplicate': '创建副本',
  'edit.selectAll': '全选',
  'edit.rotate': '旋转',
  'edit.rotateCcw': '逆时针旋转',
  'edit.mirror': '镜像',
  'edit.subcircuit': '从选中内容创建模块…',
  'part.bypass': '旁路器件（不参与仿真）或恢复',
  'part.bypassShort': '将器件旁路为短路（两引脚间的导线）',
  'part.unbypass': '将器件放回电路（结束旁路）',
  'part.assignModel': '分配模型…',
  'part.quickModel': '从数据手册创建快速模型…',
  'part.movePins': '移动引脚（编辑符号）…',
  'part.builtinSymbol': '使用内置符号',
  'view.schematic': '原理图视图',
  'view.analysis': '分析视图',
  'view.split': '分屏视图',
  'view.zoomIn': '放大',
  'view.zoomOut': '缩小',
  'view.fit': '缩放至适合',
  'view.currentFaster': '加快电流点',
  'view.currentSlower': '减慢电流点',
  'view.currentFit': '按选中内容适配电流点速度',
  'view.currentReset': '重置电流点速度',
  'view.energy': '能量视图',
  'view.tolBand': '示波器中的容差带（实时视图旁的角点引擎）',
  'view.tolBandEvery': '容差带：每个角点都使用所有空闲引擎（关闭：最多 8 个引擎）',
  'view.energyAverage': '能量数值使用滑动平均（关闭：瞬时值）',
  'view.hideLibrary': '隐藏器件库',
  'view.hideInspector': '隐藏检查器和测量',
  'view.hideDock': '隐藏停靠面板（示波器和各面板）',
  'view.nextPane': '下一个窗格（器件库、画布、检查器、停靠区）',
  'view.prevPane': '上一个窗格',
  'view.resetLayout': '重置窗格尺寸',
  'view.scope': '示波器',
  'view.bode': '波特图',
  'view.fft': 'FFT',
  'view.logic': '逻辑分析仪',
  'view.console': '控制台',
  'view.diagnostics': '诊断',
  'view.activity': '活动',
  'view.modules': '模块',
  'view.followAI': '跟随 AI',
  'view.theme': '下一个主题（Dark、Graphite、Slate、Gray、Light）',
  'view.theme.dark': '主题：深色（近黑色，默认）',
  'view.theme.graphite': '主题：石墨灰（深灰，比 Dark 略亮）',
  'view.theme.slate': '主题：板岩蓝灰（冷蓝灰，介于 Graphite 和 Gray）',
  'view.theme.gray': '主题：灰色（浅灰，比 Light 柔和）',
  'view.theme.light': '主题：亮色（白色面板）',
  'view.openBrowser': '在浏览器中打开（在网页浏览器标签页中使用应用）',
  'view.vcolor': '橙色和蓝色电压（关闭：绿色和红色）',
  'view.look.classic': '实时外观：经典（按电路缩放电压配色，均匀电流点）',
  'view.look.new': '实时外观：新版（1 mV 至 1 kV 统一电压刻度，点大小表示电流）',
  'view.vlegend': '电压图例（新版外观的颜色刻度，位于画布角落）',
  'view.opOnSchematic': '原理图上的工作点（最近一次工作点运行的网络电压和器件电流）',
  'palette': '命令面板',
  'view.menuBar': '打开菜单栏',
  'view.language.choose': '选择语言…',
  'view.language.en': '语言：English',
  'view.language.zh': '语言：中文',
  'tool.select': '选择工具',
  'tool.wire': '导线',
  'tool.bus': '总线',
  'tool.busEntry': '总线分支',
  'tool.label': '网络标签',
  'tool.global': '全局标签',
  'tool.port': '图纸端口',
  'tool.power': '电源标志',
  'tool.power5': '电源：+5V（电源轨标志、电压源）',
  'tool.power3v3': '电源：+3.3V（电源轨标志、电压源）',
  'tool.power12': '电源：+12V（电源轨标志、电压源）',
  'tool.powerm12': '电源：-12V（电源轨标志、电压源）',
  'tool.powerm5': '电源：-5V（电源轨标志、电压源）',
  'tool.gnd': '接地',
  'tool.probe': '探针',
  'tool.meter': '电表探针（在原理图上显示数值）',
  'tool.text': '文本',
  'tool.line': '直线',
  'tool.rect': '矩形',
  'tool.circle': '圆形',
  'place.res': '电阻',
  'place.cap': '电容',
  'place.ind': '电感',
  'place.diode': '二极管',
  'place.led': 'LED',
  'place.npn': 'NPN 三极管',
  'place.pnp': 'PNP 三极管',
  'place.nmos': 'N 沟道 MOSFET',
  'place.pmos': 'P 沟道 MOSFET',
  'place.njf': 'JFET',
  'place.opamp': '运算放大器',
  'place.subckt': '子电路 / IC',
  'place.reg': '电源模块',
  'place.relay': '继电器',
  'place.switch': '开关',
  'place.vdc': '直流电压源',
  'place.vsin': 'AC（正弦）源',
  'place.vpulse': '脉冲源',
  'place.wireseg': '导线（长度、线规）：R + L，无接地',
  'place.tline.ideal': '传输线：理想线（Z0、延迟）',
  'place.tline.microstrip': '传输线：PCB 走线（微带线）',
  'place.tline.stripline': '传输线：PCB 走线（带状线）',
  'place.tline.cpwg': '传输线：PCB 共面波导',
  'place.tline.wire': '传输线：对地导线',
  'place.tline.pair': '传输线：导线对',
  'place.tline.coax': '传输线：同轴电缆',
  'place.tline.twisted': '传输线：双绞线',
  'place.tline_diff.microstrip': '差分对：PCB 微带线',
  'place.tline_diff.stripline': '差分对：PCB 带状线',
  'place.tline_diff.twisted': '差分对：双绞线',
  'place.tline_diff.wires': '差分对：对地导线对',
  'place.tline_diff.ideal': '差分对：理想线对',
  // 器件库分类在“放置”菜单中以 place.tax.<子类别 id> 注册（panels/library/taxkeys.ts）。
  'place.tax.transformer': '变压器',
  'place.tax.optocoupler': '光耦',
  'place.tax.magnetic': '磁传感器与霍尔传感器',
  'place.tax.generic': '通用模拟传感器',
  'place.tax.gates': '门电路与反相器',
  'place.tax.packages': '经典 74xx / 4000 封装',
  'place.tax.crystal': '晶体',
  'place.tax.oscillator': '振荡器模块（XO、TCXO、VCXO、MEMS）',
  'place.tax.header': '排针、端子与板级连接器',
  'place.tax.testpoint': '测试点',
  'place.tax.dc': '直流电机、风扇、振动电机',
  'place.relayLatch': '闭锁继电器',
  'place.fuse': '保险丝',
  'place.idc': '电流源',
  'sim.toggle': '运行 / 暂停实时仿真',
  'sim.step': '前进一个时间步',
  'sim.reset': '重置到 t = 0',
  'sim.startRest': '从静止开始（上电状态）',
  'sim.speed1000': '时基 1 ms/s',
  'sim.speed100': '时基 10 ms/s',
  'sim.speed10': '时基 100 ms/s',
  'sim.speed1': '时基 1 s/s（实时）',
  'sim.simulate': '仿真（瞬态，精确）',
  'sim.setup': '仿真设置…',
  'sim.predictor': 'Newton 预测器（更快，但非精确）',
  'analysis.tran': '瞬态分析（.tran）',
  'analysis.ac': 'AC 扫描（.ac）',
  'analysis.dc': 'DC 扫描（.dc）',
  'analysis.op': '工作点（.op）',
  'analysis.step': '参数步进（.step）',
  'analysis.fft': 'FFT',
  'analysis.tol': '容差（Monte Carlo、最坏情况）',
  'analysis.noise': '噪声分析（.noise）',
  'analysis.pz': '零极点（.pz）',
  'analysis.loop': '环路增益（稳定性）',
  'analysis.view': '显示结果（分析视图）',
  'analysis.rerun': '重新运行上次分析',
  'analysis.kickRun': '施加启动激励并仿真',
  'analysis.kickAlways': '始终为振荡器施加启动激励',
  'file.importModels': '导入模型文件…',
  'file.importReport': '导入报告…',
  'file.openModelFolder': '打开模型文件夹…',
  'file.recent.clear': '清除最近打开的文件',
  'view.suggestProbes': '为没有探针的电路建议探针',
  'tools.wizard': '器件向导（Part Wizard）…',
  'tools.calc': '计算器…',
  'tools.calcWindow': '计算器窗口',
  'tools.symbolEditor': '符号编辑器…',
  'tools.myParts': '我的器件（器件库）',
  'tools.search': '搜索模型和器件',
  'tools.modelAssistant': '查找相似模型 / 派生副本…',
  'tools.mcpSettings': 'MCP / Agent 连接…',
  'tools.aiDemo': '模拟 AI 代理会话（演示）',
  'tools.clearActivity': '清除活动记录',
  'tools.clearConsole': '清除控制台',
  'scope.addSelection': '将选中的器件添加到示波器',
  'scope.new': '新建示波器窗格',
  'scope.cursors': '示波器光标',
  'scope.link': '链接示波器时间轴',
  'scope.fit': '示波器：重置缩放',
  'examples.open': '浏览示例…',
  'help.shortcuts': '键盘快捷键',
  'help.guide': '用户指南',
  'help.manual': '用户手册（PDF）',
  'help.tour.quick': '快速入门（约 2 分钟）',
  'help.tour.full': '完整向导',
  'help.whatsnew': '新增功能',
  'help.website': 'BetterSPICE 网站（bspicesim.com）',
  'help.notices': '许可与声明',
  'help.claude': '连接 Claude…',
  'help.updates': '检查更新…',
  'help.autoUpdates': '自动检查更新',
  'help.report': '报告问题…',
  'help.suggest': '功能建议…',
  'help.patch': '安装补丁文件…',
  'help.logFolder': '打开日志文件夹',
  'help.about': '关于 BetterSPICE',
  'calc.filter': '计算器：低通 / 高通滤波器',
  'calc.led': '计算器：LED 限流电阻',
  'calc.lc': '计算器：LC 谐振与 Q 值',
  'calc.crystal': '计算器：晶振负载电容',
  'calc.reactance': '计算器：电抗',
  'calc.divider': '计算器：分压器',
  'calc.opamp': '计算器：运放增益',
  'calc.buck': '计算器：降压与升压级',
  'calc.db': '计算器：dB 与单位换算',
  'calc.thermal': '计算器：散热器与结温',
  'calc.atten': '计算器：衰减器',
  'calc.impedance': '计算器：走线阻抗',
  'calc.wire': '计算器：线规与熔断电流',
  'calc.timer555': '计算器：555 定时器',
  'calc.trace': '计算器：PCB 走线电流与宽度',
  'calc.via': '计算器：过孔电流与寄生参数',
  'calc.tau': '计算器：时间常数',
};

/** 菜单路径中的分组名；只翻译界面分组，不触碰用于排序的英文 menuPath。 */
const MENU_SEGMENT_ZH: Readonly<Record<string, string>> = {
  File: '文件', Edit: '编辑', View: '视图', Place: '放置', Simulate: '仿真', Analysis: '分析',
  Tools: '工具', Examples: '示例', Help: '帮助', 'MCP & Agent connections': 'MCP 与 Agent 连接',
  Theme: '主题', 'Live look': '实时外观', 'Scope tools': '示波器工具', 'Show tab': '显示标签页',
  Speed: '速度', Threads: '线程', Language: '语言', 'Transmission line': '传输线', 'Differential pair': '差分对',
  Recent: '最近使用', Other: '其他',
  // 传输线子菜单（place.tline.* 的 menuPath 第三段）。
  'Plain wire (length, mm² or AWG)': '普通导线（长度、mm² 或 AWG）',
  'Ideal line (Z0, delay)': '理想线（Z0、延迟）',
  'PCB trace (microstrip)': 'PCB 走线（微带线）',
  'PCB trace (stripline)': 'PCB 走线（带状线）',
  'PCB coplanar waveguide': 'PCB 共面波导',
  'Wire over ground': '对地导线',
  'Wire pair': '导线对',
  'Coax cable': '同轴电缆',
  'Twisted pair': '双绞线',
  // 器件库分类（“放置”菜单里的类别段与 place.tax.* 的显示名）。
  Transformers: '变压器',
  Optocouplers: '光耦',
  'Magnetic and Hall sensors': '磁传感器与霍尔传感器',
  'Generic analog sensor': '通用模拟传感器',
  'Gates and inverters': '门电路与反相器',
  'Classic 74xx / 4000 packages': '经典 74xx / 4000 封装',
  Crystals: '晶体',
  'Oscillator modules (XO, TCXO, VCXO, MEMS)': '振荡器模块（XO、TCXO、VCXO、MEMS）',
  'Headers, terminals and board connectors': '排针、端子与板级连接器',
  'Test points': '测试点',
  'DC motors, fans, vibration motors': '直流电机、风扇、振动电机',
  // 视图菜单的其余子菜单项（View/Plot drawing、Theme、Live look、Scope tools）。
  'Plot drawing': '绘图方式', Automatic: '自动', 'Graphics card': '显卡', Processor: '处理器',
  Dark: '深色', Graphite: '石墨灰', Slate: '板岩蓝灰', Gray: '灰色', Light: '亮色', 'Next theme': '下一个主题',
  Classic: '经典', New: '新版',
  'Add selection to scope': '将选中项添加到示波器', 'New scope': '新建示波器', Cursors: '光标',
  'Link time axes': '链接时间轴', 'Reset zoom': '重置缩放',
  // 分析视图的“显示标签页”子项（Analysis/Show tab/...）。
  Transient: '瞬态', 'AC sweep': 'AC 扫描', 'DC sweep': 'DC 扫描', 'Operating point': '工作点',
  'Parameter step': '参数步进', FFT: 'FFT',
};

/** 分析视图标签的中文名，用于动态注册的 analysis.show.* 命令。 */
const ANALYSIS_TAB_ZH: Readonly<Record<string, string>> = {
  tran: '瞬态', ac: 'AC 扫描', dc: 'DC 扫描', op: '工作点', step: '参数步进', fft: 'FFT',
};

/** 命令显示所需的最小结构，避免 i18n 内核依赖 shell/commands.ts 造成循环。 */
export interface CommandLike { id: string; label: string; menuPath?: string }

/**
 * 按命令 id 翻译可见名称，并保留英文兜底。
 *
 * 背景/约束：读取 locale signal，因此在 Preact 渲染中调用会随语言切换重绘；英文环境严格返回
 * command.label，不改变任何既有菜单文案。动态线程、主题和分析标签单独处理，未知 id 返回原文。
 *
 * @param command 至少包含 id 与英文 label 的命令对象；menuPath 可选，当前函数不依赖它。
 * @param language 可选语言；省略时使用当前 locale，供非组件代码显式查询。
 * @returns 中文命令名；未收录或 English 时返回 command.label。
 * @example
 * commandLabel({ id: 'file.save', label: 'Save' }, 'zh'); // '保存'
 * commandLabel({ id: 'custom.ai', label: 'AI action' }, 'zh'); // 'AI action'
 */
export function commandLabel(command: CommandLike, language: Language | string = locale.value): string {
  if (language !== 'zh') return command.label;
  const fixed = COMMAND_ZH[command.id];
  if (fixed) return fixed;
  if (command.id === 'sim.threads.auto') {
    const n = /\((\d+)\)/.exec(command.label)?.[1];
    return n ? `线程：自动（${n}）` : '线程：自动';
  }
  const thread = /^sim\.threads\.(\d+)$/.exec(command.id);
  if (thread) return `线程：${thread[1]}`;
  const shown = /^analysis\.show\.([a-z]+)$/.exec(command.id);
  if (shown) return `分析视图：${ANALYSIS_TAB_ZH[shown[1]] ?? shown[1]}标签页`;
  // 最近文件的文件名是用户数据，只翻译固定的“最近打开”前缀，不能把整个 label 当词典键。
  if (/^file\.recent\.\d+$/.test(command.id)) return command.label.replace(/^Recent: /, '最近打开：');
  return command.label;
}

/**
 * 翻译菜单路径中的单个分组或顶层菜单名。
 *
 * 背景/约束：只处理已知分组；SPICE 分析名、厂商分类和动态示例名不在此翻译。
 * 英文输入在 English 模式原样返回，确保测试选择器和菜单路径不变。
 *
 * @param segment menuPath 中按 '/' 拆分出的一段，例如 'Theme'。
 * @param language 可选语言，默认读取当前 locale。
 * @returns 已知分组的中文显示名；未知段或 English 返回原 segment。
 * @example
 * menuSegment('Theme', 'zh'); // '主题'
 * menuSegment('Transient', 'zh'); // 'Transient'
 */
export function menuSegment(segment: string, language: Language | string = locale.value): string {
  if (language !== 'zh') return segment;
  return MENU_SEGMENT_ZH[segment] ?? segment;
}

/**
 * 翻译完整菜单路径的首段（命令面板、快捷键分组等）。
 *
 * 背景/约束：仅替换第一个 '/' 前的顶层菜单名；没有路径的命令归入 Other 时由调用方使用 t()。
 *
 * @param path 英文 menuPath，例如 'View/Diagnostics'；空字符串可省略。
 * @param language 可选语言，默认当前 locale。
 * @returns 本地化后的首段；无 '/' 时处理整个字符串，空路径返回 ''。
 * @example
 * menuPathLabel('View/Diagnostics', 'zh'); // '视图'
 */
export function menuPathLabel(path: string | undefined, language: Language | string = locale.value): string {
  if (!path) return '';
  return menuSegment(path.split('/')[0] ?? '', language);
}

/**
 * 生成快捷键搜索用的文本：中文显示名加英文原文。
 *
 * 背景/约束：不能替换 c.label 后再搜索，否则用户沿用英文关键词（如 zoom）会找不到命令。
 * 此函数只读，不改变命令对象。
 *
 * @param command 命令对象。
 * @returns 包含当前语言显示名、英文 label、英文 menuPath 和 id 的小写前原文；调用方自行 toLowerCase。
 * @example
 * commandSearchText({ id: 'view.fit', label: 'Zoom to fit', menuPath: 'View/Fit' });
 * // 中文环境包含 '缩放至适合' 与 'Zoom to fit'
 */
export function commandSearchText(command: CommandLike): string {
  return `${commandLabel(command)} ${command.label} ${command.menuPath ?? ''} ${command.id}`;
}

/**
 * 翻译快捷键对话框中的固定菜单标题；Other 等动态分组也走同一入口。
 *
 * @param menu 顶层菜单英文名或 'Other'。
 * @returns 当前语言的菜单标题；未知名称回退原文。
 * @example
 * menuTitle('Help'); // '帮助'（中文环境）
 */
export function menuTitle(menu: string): string {
  const key = `menu.${menu}`;
  const translated = formatMessage(locale.value, key);
  return translated === key ? menu : translated;
}
