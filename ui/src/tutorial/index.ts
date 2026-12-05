// Guided tours: Help > Quick intro, Help > Full tour, first-open language/welcome cards and the automated proof hook.
import { register } from '@/shell/commands';
import { openMenu } from '@/state/ui';
import { languageChoicePending } from '@/i18n';
import { mountTutorial } from './Tutorial';
import { maybeWelcome, startQuick, startFull, openChapters, openLanguageChooser, pos, chooser, saved, exit, resetSaved, curStep, tryState, askLeave, goto } from './store';
import { practiceTab } from './practice';

/** the tours are on screen (a step, the welcome or the chapter list) */
export const tourActive = () => !!pos.peek() || !!chooser.peek();

/**
 * 注册帮助菜单中的两个教程入口和视图菜单中的语言选择卡入口。
 *
 * 背景/约束：重复注册同一 id 只替换命令，不产生重复项；不绑定全局快捷键、不访问网络。
 * 打开教程前会退出当前步骤或选择卡，避免两个练习流程叠加。语言入口只打开选择卡，
 * 不自动开始教程。
 *
 * @returns 无返回值；命令注册表新增或更新 help.tour.quick、help.tour.full、view.language.choose。
 * @example
 * registerTutorialCommands(); // Help 与 View > Language 中出现相应入口
 */
export function registerTutorialCommands() {
  // group -1: the two tours come first in Help, before the manual and the shortcuts
  register('help.tour.quick', 'Quick intro tour (2 minutes)', undefined, () => { if (pos.peek() || chooser.peek()) exit(); void startQuick(); }, 'Help/Quick intro', { group: -1 });
  register('help.tour.full', 'Full tour', undefined, () => { if (pos.peek() || chooser.peek()) exit(); openChapters(); }, 'Help/Full tour', { group: -1, after: 'help.tour.quick' });
  register('view.language.choose', 'Choose language…', undefined, () => { openMenu.value = null; openLanguageChooser(); }, 'View/Language', { group: 7 });
}

/**
 * 安装教程根节点、自动化状态钩子，并安排首次语言选择或欢迎页。
 *
 * 背景/约束：由 main.tsx 在应用首次渲染后调用一次。普通 WebDriver/?e2e 运行不自动弹卡；
 * ?tour=first 保留给既有欢迎页验收，追加 lang=first 时可验收首次语言流程。
 * 未确认语言时下一帧显示语言卡；否则欢迎页延迟 900 ms，等待器件库和画布稳定。
 * 本函数不直接修改电路，练习电路只在用户开始教程后创建。
 *
 * @returns 无返回值；挂载 #tut-host、注册 window.__bsTour 并安排一次性的启动检查。
 * @example
 * installTutorial(); // 应用入口调用一次
 */
export function installTutorial() {
  registerTutorialCommands();
  mountTutorial();
  const q = new URLSearchParams(location.search);
  const automated = navigator.webdriver || q.has('e2e');
  if (q.get('tour') === 'first' && q.get('lang') === 'first') {
    languageChoicePending.value = true;
  }
  (window as unknown as { __bsTour: unknown }).__bsTour = {
    state: () => ({ pos: pos.peek(), chooser: chooser.peek(), saved: saved.peek(), practice: practiceTab(), step: curStep()?.id ?? null, tryState: tryState.peek(), asking: askLeave.peek() }),
    quick: () => startQuick(), at: async (kind: 'quick' | 'full', ch: number, i: number) => { if (kind === 'quick') { await startQuick(); if (i) await goto({ kind: 'quick', ch: 0, i }); } else await startFull(ch, i); }, chapters: () => openChapters(), exit: () => exit(), reset: () => resetSaved(), welcome: () => maybeWelcome(),
  };
  if (automated && q.get('tour') !== 'first') return;
  if (languageChoicePending.value) {
    // 语言页只依赖已挂载的应用外壳，下一帧即可显示，无需等待器件库和画布完全初始化。
    requestAnimationFrame(() => { maybeWelcome(); });
    return;
  }
  // 欢迎页仍等窗口稳定（器件库、画布）后显示，避免首次启动时布局跳动。
  setTimeout(() => { maybeWelcome(); }, 900);
}
