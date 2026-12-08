// The guide's text: public/guide/guide.json and its Chinese sidecar guide-zh.json. The English file is written
// from the manual sources by tools/manual/guide.mjs; the Chinese file keeps its HTML ids, links and code intact.
// Fetched the first time the guide opens in each language; parsing and the search index are built on demand.
import { locale, type Language } from '@/i18n/core';
export interface GuideSub { id: string; n: string; title: string }
export interface GuideUnit {
  key: string; title: string; html: string; subs: GuideSub[];
  num?: string; short?: string; part?: string; kind?: string; front?: boolean; partPage?: boolean; roman?: string;
}
export interface GuidePart { id: string; roman: string; title: string; blurb: string; reference: boolean; chapters: string[] }
interface Raw { version: string; date: string; parts: GuidePart[]; units: GuideUnit[]; anchors: Record<string, string> }

export interface GuideLib {
  /** 该指南正文的语言；用于选择对应标题提取规则，与当前界面 locale 解耦。 */
  language: Language;
  version: string; date: string;
  parts: GuidePart[];
  units: GuideUnit[];
  byKey: Map<string, GuideUnit>;
  /** "chapter-key#section title" (lower case) -> the section's id: what the F1 map names (the manual's numbers move) */
  anchors: Record<string, string>;
  /** every id in the text (sections, codes, terms) -> the unit that holds it */
  unitOfId: Map<string, GuideUnit>;
}

/** 每种语言独立缓存指南 Promise，避免切换语言后继续显示旧语言正文。 */
let lib: Partial<Record<Language, Promise<GuideLib>>> = {};
export const guideBase = () => new URL(((import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')) + 'guide/', document.baseURI).href;

/**
 * 将指南封面的英文日期转换为中文日期。
 *
 * 用途：仅在中文界面把构建数据中的“6 December 2026”显示为“2026 年 12 月 6 日”。
 * 背景：guide.json/guide-zh.json 的 date 必须保持一致，结构测试也不允许为展示而改写元数据；
 * 因此在视图层格式化，无法识别的日期原样返回，避免破坏构建脚本写入的其他格式。
 * 参数：date 为指南原始日期字符串；language 为当前界面语言。
 * 返回值：中文模式且匹配“日 英文月份 年”时返回中文日期，否则返回原字符串。
 * 异常：不抛出异常；空字符串和非法日期均安全回退。
 * 示例：formatGuideDate('6 December 2026', 'zh') === '2026 年 12 月 6 日'。
 */
export function formatGuideDate(date: string, language: Language): string {
  if (language !== 'zh') return date;
  const months: Record<string, number> = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  };
  const match = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(date.trim());
  const month = match ? months[match[2].toLowerCase()] : undefined;
  return match && month ? `${match[3]} 年 ${month} 月 ${Number(match[1])} 日` : date;
}

/**
 * 加载当前语言的指南，并建立章节、锚点和 id 索引。
 *
 * 背景：英文始终读取原始 guide.json；中文读取同构的 guide-zh.json。两个文件的 unit、
 * id、href、代码和锚点保持一致，因此 resolveId、目录和跳转逻辑无需区分语言。
 * 每种语言只请求一次；请求失败时清除该语言缓存，允许重试。
 *
 * @returns 当前语言的指南库；包含 parts、units、byKey、unitOfId 和 anchors。
 * @throws 当 HTTP 状态不是成功或 JSON 无法解析时拒绝，并清除对应语言的缓存。
 * @example
 * const guide = await loadGuide(); // 中文界面返回 guide-zh.json
 */
export function loadGuide(): Promise<GuideLib> {
  const language = locale.value;
  if (!lib[language]) {
    const file = language === 'zh' ? 'guide-zh.json' : 'guide.json';
    lib[language] = fetch(guideBase() + file).then(async r => {
      if (!r.ok) throw new Error(`the guide could not be loaded (${r.status})`);
      const raw = await r.json() as Raw;
      const byKey = new Map(raw.units.map(u => [u.key, u]));
      const unitOfId = new Map<string, GuideUnit>();
      for (const u of raw.units) {
        unitOfId.set(u.key, u);
        for (const m of u.html.matchAll(/\sid="([^"]+)"/g)) if (!unitOfId.has(m[1])) unitOfId.set(m[1], u);
      }
      return { language, version: raw.version, date: raw.date, parts: raw.parts, units: raw.units, byKey, unitOfId, anchors: raw.anchors };
    }).catch(e => { delete lib[language]; throw e; });
  }
  return lib[language]!;
}

/** A section id from what the F1 map or a link names: "menus#Help" (chapter key and title), an id, or a code row. */
export function resolveId(l: GuideLib, id: string): string {
  if (id.includes('#')) return l.anchors[id.toLowerCase()] ?? id.split('#')[0];
  if (id.startsWith('code-') && !l.unitOfId.has(id)) return l.anchors['diagnostics#every code, a to z'] ?? 'diagnostics';
  return id;
}

// ---- search
export interface Section { unit: GuideUnit; id: string; title: string; text: string; low: string }
/** 以指南对象为键缓存正文索引，英文和中文即使并发加载也不会共用错误语言。 */
const sectionCache = new WeakMap<GuideLib, Section[]>();
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", middot: '·', hellip: '…', times: '×', rarr: '→' };
export const plain = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : m; }
  return ENT[e] ?? m;
}).replace(/\s+/g, ' ').trim();

export function sections(l: GuideLib): Section[] {
  const cached = sectionCache.get(l);
  if (cached) return cached;
  const next: Section[] = [];
  for (const u of l.units) {
    const parts = u.html.split(/(<h3 id="[^"]+">)/);
    const own = u.html.match(/<(?:section|div)[^>]* id="([^"]+)"/)?.[1] ?? u.key;
    const add = (id: string, title: string, html: string) => { const text = plain(html); next.push({ unit: u, id, title, text, low: (title + ' ' + text).toLowerCase() }); };
    const chapterHeading = l.language === 'zh' ? /<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(parts[0])?.[1] : undefined;
    add(own, chapterHeading ? plain(chapterHeading) : u.title, parts[0]);
    for (let i = 1; i < parts.length; i += 2) {
      const id = parts[i].match(/id="([^"]+)"/)![1];
      const sub = u.subs.find(s => s.id === id);
      const body = parts[i + 1] ?? '';
      // 中文 sidecar 的 h3 才是实际显示标题；直接提取它，避免词典旧译与正文标题不一致。
      const chineseHeading = l.language === 'zh'
        ? /^<span class="m-hn">[\d.]+<\/span>([\s\S]*?)<\/h3>/.exec(body)?.[1]
        : undefined;
      add(id, chineseHeading ? plain(chineseHeading) : sub ? plain(sub.title) : id, body);
    }
  }
  sectionCache.set(l, next);
  return next;
}

export interface Hit { s: Section; score: number; snippet: string }
/**
 * 搜索指南章节及正文。
 *
 * 用途：按空格拆分全部关键词，返回标题匹配优先、正文词频其次的前 max 条结果。
 * 背景：英文和中文指南各自建立正文索引；localizeTitle 再按当前语言本地化英文稳定标题，
 * 默认恒等函数保持 Node 测试和英文调用的原有行为，不把 i18n 的 import.meta.glob 引入数据层。
 * 参数：l 为已加载指南；q 为原始查询；max 为最多返回条数；localizeTitle 返回标题的当前语言文本。
 * 返回值：按相关度降序排列的章节、得分和正文片段；空查询返回空数组。
 * 异常：非法关键词或空指南不主动抛出异常；l 必须由 loadGuide 成功初始化。
 * 示例：search(lib, '安装', 40, tr) 可命中标题译为“安装与启动”的章节。
 */
export function search(l: GuideLib, q: string, max = 40, localizeTitle: (title: string) => string = title => title): Hit[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const out: Hit[] = [];
  for (const s of sections(l)) {
    const translatedTitle = localizeTitle(s.title);
    const haystack = (s.low + ' ' + translatedTitle + ' ' + localizeTitle(s.unit.title)).toLowerCase();
    if (!terms.every(t => haystack.includes(t))) continue;
    const tl = (s.title + ' ' + translatedTitle).toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (tl.includes(t)) score += tl === t ? 60 : 25;
      let n = 0, at = -1;
      while ((at = s.low.indexOf(t, at + 1)) >= 0 && n < 6) n++;
      score += n;
    }
    if (s.unit.partPage) score -= 10;
    const i = s.text.toLowerCase().indexOf(terms[0]);
    const a = Math.max(0, i - 50);
    out.push({ s, score, snippet: (a > 0 ? '…' : '') + s.text.slice(a, a + 150) + (a + 150 < s.text.length ? '…' : '') });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}
