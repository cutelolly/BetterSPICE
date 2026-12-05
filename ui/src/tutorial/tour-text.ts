/**
 * 教程显示层的中英文案映射。
 *
 * 背景/约束：steps-quick.ts 与 steps-full.ts 中的英文原文同时承担自动化测试、选择器说明和
 * 操作契约，不能直接替换。本模块按稳定的步骤 id 提供中文显示文本，只在渲染时查询；
 * 不修改步骤检查、练习电路、CSS 选择器、命令 id 或模型数据。所有 {key:...}、{models}、
 * {examples}、HTML 标签和电路标识必须与英文原文保持一致，缺译时安全回退英文。
 */
import { locale, formatMessage } from '@/i18n/core';
import type { Chapter, Step } from './types';

/** 可在步骤卡片中本地化的文本字段；points 是字符串数组，单独由 localizedStepPoints 处理。 */
type StepTextField = 'title' | 'body' | 'wait' | 'done' | 'hint' | 'next';

/** 单个步骤的中文文案；未提供的字段继续显示英文，便于新增步骤时渐进翻译。 */
interface StepTextZh {
  title: string;
  body: string;
  wait?: string;
  done?: string;
  hint?: string;
  points?: readonly string[];
  next?: string;
}

/** 快速入门与完整向导的逐步骤中文文案，键必须与 Step.id 完全一致。 */
const STEP_TEXT_ZH: Readonly<Record<string, StepTextZh>> = {
  'q-library': {
    title: '在器件库中查找器件',
    body: '所有器件都从这里开始。打开一个分类并点击图块，或在搜索框中输入，浏览 <b>{models}</b> 个模型。按 {key:tools.search} 可从任意位置跳到搜索框。',
  },
  'q-place': {
    title: '放置一个电阻',
    body: '每种器件都有一个单键快捷键。电阻是 {key:place.res}。拿起它后，在图纸上想要放置的位置点击。',
    wait: '按 {key:place.res}，然后点击图纸上的虚线位置。',
    done: '<b>R1</b> 已放到图纸上，默认阻值为 1 k&#937;。放置工具会保持启用，直到你按 <kbd>Esc</kbd>；向导已帮你收起该工具。',
  },
  'q-wire-in': {
    title: '连接两个引脚',
    body: '从一个引脚拖到另一个引脚，导线会自动连接两者。如果你更喜欢点击操作，{key:tool.wire} 可选择导线工具。',
    wait: '从 <b>V1</b> 的顶部引脚拖到 <b>R1</b> 的左侧引脚。',
    done: 'V1 与 R1 已连接。这段导线现在是一个网络：网络上的所有位置共享同一电压。',
    hint: '这段导线没有把 V1 的顶部引脚连接到 R1 的左侧引脚。按 {key:edit.undo} 撤销，再从一个引脚拖到另一个引脚。',
  },
  'q-wire-out': {
    title: '闭合回路',
    body: '再连接一根导线，把电阻接到电容。回路闭合后，导线会按电压着色，电流点开始移动：电路其实一直在运行，现在已经形成完整回路。',
    wait: '从 <b>R1</b> 的右侧引脚拖到 <b>C1</b> 的顶部引脚。',
    done: '回路已闭合：电源通过 R1 为 C1 充电。',
    hint: '这段导线没有把 R1 的右侧引脚连接到 C1 的顶部引脚。按 {key:edit.undo} 撤销，再从一个引脚拖到另一个引脚。',
  },
  'q-probe': {
    title: '添加探针',
    body: '探针会把一根导线的电压送到示波器。按 {key:tool.probe}，然后点击一根导线。',
    wait: '按 {key:tool.probe}，然后点击 <b>V1</b> 与 <b>R1</b> 之间的导线。',
    done: '探针已放到图纸上，它的波形已显示在示波器中。',
  },
  'q-run': {
    title: '运行并读取示波器',
    body: '<b>运行</b>用于启动和暂停实时仿真（{key:sim.toggle}）。<b>时基</b>控制仿真时间的流逝速度，{key:sim.speed1000} 到 {key:sim.speed1} 可选择速度。示波器会实时绘制探针看到的信号。',
    wait: '点击工具栏中的 <b>运行</b>，或按 {key:sim.toggle}。',
    done: '电路正在运行。按 {key:sim.speed10} 加快电路时间，或按 {key:sim.speed1000} 减慢，并观察示波器变化。',
  },
  'q-change': {
    title: '运行中修改参数',
    body: '点击 <b>C1</b>，然后在检查器中修改电容值：输入新值并按 <kbd>Enter</kbd>，或拖动滑块。示波器会立即响应，无需重新启动仿真。',
    wait: '点击 <b>C1</b>，然后在检查器中为 <b>电容</b> 设置一个新值。',
    done: 'C1 已修改，电路仍保持运行。按 {key:edit.undo} 可恢复原值。',
  },
  'q-help': {
    title: '随时再次打开',
    body: '两个教程都位于 <b>帮助</b> 菜单。<b>快速入门</b>就是这个约两分钟的教程；<b>完整向导</b>会介绍应用的每个部分，并记住你到达的章节。也可以使用命令面板：按 {key:palette}，然后输入 <b>tour</b>。',
    next: '完成',
  },

  'w-menu': {
    title: '菜单与视图切换',
    body: '应用的所有功能都在菜单中，快捷键显示在对应命令旁。右侧是电路名称及 <b>已保存</b>、<b>已修改</b> 或 <b>未保存</b> 状态，以及 <b>原理图</b>、<b>分析</b> 和 <b>分屏</b> 视图切换。',
  },
  'w-tool': {
    title: '工具栏',
    body: '这里有撤销和重做、绘图工具（选择、导线、探针）、<b>运行</b> 和 <b>暂停</b>、单步、归零、电路时间、<b>时基</b>以及电流点速度。右侧的 <b>仿真</b> 会运行一次精确瞬态分析（{key:sim.simulate}）。',
  },
  'w-lib': {
    title: '器件库',
    body: '器件和模型都在这里。点击图块拿起器件，再点击图纸放置。分类标题旁的快捷键（电阻为 {key:place.res}）可拿起该分类的主要器件。筛选标签可按厂商或模型格式过滤，<b>我的器件</b>保存你自己的器件。',
  },
  'w-canvas': {
    title: '缩放图纸',
    body: '图纸就是原理图。仿真运行时，导线颜色表示电压，移动的点表示电流。将指针停在任意对象上可查看其读数。',
    wait: '在图纸上滚动鼠标滚轮，以指针位置为中心缩放。用中键或右键拖动可平移。按 {key:view.fit} 可显示全部内容。',
    done: '图纸会以指针所在位置为中心缩放。按 {key:view.fit} 可让整个电路重新适应窗口。',
  },
  'w-side': {
    title: '检查器与测量',
    body: '<b>检查器</b>显示选中的器件：读数、模型和参数，每个参数都有滑块。下方的 <b>测量</b> 实时列出每个器件的数值、电压、电流和功率。',
  },
  'w-dock': {
    title: '停靠面板',
    body: '底部标签页包含 <b>示波器</b>、<b>波特图</b>、<b>FFT</b>、<b>逻辑分析仪</b>、<b>控制台</b>、<b>诊断</b>、<b>活动</b> 和 <b>模块</b>。{key:view.scope} 到 {key:view.modules} 按此顺序打开它们。',
  },
  'w-status': {
    title: '状态栏',
    body: '它显示当前实时引擎、运行或暂停状态、时间步长，以及电路存在的问题数量（<b>诊断</b>标记，{key:view.diagnostics}）。使用工具时，还会提示点击将执行什么操作。',
  },
  'w-palette': {
    title: '命令面板',
    body: '任意菜单命令都可以按名称查找，器件和模型也可以。',
    wait: '按 {key:palette}。',
    done: '输入几个字母，按 <kbd>Enter</kbd> 执行最匹配的命令，或按 <kbd>Esc</kbd> 关闭。继续下一步时，向导会自动关闭它。',
  },

  'd-keys': {
    title: '每种器件都有快捷键',
    body: '按一个字母即可拿起器件：{key:place.res} 电阻、{key:place.cap} 电容、{key:place.ind} 电感、{key:place.diode} 二极管、{key:place.vdc} 电压源、{key:tool.gnd} 接地。<b>放置</b>菜单列出所有器件及其快捷键。按 <kbd>Esc</kbd> 可放下当前器件。',
  },
  'd-place': {
    title: '放置一个电感',
    body: '器件会吸附到网格。用快捷键拿起器件，然后点击放置。',
    wait: '按 {key:place.ind}，然后点击电阻下方的虚线位置。',
    done: '<b>L1</b> 已放到图纸上。它尚未连接任何导线，因此不会影响电路。放置工具会保持启用，直到按 <kbd>Esc</kbd>；向导已帮你收起该工具。',
  },
  'd-move': {
    title: '移动器件',
    body: '拖动器件主体即可按网格移动。松开后，它会停在新位置。',
    wait: '将 <b>L1</b> 拖到新位置。',
    done: 'L1 已移动。撤销（{key:edit.undo}）可按顺序撤回任意编辑。',
  },
  'd-rotate': {
    title: '旋转器件',
    body: '点击器件将其选中，然后旋转。相同的快捷键也可旋转仍停留在指针上的待放置器件。',
    wait: '点击 <b>L1</b>，然后按 {key:edit.rotate}。',
    done: 'L1 已旋转四分之一圈。{key:edit.mirror} 可镜像器件。',
  },
  'd-label': {
    title: '为网络命名',
    body: '网络是同一根导线连接的所有位置。命名后，所有读数都会使用你的名称，而不是自动生成的名称。',
    wait: '按 {key:tool.label}，点击 <b>R1</b> 与 <b>C1</b> 之间的导线，输入名称并按 <kbd>Enter</kbd>。',
    done: '该网络已有名称。按 <kbd>Esc</kbd> 退出标签工具。即使没有导线连接，同名标签也会把对应网络连接起来。',
  },
  'd-undo': {
    title: '随时可以撤销',
    body: '每次编辑都是一个可按顺序撤回、并可重新恢复的步骤。',
    wait: '按 {key:edit.undo}。按 {key:edit.redo} 可恢复该步骤。',
    done: '最后一次编辑已撤销，并等待通过 <b>重做</b>恢复。每个标签页都保留独立的撤销历史，因此不会混入你自己的电路。',
    hint: '还没有可撤销的操作。请点击 <b>帮我完成</b>，或返回上一步先进行一次编辑。',
  },
  'd-select': {
    title: '选择、复制、删除',
    body: '点击一个器件，或拖出选框选中多个器件。{key:edit.copy} 和 {key:edit.paste} 用于复制和粘贴，{key:edit.duplicate} 创建副本，{key:edit.delete} 删除；方向键可将选中对象移动一个网格（按住 <kbd>Shift</kbd> 移动五格）。',
  },

  'p-search': {
    title: '搜索器件库',
    body: '一个搜索框即可覆盖 {models} 个模型、器件和示例。',
    wait: '按 {key:tools.search} 跳到搜索框，然后输入 <b>op amp</b> 或器件型号。',
    done: '搜索框下方会显示匹配结果。点击其中一项即可拿起器件。按 <kbd>Esc</kbd> 离开搜索框。',
  },
  'p-chips': {
    title: '按厂商或格式筛选',
    body: '搜索框下方的标签可将列表缩小到特定厂商或模型格式，例如 <b>TI</b> 或 <b>LTspice</b>。<b>仅已验证</b>会保留已在 ngspice 中直接运行或转换后运行、且无已知问题的模型。',
  },
  'p-mine': {
    title: '我的器件与器件向导',
    body: '<b>我的器件</b>保存你制作或添加的器件和符号。{key:tools.wizard} 打开 <b>器件向导</b>，引导你根据数据手册构建器件；{key:tools.symbolEditor} 打开符号编辑器。',
  },
  'p-families': {
    title: '打开器件分类的快捷键',
    body: '有些快捷键会拿起整个分类中的常用器件：{key:place.tax.gates} 逻辑门、{key:place.tax.header} 排针、{key:place.tax.crystal} 晶振、{key:place.tax.optocoupler} 光耦。<b>放置</b>菜单列出所有分类及其快捷键，其他变体可在器件库中找到。',
  },

  'm-search': {
    title: '查找带厂商模型的器件',
    body: '器件库中的大多数条目都是来自制造商的真实器件，并附带制造商自己的 SPICE 模型。按器件型号搜索即可找到它们。',
    wait: '按 {key:tools.search}，输入 <b>bat54</b>。',
    done: '匹配结果会列出制造商和模型格式。',
  },
  'm-mark': {
    title: '“≠ 数据手册”标记',
    body: '少数厂商模型带有 <b>≠ 数据手册</b>标记：该模型由制造商提供，但与同一制造商的数据手册存在差异。将指针移到标记上可查看具体差异。这是提示，不是故障，模型仍可运行。',
  },
  'm-place': {
    title: '放置器件',
    body: '点击带 <b>≠ 数据手册</b>标记的 BAT54 行，拿起附带模型的器件，然后点击图纸放置。',
    wait: '在器件库中点击带标记的 <b>BAT54</b> 行，然后点击虚线位置。',
    done: 'BAT54 已作为 <b>X1</b> 放到图纸上，并附带制造商模型。',
  },
  'm-inspector': {
    title: '检查器中的模型',
    body: '检查器会显示模型名称，并在存在差异时重复显示 <b>≠ 数据手册</b>提示，同时提供修改入口：<b>分配模型…</b>可选择其他模型；<b>编辑此模型的副本</b>会在电路内的副本中修改制造商原始参数。',
  },
  'm-assign': {
    title: '分配模型',
    body: '“分配模型”窗口列出适合所选器件的模型，并显示厂商、格式以及实时视图对各模型的处理方式。',
    wait: '选中二极管后，按 {key:part.assignModel}。',
    done: '标签页说明：<b>模型库</b>列出适合此器件的模型，<b>全部参数</b>显示每个数值，<b>模型文本</b>显示制造商原始文本；对于二极管、晶体管等类型，<b>快速模型</b>可根据数据手册数值生成模型。',
  },
  'm-copy': {
    title: '编辑模型副本',
    body: '<b>模型文本</b>标签页显示制造商提供的原始模型。<b>编辑此模型的副本</b>会将其读入编辑器。副本保存在你的电路中，仿真（{key:sim.simulate}）会使用它，而制造商文件永远不会被修改。',
  },
  'm-quick': {
    title: '根据数据手册创建模型',
    body: '没有模型，或不信任现有模型？对于二极管、晶体管、运算放大器和其他多种类型，<b>快速模型</b>可根据数据手册数值拟合模型：输入数值时会即时显示拟合结果。点击 <b>应用</b>前不会修改器件。{key:part.quickModel} 可直接打开它。',
  },

  'l-pause': {
    title: '暂停与运行',
    body: '电路形成完整回路后会立即运行，并在你编辑时保持实时状态。',
    wait: '按 {key:sim.toggle} 暂停。',
    done: '已暂停：时间停止，示波器保留已绘制的波形。按 {key:sim.toggle} 可再次运行。',
  },
  'l-step': {
    title: '逐步骤运行',
    body: '暂停后，你可以每次前进一个时间步，也可以回到零时刻。',
    wait: '按几次 {key:sim.step}。按 {key:sim.reset} 可回到 t = 0。',
    done: '每按一次，电路都会前进一个时间步。',
  },
  'l-timebase': {
    title: '选择时基',
    body: '时基表示每秒钟真实时间对应多少电路时间。示波器始终显示最近六秒的真实时间，因此较慢的时基会显示更短的一段电路时间。',
    wait: '按 {key:sim.speed100} 选择每秒 10 ms，再按 {key:sim.speed10} 选择每秒 100 ms。',
    done: '示波器现在覆盖不同长度的电路时间。{key:sim.speed1000} 为每秒 1 ms，{key:sim.speed1} 为真实时间。',
  },
  'l-edit': {
    title: '运行中修改器件',
    body: '点击器件后，其参数会显示在检查器中，每个参数都有滑块。修改会立即生效，无需重启仿真，并会进入撤销列表成为一个步骤。',
    wait: '点击 <b>R1</b>，然后在检查器中输入新的 <b>电阻</b>值或拖动滑块。',
    done: 'R1 已修改，电路继续运行。观察示波器：输出幅度会变化，到达时间也会改变。',
  },
  'l-dots': {
    title: '颜色与电流点',
    body: '在图纸上，导线颜色表示电压（默认接地以上为绿色、以下为红色），移动的点表示电流。{key:view.currentSlower} 和 {key:view.currentFaster} 可减慢或加快电流点。该速度只用于显示，不会改变仿真。{key:view.vcolor} 可切换为橙色和蓝色。',
  },

  's-probe': {
    title: '在导线上放置探针',
    body: '探针会把一根导线的电压送到示波器。如果点击的是器件而不是导线，则会探测其电流。',
    wait: '按 {key:tool.probe}，然后点击 <b>R1</b> 之后的导线。',
    done: '探针及其波形已出现。探针会随电路一起保存。',
  },
  's-scope': {
    title: '读取示波器',
    body: '每个波形在绘图区上方都有一个标签，显示实时数值：点击可隐藏或显示波形，右键可查看更多操作。在绘图区右键菜单中可设置刻度、触发、光标和统计信息。',
  },
  's-add': {
    title: '添加第二个示波器',
    body: '幅度差异很大的信号需要独立绘图区。第二个示波器位于第一个下方，波形可在两个示波器之间拖动。',
    wait: '点击 <b>+ 示波器</b>。',
    done: '第一个绘图区下方出现了第二个绘图区。',
  },
  's-bode': {
    title: '同一信号的其他视图',
    body: '<b>波特图</b>标签页显示最近一次 AC 扫描（增益和相位随频率变化）。<b>FFT</b> 标签页在波形运行时显示其频谱。',
    wait: '按 {key:view.fft} 打开 FFT，再按 {key:view.scope} 返回示波器。',
    done: '这是第一个波形的频谱。',
  },

  'a-sim': {
    title: '运行精确瞬态分析',
    body: '<b>仿真</b>会按照 <b>仿真时长</b>和你设置的步长从零开始计算电路，并在分析视图中显示结果。需要可测量的数值而不是实时外观时，请使用它。',
    wait: '按 {key:sim.simulate}。',
    done: '窗口已分屏：上方是原理图，下方是分析视图，显示探针从 0 到停止时间的波形。',
  },
  'a-view': {
    title: '分析视图',
    body: '所有分析的结果都以相同方式显示。<b>分屏</b>保留上方原理图，<b>分析</b>让结果占满整个窗口，<b>原理图</b>隐藏结果。{key:view.schematic}、{key:view.analysis} 和 {key:view.split} 可切换。',
  },
  'a-ac': {
    title: '频率扫描',
    body: '{key:analysis.ac} 会在频率范围内扫描电路并绘制波特图：上方为增益，下方为相位。第一次会打开设置窗口，其中的 <b>运行</b>按钮会保存设置；此后按 {key:analysis.ac} 会直接运行。',
    wait: '按 {key:analysis.ac}。如果打开设置窗口，请点击其中的 <b>运行</b>按钮。',
    done: '这就是频率响应：开始时平坦，随后随电容起作用而下降。{key:sim.setup} 可重新打开设置。',
  },
  'a-keys': {
    title: '其他分析',
    body: '每种分析都有快捷键。',
    points: [
      '{key:analysis.op} 工作点：一次显示所有直流电压和电流。',
      '{key:analysis.dc} DC 扫描：扫描电源并绘制响应。',
      '{key:analysis.step} 参数步进：对某个器件的一系列数值分别重新运行。',
      '{key:analysis.fft} FFT：显示瞬态运行的频谱。',
      '{key:sim.setup} 打开当前分析的设置，{key:analysis.rerun} 重新运行最近一次分析。',
    ],
  },
  'a-back': {
    title: '返回原理图',
    body: '读完结果后切换视图。',
    wait: '按 {key:view.schematic}，或点击 <b>原理图</b>。',
    done: '已返回原理图。结果仍保留在分析视图中，直到再次运行分析。',
  },

  'u-select': {
    title: '选择应归为一组的内容',
    body: '模块是电路的一部分，被打包成一个方框，每个离开模块的网络都有一个引脚。它让大型原理图保持易读，并且方框的仿真行为与内部电路完全一致。',
    wait: '在图纸空白处拖出选框，选中 <b>R1</b> 和 <b>C1</b>。',
    done: '两个器件都已选中。',
  },
  'u-create': {
    title: '创建模块',
    body: '窗口会为穿过选区边界的每个网络列出一个引脚，并提供名称、方向和所在边。R1 与 C1 之间的节点位于方框内部，因此不会列出：请使用 <b>为内部网络添加引脚</b>添加它，并将方向设为 <b>输出</b>，以便监视器稍后读取。然后命名模块并点击创建。',
    wait: '按 {key:edit.subcircuit}，为 R1 与 C1 之间的节点添加引脚并设为 <b>输出</b>，然后点击 <b>创建模块</b>。',
    done: 'R1 与 C1 现在组成一个带输入和输出的方框。此修改可作为一个撤销步骤撤回。',
  },
  'u-open': {
    title: '打开方框',
    body: '双击模块可查看内部：同样的电路，方框的每个引脚都有对应端口。标签栏会增加一个模块标签页。',
    wait: '双击模块方框。',
    done: '你已进入模块内部。未选中任何对象时按 <kbd>Backspace</kbd> 可返回上一层。',
  },
  'u-pins': {
    title: '引脚窗口',
    body: '<b>模块</b>标签页列出当前打开或选中模块的引脚：名称、方向、所在边、内部连接的网络，以及实时电压和电流。修改会立即显示在方框上。',
    wait: '按 {key:view.modules}。',
    done: '这里显示模块的引脚。双击方框上的引脚也会打开同一窗口。',
  },
  'u-monitor': {
    title: '监视输入和输出',
    body: '模块窗口中的 <b>监视器</b>标签页实时列出图纸上每个模块的输入和输出电压，并显示从选定输入到选定输出的增益，单位为 V/V 和 dB。',
  },
  'u-up': {
    title: '返回上一层',
    body: '模块是电路的一部分，因此在模块内部编辑就是编辑整个电路。完成后返回顶层。',
    wait: '未选中任何对象时按 <kbd>Backspace</kbd>，或点击电路的标签页。',
    done: '已返回顶层。',
  },

  'g-gates': {
    title: '逻辑门',
    body: '逻辑门、触发器、计数器以及完整的 74xx 和 4000 封装都与其他器件一样：拿起、放置并接线。{key:place.tax.packages} 可拿起经典封装。',
    wait: '按 {key:place.tax.gates} 拿起一个逻辑门，然后点击空白位置。',
    done: '逻辑门已放到图纸上。按 <kbd>Esc</kbd> 收起工具。',
  },
  'g-logic': {
    title: '逻辑分析仪',
    body: '<b>逻辑分析仪</b>标签页是数字波形查看器。它与第一个示波器共用时间轴，并具有触发和边沿测量功能。',
    wait: '按 {key:view.logic}。',
    done: '这是逻辑分析仪标签页。按 {key:view.scope} 返回示波器。',
  },
  'g-console': {
    title: '控制台',
    body: '控制模块和微控制器器件会运行你在器件 <b>代码</b>标签页中编写的程序。代码通过 <b>log</b> 打印的内容以及带行列号的错误会显示在 <b>控制台</b>标签页中。',
    wait: '按 {key:view.console}。',
    done: '这是控制台标签页。在代码器件打印内容之前，它会保持为空。',
  },
  'g-place': {
    title: '控制器与 MCU',
    body: '器件库分类 <b>Microcontrollers and programmable</b> 包含 <b>Controller (code)</b> 模块以及 ATmega328P 等芯片。你可以像其他器件一样接线，并在检查器的 <b>代码</b>标签页中编写程序。',
  },

  'e-file': {
    title: '保存、报告与导出',
    body: '<b>文件</b>菜单可保存电路、生成单文件 HTML <b>报告</b>（{key:file.report}）、将原理图导出为图像（{key:file.exportPng}），以及将电路导出为 SPICE 网表（{key:file.exportNetlist}）。',
  },
  'e-image': {
    title: '导出图像',
    body: '原理图可导出为用于文档的 SVG 或用于幻灯片的 PNG，并支持深色或浅色打印配色。',
    wait: '按 {key:file.exportPng}。',
    done: '这是导出窗口。点击其按钮之前不会写入文件。继续下一步时，向导会关闭它。',
  },
  'e-import': {
    title: '导入设计',
    body: '{key:file.import} 可导入 KiCad 原理图或工程，也可导入 EasyEDA Pro 文件。将文件拖放到窗口中也能完成导入。它会在新标签页中打开，并显示 <b>导入报告</b>，说明哪些内容已匹配模型、哪些尚未匹配。',
  },

  'x-examples': {
    title: '示例',
    body: '{examples} 个现成电路，从 RC 滤波器到电源、放大器和控制器。每个示例都在独立标签页中打开，并标记为 <b>示例</b>，可直接运行和修改。<b>另存为</b>可保留副本。',
    wait: '按 {key:examples.open}。',
    done: '选择分类、搜索并打开一个示例。继续下一步时，向导会关闭此窗口。',
  },
  'x-agent': {
    title: '与 AI 代理协作',
    body: '诸如 Claude Code 之类的 AI 代理可以在你看到的同一电路中工作。你可以在图纸上观看其修改，每次修改都会连同代理名称记录在 <b>活动</b>中（{key:view.activity}）。<b>跟随 AI</b>（{key:view.followAI}）让视图跟随它操作的位置，按 <kbd>Esc</kbd> 可接管。',
  },
  'x-keys': {
    title: '所有快捷键集中在一处',
    body: '快捷键窗口按菜单分组列出所有按键，并提供筛选框。',
    wait: '按 {key:help.shortcuts}。',
    done: '在框中输入可查找快捷键。按 <kbd>Esc</kbd> 关闭。',
  },
  'x-help': {
    title: '帮助',
    body: '<b>帮助</b>菜单可重新打开 <b>快速入门</b>和 <b>完整向导</b>，并打开键盘快捷键、<b>用户指南</b>和关于窗口。将指针悬停在任意内容上并按 {key:help.guide}，用户指南会打开解释该内容的章节。',
    next: '完成本章',
  },
};

/** 完整向导各章节标题、短标题和简介的中文文案，键与 Chapter.id 一致。 */
const CHAPTER_TEXT_ZH: Readonly<Record<string, { title: string; short: string; sub: string }>> = {
  window: { title: '窗口', short: '窗口', sub: '菜单、工具栏、器件库、图纸、检查器、停靠面板、命令面板' },
  drawing: { title: '绘图与编辑', short: '绘图', sub: '放置、移动、旋转、命名网络、撤销、复制' },
  parts: { title: '器件与器件库', short: '器件', sub: '搜索、厂商筛选、我的器件、器件向导' },
  models: { title: '模型', short: '模型', sub: '厂商模型、≠ 数据手册提示、分配模型、编辑副本、快速模型' },
  live: { title: '实时仿真与检查器', short: '实时仿真', sub: '运行、单步、时基、运行中修改器件、电流点' },
  scopes: { title: '探针、示波器与停靠面板', short: '示波器', sub: '探针、波形、第二个示波器、波特图和 FFT' },
  analysis: { title: '仿真与分析', short: '分析', sub: '仿真（瞬态）、AC 扫描、其他分析、分析视图' },
  modules: { title: '图纸、子电路与模块', short: '模块', sub: '创建模块、打开模块、引脚窗口、监视器' },
  digital: { title: '数字、控制与 MCU', short: '数字', sub: '逻辑门、逻辑分析仪、控制台、控制器' },
  export: { title: '报告、导出与导入', short: '导出', sub: '报告、图像、网表、KiCad 和 EasyEDA Pro' },
  help: { title: '示例、AI 代理与帮助', short: '帮助', sub: '示例、与 AI 代理协作、快捷键、帮助' },
};

/** 画布上的固定标注；这些短句不包含模型名或动态数据。 */
const CUE_TEXT_ZH: Readonly<Record<string, string>> = {
  'Click here': '点击这里',
  'Click this wire': '点击这条导线',
  'Start on this pin': '从这个引脚开始',
  'Drop on this pin': '释放到这个引脚',
  'Drag this part': '拖动此器件',
  'Select this part': '选择此器件',
};

/** 常见器件类型的中文名，仅用于翻译操作提示中的技术类型；未知类型保留英文标识。 */
const PART_TYPE_ZH: Readonly<Record<string, string>> = {
  res: '电阻', cap: '电容', ind: '电感', diode: '二极管', gate: '逻辑门',
  vdc: '直流电压源', vac: '交流电压源', gnd: '接地', probe: '探针',
};

/**
 * 按步骤 id 读取当前语言的文本。
 *
 * 背景/约束：读取 locale signal，因此 Preact 组件调用后会在切换语言时重绘。English
 * 或缺少中文映射时返回英文 fallback，保证新增步骤不会显示键名或空白。
 *
 * @param id 稳定的 Step.id，例如 q-place 或 m-copy。
 * @param field 要读取的字段，例如 title、body、wait、done、hint 或 next。
 * @param fallback 英文原文；通常直接传入 step[field] 或 tryIt[field]。
 * @returns 中文映射存在时返回译文，否则返回 fallback。
 * @example
 * localizedStepText('q-help', 'next', 'Finish'); // '完成'
 */
export function localizedStepText(id: string, field: StepTextField, fallback: string): string {
  if (locale.value !== 'zh') return fallback;
  return STEP_TEXT_ZH[id]?.[field] || fallback;
}

/**
 * 读取步骤的中文编号要点列表。
 *
 * 背景/约束：仅当该步骤确实声明了 points 且中文数组长度一致时使用译文，避免编号与原文
 * 错位；否则返回原英文数组。返回数组只读仅表示不应由本模块修改，渲染时仍可遍历。
 *
 * @param step 当前步骤对象，使用其 id 和英文 points。
 * @returns 中文要点数组；没有 points、缺译或语言为 English 时返回英文 points 或 undefined。
 * @example
 * localizedStepPoints(aKeysStep); // 五条中文分析说明
 */
export function localizedStepPoints(step: Step): readonly string[] | undefined {
  if (!step.points) return undefined;
  if (locale.value !== 'zh') return step.points;
  const translated = STEP_TEXT_ZH[step.id]?.points;
  return translated && translated.length === step.points.length ? translated : step.points;
}

/**
 * 翻译操作过程中产生的提示，包括包含器件类型的动态提示。
 *
 * 背景/约束：提示由步骤检查函数生成，可能随用户操作变化。q-place 的“放错器件”提示包含
 * 动态 x.type，因此用受限正则提取类型并替换；其余提示按步骤 id 读取固定映射。
 * 无法识别的动态提示原样返回，不猜测错误详情。
 *
 * @param id 当前步骤 id。
 * @param hint 检查函数生成的英文提示；null 表示没有额外提示。
 * @returns 中文提示、原提示或 null；输入 null 时返回 null。
 * @example
 * localizedStepHint('q-place', 'That is a cap, not a resistor. Press {key:edit.undo} ...');
 * // 返回包含“电容”的中文提示，快捷键占位符保持不变
 */
export function localizedStepHint(id: string, hint: string | null): string | null {
  if (hint === null || locale.value !== 'zh') return hint;
  const generalHints: Readonly<Record<string, string>> = {
    'The practice circuit was closed, so the tour opened it again.': 'tour.practiceClosed',
    'The tour works in the Practice circuit tab, so it brought you back to it.': 'tour.practiceReturned',
    'That window was closed to keep the tour on track.': 'tour.dialogClosed',
  };
  const generalKey = generalHints[hint];
  if (generalKey) return formatMessage('zh', generalKey);
  if (id === 'q-place') {
    const match = /^That is a ([\w.]+), not a resistor\. Press (\{key:edit\.undo\}) to take it back, then press (\{key:place\.res\})\.$/.exec(hint);
    if (match) {
      const type = match[1];
      const part = PART_TYPE_ZH[type] ?? type;
      return `那是${part}，不是电阻。按 ${match[2]} 撤销，然后按 ${match[3]}。`;
    }
  }
  return STEP_TEXT_ZH[id]?.hint || hint;
}

/**
 * 读取章节标题、短标题或简介的中文文案。
 *
 * 背景/约束：章节 id 与步骤 id 分开维护；只翻译显示字段，不改变章节顺序、练习电路
 * 准备逻辑、完成状态或分钟数。分钟数由通用词典单独格式化。
 *
 * @param chapter 完整向导章节对象。
 * @param field 需要的显示字段：title、short 或 sub。
 * @returns 中文值；English 或缺译时返回章节对象中的英文原值。
 * @example
 * localizedChapterText(chapter, 'title'); // '窗口'
 */
export function localizedChapterText(chapter: Chapter, field: 'title' | 'short' | 'sub'): string {
  if (locale.value !== 'zh') return chapter[field];
  return CHAPTER_TEXT_ZH[chapter.id]?.[field] || chapter[field];
}

/**
 * 翻译画布上的固定标注。
 *
 * 背景/约束：标注随步骤 cues 每帧绘制，因此只做精确短句匹配；路径两端的名称和器件 id
 * 不进入此函数。未知标注原样显示，避免误翻译动态网络名。
 *
 * @param label 英文画布标注，例如 'Click here'。
 * @returns 中文标注；未收录或 English 时返回 label。
 * @example
 * localizedCueText('Click this wire'); // '点击这条导线'
 */
export function localizedCueText(label: string): string {
  if (locale.value !== 'zh') return label;
  return CUE_TEXT_ZH[label] ?? label;
}
