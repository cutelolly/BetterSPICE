// Library symbol drawings, 46x32 viewBox.
const P = (d: string) => `<path d="${d}"/>`;
const T = (x: number, y: number, s: string, size = 8) =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-family="Barlow" font-weight="700" font-size="${size}" fill="currentColor" stroke="none">${s}</text>`;

const mos = (dep: boolean, pch: boolean, diode: boolean, four: boolean) =>
  P('M3 16 L13 16 M13 8 L13 24') +
  (dep ? P('M17 6 L17 26') : P('M17 6 L17 11 M17 13.5 L17 18.5 M17 21 L17 26')) +
  P('M17 8.5 L29 8.5 L29 2 M17 23.5 L29 23.5 L29 30 M17 16 L' + (four ? '42 16' : '29 16 L29 23.5')) +
  (pch ? P('M20 13 L25 16 L20 19 Z') : P('M24 13 L19 16 L24 19 Z')) +
  (diode ? P('M38 8.5 L29 8.5 M38 23.5 L29 23.5 M38 8.5 L38 23.5 M34.5 ' + (pch ? '12 L41.5 12 L38 18 Z M34.5 19 L41.5 19' : '19 L41.5 19 L38 13 Z M34.5 12.5 L41.5 12.5')) : '');
const blk = (t: string) => P('M9 5 L37 5 L37 25 L9 25 Z M2 12 L9 12 M37 12 L44 12 M23 25 L23 31') + T(23, 19, t, t.length > 4 ? 6.5 : 8);
/** the isolated DC/DC: IN, GND1 on the left, OUT, GND2 on the right (pins.ts reg kind iso) */
const blkIso = P('M9 5 L37 5 L37 27 L9 27 Z M2 10 L9 10 M2 22 L9 22 M37 10 L44 10 M37 22 L44 22') + T(23, 19, 'ISO', 8);
const tri = 'M9 3 L37 16 L9 29 Z M2 10 L9 10 M2 22 L9 22 M37 16 L44 16 M12 10 L16 10 M12 22 L16 22 M14 20 L14 24';
const sup = ' M23 9.5 L23 1 M23 22.5 L23 31';
const diodeBase = 'M2 16 L15 16 M15 9 L29 16 L15 23 Z M29 16 L44 16';
const bjt = (pnp: boolean) => P('M3 16 L16 16 M16 8 L16 24 M16 12 L30 4 L30 1 M16 20 L30 28 L30 31') +
  (pnp ? P('M19 16.5 L16 20 L20.5 21') : P('M26 27.5 L30 28 L28.5 24.2'));
const gate = (body: string, bubble: boolean, label = '') =>
  P(body + ' M2 11 L12 11 M2 21 L12 21 M' + (bubble ? '36' : '33') + ' 16 L44 16') + (bubble ? '<circle cx="33.5" cy="16" r="2.4"/>' : '') + (label ? T(21, 19, label, 7) : '');
const andBody = 'M12 6 L22 6 A10 10 0 0 1 22 26 L12 26 Z';
const orBody = 'M11 6 Q17 16 11 26 Q26 26 32 16 Q26 6 11 6 Z';

export const SYM: Record<string, string> = {
  // passives
  res: P('M2 16 L10 16 L12 11 L16 21 L20 11 L24 21 L28 11 L32 21 L34 16 L44 16'),
  cap: P('M2 16 L20 16 M20 8 L20 24 M26 8 L26 24 M26 16 L44 16'),
  capPol: P('M2 16 L20 16 M20 8 L20 24 M26 16 L44 16 M29 8 Q24 16 29 24 M14 9 L18 9 M16 7 L16 11'),
  ind: P('M2 16 L9 16 Q12.5 8 16 16 Q19.5 8 23 16 Q26.5 8 30 16 Q33.5 8 37 16 L44 16'),
  pot: P('M2 20 L10 20 L12 15 L16 25 L20 15 L24 25 L28 15 L32 25 L34 20 L44 20 M23 3 L23 13 M20 10 L23 14 L26 10'),
  xfmr: P('M2 5 L12 5 L12 8 Q17 10 12 12 Q17 14 12 16 Q17 18 12 20 Q17 22 12 24 L12 27 L2 27 M44 5 L34 5 L34 8 Q29 10 34 12 Q29 14 34 16 Q29 18 34 20 Q29 22 34 24 L34 27 L44 27 M21 5 L21 27 M25 5 L25 27'),
  xfmrCt: P('M2 5 L12 5 L12 8 Q17 10 12 12 Q17 14 12 16 Q17 18 12 20 Q17 22 12 24 L12 27 L2 27 M44 5 L34 5 L34 8 Q29 10 34 12 Q29 14 34 16 Q29 18 34 20 Q29 22 34 24 L34 27 L44 27 M21 5 L21 27 M25 5 L25 27 M34 16 L44 16'),
  fuse: P('M2 16 L12 16 M34 16 L44 16 M12 11 L34 11 L34 21 L12 21 Z M12 16 L34 16'),
  // sources
  vdc: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 16 L20 16 M18 14 L18 18 M26 16 L30 16'),
  vac: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M17 16 Q20 10 23 16 Q26 22 29 16'),
  vpulse: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 20 L19 20 L19 12 L24 12 L24 20 L27 20 L27 12 L30 12'),
  vpwl: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 20 L20 13 L24 17 L30 11'),
  vsq: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 20 L16 12 L23 12 L23 20 L30 20 L30 12'),
  vtri: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 20 L20 12 L24 20 L28 12 L30 16'),
  vsaw: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 20 L22 12 L22 20 L28 12 L28 20'),
  ifn: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M17 12 L29 12 M20 9 L17 12 L20 15 M17 21 L17 18 L21 18 L21 21 L25 21 L25 18 L29 18'),
  idc: P('M2 16 L12 16 M34 16 L44 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M16 16 L30 16 M26 12 L30 16 L26 20'),
  battery: P('M2 16 L16 16 M16 6 L16 26 M21 11 L21 21 M26 6 L26 26 M31 11 L31 21 M31 16 L44 16'),
  vcvs: P('M2 16 L12 16 M34 16 L44 16 M23 5 L34 16 L23 27 L12 16 Z M18 16 L22 16 M20 14 L20 18 M25 16 L29 16'),
  vccs: P('M2 16 L12 16 M34 16 L44 16 M23 5 L34 16 L23 27 L12 16 Z M17 16 L29 16 M25 12.5 L29 16 L25 19.5'),
  ccvs: P('M2 16 L12 16 M34 16 L44 16 M23 5 L34 16 L23 27 L12 16 Z M18 16 L22 16 M20 14 L20 18 M25 16 L29 16 M5 4 L5 28 M3 21 L5 25 L7 21'),
  cccs: P('M2 16 L12 16 M34 16 L44 16 M23 5 L34 16 L23 27 L12 16 Z M17 16 L29 16 M25 12.5 L29 16 L25 19.5 M5 4 L5 28 M3 21 L5 25 L7 21'),
  gnd: P('M23 3 L23 15 M11 15 L35 15 M15 20 L31 20 M19 25 L27 25'),
  pwrflag: P('M23 28 L23 16 M13 16 L33 16') + T(23, 8, 'VCC', 8),
  pwr5: P('M23 28 L23 18 M13 18 L33 18') + T(23, 10, '+5V', 9),
  pwr3v3: P('M23 28 L23 18 M13 18 L33 18') + T(23, 10, '+3.3V', 8),
  pwr12: P('M23 28 L23 18 M13 18 L33 18') + T(23, 10, '+12V', 8),
  pwrm12: P('M23 28 L23 18 M13 18 L33 18') + T(23, 10, '-12V', 8),
  pwrm5: P('M23 28 L23 18 M13 18 L33 18') + T(23, 10, '-5V', 9),
  gndIso: P('M23 3 L23 12 M12 12 L34 12 L23 24 Z') + T(23, 31, 'ISO', 7),
  // diodes
  diode: P(diodeBase + ' M29 9 L29 23'),
  zener: P(diodeBase + ' M29 9 L29 23 M29 9 L32 6 M29 23 L26 26'),
  schottky: P(diodeBase + ' M29 9 L29 23 M29 9 L32 9 L32 12 M29 23 L26 23 L26 20'),
  tvs: P('M2 16 L9 16 M9 9 L21 16 L9 23 Z M21 9 L21 23 M33 9 L21 16 L33 23 Z M33 9 L33 23 M33 16 L44 16'),
  varactor: P('M2 16 L15 16 M15 9 L29 16 L15 23 Z M29 9 L29 23 M32 9 L32 23 M32 16 L44 16'),
  led: P(diodeBase + ' M29 9 L29 23 M27 6 L33 1 M31 1 L33 1 L33 3 M32 9 L38 4 M36 4 L38 4 L38 6'),
  // transistors
  npn: bjt(false), pnp: bjt(true),
  darl: P('M3 20 L10 20 M10 14 L10 26 M10 17 L18 12 M10 23 L18 27 M18 12 L18 18 M18 18 L22 18 M22 13 L22 23 M22 16 L32 10 L32 2 M22 20 L32 26 L32 31 M18 12 L32 12 M29 25.5 L32 26 L31 23'),
  nmos: mos(false, false, false, false), pmos: mos(false, true, false, false), ndep: mos(true, false, false, false),
  pdep: mos(true, true, false, false), nmos4: mos(false, false, false, true), npwr: mos(false, false, true, false), ppwr: mos(false, true, true, false),
  njf: P('M3 20 L17 20 M17 6 L17 26 M17 9 L29 9 L29 2 M17 23 L29 23 L29 30 M12 17 L17 20 L12 23'),
  pjf: P('M3 20 L17 20 M17 6 L17 26 M17 9 L29 9 L29 2 M17 23 L29 23 L29 30 M13 17 L8 20 L13 23'),
  igbt: P('M3 16 L13 16 M13 8 L13 24 M17 6 L17 26 M17 10 L29 4 L29 1 M17 22 L29 28 L29 31 M25 27.5 L29 28 L27.5 24.2'),
  // op-amps
  op3: P(tri), op5: P(tri + sup), op8: P(tri + sup + ' M17 25.3 L17 31 M29 19.6 L29 31'),
  opsd: P(tri + sup + ' M30 19 L30 24') + '<circle cx="30" cy="27" r="2.6"/>',
  comp: P(tri + sup + ' M20 19 L23 19 L23 13 L27 13'),
  opfd: P('M9 3 L37 16 L9 29 Z M2 10 L9 10 M2 22 L9 22 M33 14 L44 10 M33 18 L44 22 M12 10 L16 10 M12 22 L16 22 M14 20 L14 24'),
  // regulators and blocks
  reg: P('M12 6 L34 6 L34 26 L12 26 Z M2 12 L12 12 M34 12 L44 12 M23 26 L23 31'),
  blk_ldo: blk('LDO'), blk_buck: blk('BUCK'), blk_boost: blk('BOOST'), blk_bb: blk('BU-BO'), blk_qp: blk('Q-PUMP'), blk_iso: blkIso, blk_ref: blk('REF'),
  vref: P('M2 16 L12 16 M12 16 A11 11 0 1 0 34 16 A11 11 0 1 0 12 16 M34 16 L44 16') + T(23, 19, 'REF', 7),
  shunt: P('M23 2 L23 9 M16 9 L30 9 L23 21 Z M16 21 L30 21 M16 21 L14 19 M23 21 L23 30 M30 15 L42 15'),
  // timers and logic
  timer: P('M12 4 L34 4 L34 28 L12 28 Z M6 10 L12 10 M6 16 L12 16 M6 22 L12 22 M34 10 L40 10 M34 22 L40 22') + T(23, 19, '555', 7),
  not: P('M10 5 L30 16 L10 27 Z M2 16 L10 16 M35 16 L44 16') + '<circle cx="32.5" cy="16" r="2.4"/>',
  and: gate(andBody, false), nand: gate(andBody, true), or: gate(orBody, false), nor: gate(orBody, true),
  xor: gate(orBody, false) + P('M7 6 Q13 16 7 26'),
  dff: P('M12 3 L34 3 L34 29 L12 29 Z M4 9 L12 9 M4 23 L12 23 M34 9 L42 9 M34 23 L42 23 M12 20 L16 23 L12 26') + T(19, 12, 'D', 7),
  jkff: P('M12 3 L34 3 L34 29 L12 29 Z M4 8 L12 8 M4 16 L12 16 M4 24 L12 24 M34 9 L42 9 M34 23 L42 23 M12 13 L16 16 L12 19') + T(19, 11, 'J', 6) + T(19, 27, 'K', 6),
  tff: P('M12 3 L34 3 L34 29 L12 29 Z M4 9 L12 9 M4 23 L12 23 M34 9 L42 9 M34 23 L42 23 M12 20 L16 23 L12 26') + T(19, 12, 'T', 7),
  dlatch: P('M12 3 L34 3 L34 29 L12 29 Z M4 9 L12 9 M4 23 L12 23 M34 9 L42 9 M34 23 L42 23') + T(18, 12, 'D', 7) + T(19, 26, 'EN', 5.5),
  srlatch: P('M12 3 L34 3 L34 29 L12 29 Z M4 9 L12 9 M4 23 L12 23 M34 9 L42 9 M34 23 L42 23') + T(17, 12, 'S', 7) + T(17, 26, 'R', 7),
  counter: P('M12 3 L34 3 L34 29 L12 29 Z M4 16 L12 16 M34 7 L42 7 M34 13 L42 13 M34 19 L42 19 M34 25 L42 25 M12 13 L16 16 L12 19') + T(25, 19, 'CTR', 6),
  // switches
  sw: P('M2 18 L14 18 M14 18 L30 9 M32 18 L44 18'),
  vsw: P('M2 22 L14 22 M14 22 L30 13 M32 22 L44 22 M21 3 L21 15 M17 3 L25 3'),
  pushbtn: P('M2 22 L14 22 M32 22 L44 22 M12 16 L34 16 M23 16 L23 6 M19 6 L27 6'),
  relay: P('M8 6 A3.33 3.33 0 0 1 8 12.67 A3.33 3.33 0 0 1 8 19.33 A3.33 3.33 0 0 1 8 26 M13 10 L19 10 L19 22 L13 22 M19 10 L13 22 M28 22 L28 26 M28 22 L40 13 M42 22 L42 26 M22 16 L33 16'),
  // digital control
  ctrl: P('M10 3 L36 3 L36 29 L10 29 Z M3 9 L10 9 M3 16 L10 16 M36 9 L43 9 M36 16 L43 16 M23 29 L23 31') + T(23, 24, 'CTRL', 6.5),
  pwmgen: P('M10 5 L36 5 L36 27 L10 27 Z M3 16 L10 16 M36 16 L43 16 M23 27 L23 31 M14 21 L17 21 L17 11 L21 11 L21 21 L25 21 L25 11 L32 11'),
  // probes
  probeV: P('M4 28 L14 18 M12 12 L20 20 M17 6 L26 15 L20 20 L12 12 Z') + T(36, 14, 'V', 9),
  probeI: P('M2 16 L44 16 M23 8 A8 8 0 1 0 23.01 8') + T(23, 30, 'I', 7),
  probeVd: P('M4 28 L14 18 M12 12 L20 20 M17 6 L26 15 L20 20 L12 12 Z') + T(36, 14, 'ΔV', 8),
  label: P('M4 10 L28 10 L36 16 L28 22 L4 22 Z') + T(18, 19, 'NET', 7),
};

export function Sym({ name, w = 46, h = 32 }: { name: string; w?: number; h?: number }) {
  return (
    <svg width={w} height={h} viewBox="0 0 46 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter"
      aria-hidden="true" dangerouslySetInnerHTML={{ __html: SYM[name] ?? SYM.reg }} />
  );
}

import { CATALOG, symbolSvg } from '@/editor';
const symCache = new Map<string, string | null>();
function editorSvg(type: string, variant?: string): string | null {
  const k = type + '|' + (variant ?? '');
  if (symCache.has(k)) return symCache.get(k)!;
  let out: string | null = null;
  try {
    // 不再限制为内置 CATALOG：opto、photodiode、gate 等扩展绘制也由 symbolSvg 支持。
    // 无法生成时保留 null，由 PartSym 使用简化 SYM 兜底，避免影响未知或规划中的条目。
    out = symbolSvg(type, variant).replace(/<svg /, '<svg width="100%" height="100%" preserveAspectRatio="xMidYMid meet" ');
  } catch { out = null; }
  symCache.set(k, out);
  return out;
}

/**
 * 绘制器件库条目中的符号缩略图。
 *
 * 背景：简化 SYM 图标与画布符号是两套坐标。XOR 等器件的输入线会穿过附加背弧，
 * 其他类型也存在引脚和文字布局不一致。只要目录提供画布符号，就必须优先复用
 * symbolSvg()，确保缩略图与原理图完全同源；未知扩展或绘图失败时才使用 SYM 兜底。
 *
 * @param type 器件类型，例如 res、xor、photodiode。
 * @param variant 可选器件变体，例如 schottky、transistor。
 * @param fallback SYM 中的简化图标名；仅在没有可用画布符号时使用。
 * @param w 缩略图宽度（px），默认 46。
 * @param h 缩略图高度（px），默认 32。
 * @returns 包含同源 SVG 的 span，或兜底 Sym 组件；不修改器件数据。
 * @throws 本函数不主动抛出异常；symbolSvg 的异常由 editorSvg 捕获并转为 null。
 * @example
 * <PartSym type="xor" fallback="xor" />; // 使用画布 XOR，而非旧的简化图标
 */
export function PartSym({ type, variant, fallback, w = 46, h = 32 }: { type: string; variant?: string; fallback: string; w?: number; h?: number }) {
  const svg = editorSvg(type, variant);
  // 未知/规划条目或符号生成失败时，仍使用该条目原有的 SYM 简化图。
  if (!svg) return <Sym name={fallback} w={w} h={h} />;
  return <span class="psym" style={{ width: `${w}px`, height: `${h}px` }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}
