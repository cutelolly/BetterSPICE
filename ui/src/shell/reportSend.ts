// Help > Report a problem > Send: the report the user sees in the dialog, as the JSON that goes to the report Worker
// (web/report/worker.js), and the one function that sends it. No imports from the app, so it can be tested alone.
// Nothing here runs unless the user presses Send; the preview text names every field and attachment of the body.
import { tr, trf } from '@/i18n/tr';

/** The report Worker (docs/REPORTS.md). */
export const REPORT_URL = 'https://report.bspicesim.com';
/** The Worker's limits (web/report/worker.js LIMITS): the dialog checks them first, so a refusal is rare. */
export const LIMITS = { description: 20000, contact: 200, circuit: 1000000, screenshot: 1400000, diagnostics: 200000,
  /** Pictures per suggestion and the base64 of one (the Worker's caps). */
  pictures: 3, picture: 1400000 };
/** The app's own limits for Help > Suggest a feature (the Worker has no counterpart): the one-line wish, a picture as chosen (2 MB),
 *  a picture once shrunk (under 1 MB), its longest side, and the whole body (MAX_REPORT_BYTES in web/report/wrangler.jsonc). */
export const SUGGEST_LIMITS = { wish: 200, pictureFile: 2 * 1024 * 1024, pictureShrunk: 1000000, pictureSide: 1920, body: 6000000 };

export interface Attachment { name: string; text: string }
export interface Picture { type: 'image/png' | 'image/jpeg'; data: string; width: number; height: number; name?: string }
export interface ReportInput {
  description: string; version: string; build: string; os: string; diagnostics: string;
  contact?: string | null; circuit?: Attachment | null; screenshot?: Picture | null;
  kind?: 'bug' | 'suggestion'; pictures?: Picture[];
}
export interface ReportBody {
  v: 1; description: string; version: string; build: string; os: string; diagnostics: string;
  contact?: string; circuit?: { name: string; text: string }; screenshot?: { type: string; data: string };
  kind?: 'bug' | 'suggestion'; pictures?: { type: string; data: string }[];
}

/** The JSON body: optional items only when they are given. */
export function reportBody(r: ReportInput): ReportBody {
  const b: ReportBody = { v: 1, description: r.description.trim(), version: r.version || 'unknown', build: r.build || 'unknown', os: r.os || 'unknown', diagnostics: r.diagnostics };
  const c = (r.contact ?? '').trim();
  if (c) b.contact = c;
  if (r.circuit) b.circuit = { name: r.circuit.name, text: r.circuit.text };
  if (r.screenshot) b.screenshot = { type: r.screenshot.type, data: r.screenshot.data };
  if (r.kind) b.kind = r.kind;
  if (r.pictures && r.pictures.length) b.pictures = r.pictures.map(p => ({ type: p.type, data: p.data }));
  return b;
}

/**
 * 将字节数格式化为当前语言下的预览大小。
 *
 * 背景：报告和功能建议共用同一预览格式；翻译只作用于单位模板，数值精度和换算阈值不变。
 *
 * @param n 字节数。
 * @returns 带字节、kB 或 MB 单位的大小文本；小于 1 kB 时显示整数。
 * @example
 * kb(1024); // 英文环境 '1.0 kB'，中文环境 '1.0 kB'
 */
const kb = (n: number) => (n < 1024 ? trf('{size} bytes', { size: n }) : n < 1048576 ? trf('{size} kB', { size: (n / 1024).toFixed(1) }) : trf('{size} MB', { size: (n / 1048576).toFixed(2) }));
/** Bytes of a base64 text once decoded. */
export const b64Bytes = (d: string) => Math.floor((d.length * 3) / 4) - (d.endsWith('==') ? 2 : d.endsWith('=') ? 1 : 0);

/** What the dialog shows under "This is what will be sent": every field of the body, in words. */
export function reportPreview(b: ReportBody, shot?: { width: number; height: number } | null): string {
  const L = [
    'What happened:',
    b.description || '(not written yet)',
    '',
    `Version: ${b.version}`,
    `Build: ${b.build}`,
    `System: ${b.os}`,
    `Contact address: ${b.contact ?? 'none'}`,
    `Circuit file: ${b.circuit ? `${b.circuit.name} (${kb(new TextEncoder().encode(b.circuit.text).length)})` : 'not attached'}`,
    `Screenshot: ${b.screenshot ? `${b.screenshot.type === 'image/png' ? 'PNG' : 'JPEG'}${shot ? ` ${shot.width} x ${shot.height} px` : ''}, ${kb(b64Bytes(b.screenshot.data))} (shown below)` : 'not attached'}`,
    '',
    'Diagnostics:',
    b.diagnostics,
  ];
  return L.join('\n');
}

/**
 * 检查普通问题报告是否满足发送条件，并返回当前语言的错误说明。
 *
 * 背景：长度限制与 Worker 接收上限保持一致；界面和发送前校验共用此函数，避免只依赖输入框限制。
 *
 * @param b 待发送的报告正文，包含描述、联系方式、电路、截图和诊断信息。
 * @returns 第一条阻止发送的原因；全部通过时返回 null。
 * @example
 * reportProblem({ ...validBody, description: '' }); // '请先写下发生的情况。'
 */
export function reportProblem(b: ReportBody): string | null {
  if (!b.description) return tr('Write what happened first.');
  if (b.description.length > LIMITS.description) return trf('The description is longer than {count} characters.', { count: LIMITS.description });
  if (b.contact && (b.contact.length > LIMITS.contact || /[\r\n]/.test(b.contact))) return trf('The contact address is longer than {count} characters.', { count: LIMITS.contact });
  if (b.circuit && b.circuit.text.length > LIMITS.circuit) return tr('The circuit is bigger than 1 MB. Leave it out, or attach it to a GitHub issue.');
  if (b.screenshot && b.screenshot.data.length > LIMITS.screenshot) return tr('The screenshot is too big to send. Leave it out.');
  if (b.diagnostics.length > LIMITS.diagnostics) return tr('The diagnostics are too long. Leave out the log.');
  return null;
}

// ---- Help > Suggest a feature: the same body and path as a report, with kind "suggestion" and up to 3 pictures ----

export interface SuggestInput {
  what: string; why: string; version: string; build: string; os: string;
  contact?: string | null; circuit?: Attachment | null; screenshot?: Picture | null; pictures?: Picture[];
}
/** The suggestion as a report body: the one line and the why become the description; no diagnostics are sent. */
export function suggestionBody(i: SuggestInput): ReportBody {
  const what = i.what.trim(), why = i.why.trim();
  return reportBody({ description: why ? `${what}\n\n${why}` : what, version: i.version, build: i.build, os: i.os, diagnostics: '',
    contact: i.contact, circuit: i.circuit, screenshot: i.screenshot, kind: 'suggestion', pictures: i.pictures });
}

/** The picture types the file picker takes (WebP is shrunk to JPEG before it is sent: the Worker takes PNG and JPEG). */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const EXT_TYPE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
/** The picture type of a chosen file (its type, else its extension), or null when it is not PNG, JPEG or WebP. */
export function pictureTypeOf(f: { name: string; type: string }): string | null {
  const t = (f.type || '').toLowerCase();
  if (PICTURE_TYPES.includes(t)) return t;
  if (t) return null;
  return EXT_TYPE[(f.name.split('.').pop() || '').toLowerCase()] ?? null;
}
/**
 * 判断图片能否加入功能建议，并返回当前语言的拒绝原因。
 *
 * 背景：文件选择器的 accept 不能阻止用户改选其他文件，因此必须再次检查类型、大小和数量。
 *
 * @param f 浏览器 File 或包含 name、type、size 的兼容对象；type 为空时按扩展名判断。
 * @param have 已经加入的图片数量，达到 LIMITS.pictures 后拒绝新图片。
 * @returns 第一条拒绝原因；类型、大小、非空和数量均合法时返回 null。
 * @example
 * checkPictureFile({ name: 'a.gif', type: 'image/gif', size: 100 }, 0);
 * // '只能添加 PNG、JPEG 和 WebP 图片。'
 */
export function checkPictureFile(f: { name: string; type: string; size: number }, have: number): string | null {
  if (have >= LIMITS.pictures) return trf('Up to {count} pictures can be added.', { count: LIMITS.pictures });
  if (!pictureTypeOf(f)) return tr('Only PNG, JPEG and WebP pictures can be added.');
  if (f.size > SUGGEST_LIMITS.pictureFile) return tr('Pictures can be at most 2 MB each.');
  if (f.size <= 0) return tr('The picture file is empty.');
  return null;
}
/** The size a picture is drawn at: the longest side at most `max`, the shape kept. */
export function fitSize(w: number, h: number, max: number = SUGGEST_LIMITS.pictureSide): { width: number; height: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}
/** The name of a picture after it was re-encoded as JPEG: the extension becomes .jpg. */
export function jpegName(name: string): string { return name.replace(/\.[A-Za-z0-9]+$/, '') + '.jpg'; }

/**
 * 生成功能建议对话框中“将要发送的内容”预览。
 *
 * 背景：预览逐字段展示实际上报内容，帮助用户在发送前确认隐私范围。固定标签、缺失值和
 * 图片数量使用当前语言；用户输入、文件名、版本、系统和图片尺寸保持原值。
 *
 * @param i 用户填写的一行愿望和用途说明，未填写时显示本地化占位文本。
 * @param b 已构造的报告正文，提供版本、构建、系统、联系方式、电路和截图信息。
 * @param shot 可选原理图截图的像素尺寸；没有尺寸时省略宽高，仅显示类型和大小。
 * @param pictures 附加图片列表；每张图片显示序号、名称、类型、像素和大小。
 * @returns 多行纯文本预览，不执行发送，也不修改 i、b 或 pictures。
 * @example
 * suggestionPreview({ what: 'A Smith chart', why: 'Tune matching networks' }, body);
 * // 中文界面返回带“你希望增加的功能：”等标签的多行文本。
 */
export function suggestionPreview(i: { what: string; why: string }, b: ReportBody, shot?: { width: number; height: number } | null, pictures: Picture[] = []): string {
  const kind = (t: string) => (t === 'image/png' ? 'PNG' : 'JPEG');
  const L = [
    tr('What would you like:'),
    i.what.trim() || tr('(not written yet)'),
    '',
    tr('What it would help you do:'),
    i.why.trim() || tr('(not written yet)'),
    '',
    trf('Version: {version}', { version: b.version }),
    trf('Build: {build}', { build: b.build }),
    trf('System: {os}', { os: b.os }),
    trf('Contact address: {contact}', { contact: b.contact ?? tr('none') }),
    b.circuit
      ? trf('Circuit file: {name} ({size})', { name: b.circuit.name, size: kb(new TextEncoder().encode(b.circuit.text).length) })
      : tr('Circuit file: not attached'),
    b.screenshot
      ? shot
        ? trf('Screenshot: {type} {width} x {height} px, {size} (shown below)', { type: kind(b.screenshot.type), width: shot.width, height: shot.height, size: kb(b64Bytes(b.screenshot.data)) })
        : trf('Screenshot: {type}, {size} (shown below)', { type: kind(b.screenshot.type), size: kb(b64Bytes(b.screenshot.data)) })
      : tr('Screenshot: not attached'),
    pictures.length
      ? trf('Pictures: {count} (shown below)', { count: pictures.length })
      : tr('Pictures: none added'),
    ...pictures.map((p, n) => trf('  {number}. {name}: {type} {width} x {height} px, {size}', {
      number: n + 1, name: p.name ?? tr('picture'), type: kind(p.type), width: p.width, height: p.height, size: kb(b64Bytes(p.data)),
    })),
    '',
    tr('No diagnostics or log are sent with a suggestion.'),
  ];
  return L.join('\n');
}

/**
 * 检查功能建议是否满足发送条件，并返回当前语言的第一条错误。
 *
 * 背景：除普通报告的长度和附件限制外，愿望标题必须是单行，并限制图片数量、单图和整个请求体大小。
 *
 * @param i 至少包含 what 的用户输入；what 为一行功能建议。
 * @param b 已构造的建议正文，包含图片、电路、联系方式和描述长度信息。
 * @returns 阻止发送的本地化原因；所有限制均通过时返回 null。
 * @example
 * suggestionProblem({ what: '   ' }, body); // '请先写下你希望增加的功能。'
 */
export function suggestionProblem(i: { what: string }, b: ReportBody): string | null {
  if (!i.what.trim()) return tr('Write what you would like first.');
  if (i.what.trim().length > SUGGEST_LIMITS.wish || /[\r\n]/.test(i.what.trim())) return trf('The first line is longer than {count} characters.', { count: SUGGEST_LIMITS.wish });
  if (b.pictures && b.pictures.length > LIMITS.pictures) return trf('Up to {count} pictures can be sent.', { count: LIMITS.pictures });
  if (b.pictures && b.pictures.some(p => p.data.length > LIMITS.picture)) return tr('A picture is too big to send. Remove it and add a smaller one.');
  const r = reportProblem(b);
  if (r) return r;
  if (JSON.stringify(b).length > SUGGEST_LIMITS.body) return tr('Everything together is too big to send. Remove a picture or the circuit file.');
  return null;
}

export type SendResult = { ok: true; id: string } | { ok: false; message: string };

/** The Worker's answer (HTTP status and text) as a result the dialog shows. */
export function readAnswer(status: number, text: string): SendResult {
  let j: { id?: unknown; error?: { message?: unknown } } | null = null;
  try { j = JSON.parse(text); } catch { j = null; }
  if (status === 201 && j && typeof j.id === 'string') return { ok: true, id: j.id };
  const msg = j && j.error && typeof j.error.message === 'string' ? j.error.message : `The report service answered ${status}.`;
  return { ok: false, message: msg };
}

/** The address reports go to: REPORT_URL, or a loopback test Worker named in localStorage bs.reportUrl (tests only). */
export function reportUrl(stored: string | null): string {
  if (stored && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(stored)) return stored.replace(/\/$/, '');
  return REPORT_URL;
}

/** Send with the page's fetch (the web app, and the desktop app opened in a browser tab). */
export async function sendWithFetch(base: string, body: ReportBody, f: typeof fetch = fetch): Promise<SendResult> {
  try {
    const r = await f(`${base}/api/report`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bspice': '1' }, body: JSON.stringify(body), credentials: 'omit', referrerPolicy: 'no-referrer' });
    return readAnswer(r.status, await r.text());
  } catch {
    return { ok: false, message: 'No answer from the report service. Check the internet connection.' };
  }
}
