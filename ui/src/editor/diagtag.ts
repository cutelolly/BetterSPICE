// Canvas tags of diagnostics (QL-09): a short phrase instead of the raw code ("ISO2 tied to GND", not "W_ISO_TIED").
// The hover card and the Diagnostics panel keep the code.
import type { Diag } from '../engine/types';

const TITLE: Record<string, string> = {
  E_NO_GROUND: 'No ground', E_FLOATING_NET: 'Floating net', E_UNCONNECTED_PIN: 'Unconnected pin', E_VSRC_LOOP: 'Source loop',
  E_VSRC_SHORT: 'Shorted source', E_ISRC_OPEN: 'Current source open', E_PARAM: 'Bad value', E_SINGULAR: 'No solution',
  E_NEWTON: 'Did not converge', E_TIMESTEP: 'Step too small', E_MODEL: 'Model problem', E_SCRIPT: 'Script error',
  E_PARSE: 'Unreadable', E_NUMERIC: 'Numeric error',
  W_MODEL_RETIRED: 'Retired model', W_WEB_MODEL: 'Vendor model not in web app', W_WEB_ENCRYPTED: 'Encrypted: desktop only', W_WEB_USERSUB: 'Subcircuit: not run in web app', W_LIVE_GENERIC: 'Approximated in live view', W_LIVE_FAST: 'Averaged in live view', W_LIVE_SETUP: 'Setup only in Simulate',
  W_OVER_POWER: 'Over power rating', W_OVER_VOLTAGE: 'Over voltage rating', W_OVER_CURRENT: 'Over current rating', W_DIODE_ACROSS_SOURCE: 'Diode across source',
  W_CONVERT: 'Model converted for ngspice', W_TRAP_RINGING: 'Solver ringing, not the circuit', W_TRAP_GEAR: 'Solver ringing damped', W_CONVERGENCE_AIDS: 'Rerun with convergence aids',
  W_SAVE_PROBES: 'Only probed signals kept',
};

/** 画布诊断标签的中文标题：与 TITLE 一一对应，供中文界面直接显示。 */
const TITLE_ZH: Record<string, string> = {
  E_NO_GROUND: '无地', E_FLOATING_NET: '悬空网络', E_UNCONNECTED_PIN: '引脚未连接', E_VSRC_LOOP: '电压源回路',
  E_VSRC_SHORT: '电压源短路', E_ISRC_OPEN: '电流源开路', E_PARAM: '参数错误', E_SINGULAR: '无解',
  E_NEWTON: '未收敛', E_TIMESTEP: '步长过小', E_MODEL: '模型问题', E_SCRIPT: '脚本错误',
  E_PARSE: '无法解析', E_NUMERIC: '数值错误',
  W_MODEL_RETIRED: '模型已停用', W_WEB_MODEL: '网页版无厂商模型', W_WEB_ENCRYPTED: '加密模型仅桌面版', W_WEB_USERSUB: '网页版不运行子电路', W_LIVE_GENERIC: '实时视图近似', W_LIVE_FAST: '实时视图取平均', W_LIVE_SETUP: '仅完整仿真有该设置',
  W_OVER_POWER: '超过功率额定值', W_OVER_VOLTAGE: '超过电压额定值', W_OVER_CURRENT: '超过电流额定值', W_DIODE_ACROSS_SOURCE: '二极管跨接电源',
  W_CONVERT: '模型已为 ngspice 转换', W_TRAP_RINGING: '求解器振荡，非电路问题', W_TRAP_GEAR: '求解器振荡已抑制', W_CONVERGENCE_AIDS: '使用收敛辅助重跑',
  W_SAVE_PROBES: '仅保留探测信号',
};

/** 读取已持久化的界面语言；不导入 i18n 模块，保持本文件可被 Node 测试直接加载。 */
function isZhUi(): boolean {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem('bs.prefs');
    return !!raw && JSON.parse(raw).language === 'zh';
  } catch {
    return false;
  }
}

/** Diagnostics that say how a part or run was handled, not that something is wrong: the canvas shows them as a small
 *  muted tag instead of a warning box (the Diagnostics panel still lists them). */
const NOTES = new Set(['W_CONVERT', 'W_LIVE_GENERIC', 'W_LIVE_SETUP', 'W_TRAP_RINGING', 'W_TRAP_GEAR', 'W_CONVERGENCE_AIDS', 'W_SAVE_PROBES']);
export function isNoteCode(code: string): boolean { return NOTES.has(code); }

/** WCAG contrast ratio of white text on a background given as `#rgb`, `#rrggbb` or `rgb(r, g, b)`; null for anything else. */
export function whiteContrast(css: string): number | null {
  const c = rgbOf(css);
  if (!c) return null;
  const lin = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 1.05 / (0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]) + 0.05);
}
function rgbOf(css: string): [number, number, number] | null {
  const t = css.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(t);
  if (m) return [...m[1]].map(h => parseInt(h + h, 16)) as [number, number, number];
  m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as [number, number, number];
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(t);
  return m ? [+m[1], +m[2], +m[3]] : null;
}

/** The fill of a note tag, which carries white 9 px text: the muted colour, darkened until the text reads at 4.5:1 (the
 *  dark theme's #888 gave 3.5:1). A colour that is not hex / rgb, or already dark enough, is returned as it is. */
export function noteTagFill(muted: string): string {
  const c = rgbOf(muted);
  if (!c || (whiteContrast(muted) ?? 21) >= 4.5) return muted;
  let k = 1;
  const at = (f: number) => `#${c.map(v => Math.round(v * f).toString(16).padStart(2, '0')).join('')}`;
  while (k > 0.3 && (whiteContrast(at(k)) ?? 21) < 4.5) k -= 0.02;
  return at(k);
}

export function diagTag(d: Pick<Diag, 'code' | 'message'>): string {
  if (isZhUi()) {
    if (d.code === 'W_ISO_TIED') return '隔离地已连接';
    if (d.code === 'W_TRAP_RINGING' && /ran it again with Gear/.test(d.message)) return '求解器振荡，已改用 Gear 重跑';
    if (d.code === 'W_CONVERGENCE_AIDS' && /stopped again/.test(d.message)) return '启用辅助设置后仍未收敛';
    return TITLE_ZH[d.code] ?? d.code;
  }
  if (d.code === 'W_ISO_TIED') {
    // "Isolated ground ISO2 is joined to the main ground" / "Isolated grounds ISO1 and ISO2 are joined into one net"
    const m = /^Isolated grounds? (.+?) (?:is|are) joined (to the main ground|into one net)/.exec(d.message);
    if (m) return m[2].startsWith('to') ? `${m[1]} tied to GND` : `${m[1].replace(/ and /g, ' + ')} tied`;
    return 'Isolated ground tied';
  }
  // W_TRAP_RINGING: Simulate ran the circuit again with Gear (the result shown is from that run), or could not
  if (d.code === 'W_TRAP_RINGING' && /ran it again with Gear/.test(d.message)) return 'Solver ringing, rerun with Gear';
  // W_CONVERGENCE_AIDS: the second text says ngspice stopped again with the aids
  if (d.code === 'W_CONVERGENCE_AIDS' && /stopped again/.test(d.message)) return 'Failed with convergence aids';
  return TITLE[d.code] ?? d.code;
}
