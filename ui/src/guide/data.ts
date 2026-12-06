// The guide's text: public/guide/guide.json, written from the manual sources by tools/manual/guide.mjs. Fetched the
// first time the guide opens (and only then); parsing and the search index are built on demand.
export interface GuideSub { id: string; n: string; title: string }
export interface GuideUnit {
  key: string; title: string; html: string; subs: GuideSub[];
  num?: string; short?: string; part?: string; kind?: string; front?: boolean; partPage?: boolean; roman?: string;
}
export interface GuidePart { id: string; roman: string; title: string; blurb: string; reference: boolean; chapters: string[] }
interface Raw { version: string; date: string; parts: GuidePart[]; units: GuideUnit[]; anchors: Record<string, string> }

export interface GuideLib {
  version: string; date: string;
  parts: GuidePart[];
  units: GuideUnit[];
  byKey: Map<string, GuideUnit>;
  /** "chapter-key#section title" (lower case) -> the section's id: what the F1 map names (the manual's numbers move) */
  anchors: Record<string, string>;
  /** every id in the text (sections, codes, terms) -> the unit that holds it */
  unitOfId: Map<string, GuideUnit>;
}

let lib: Promise<GuideLib> | null = null;
export const guideBase = () => new URL(((import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')) + 'guide/', document.baseURI).href;

export function loadGuide(): Promise<GuideLib> {
  return lib ??= fetch(guideBase() + 'guide.json').then(async r => {
    if (!r.ok) throw new Error(`the guide could not be loaded (${r.status})`);
    const raw = await r.json() as Raw;
    const byKey = new Map(raw.units.map(u => [u.key, u]));
    const unitOfId = new Map<string, GuideUnit>();
    for (const u of raw.units) {
      unitOfId.set(u.key, u);
      for (const m of u.html.matchAll(/\sid="([^"]+)"/g)) if (!unitOfId.has(m[1])) unitOfId.set(m[1], u);
    }
    return { version: raw.version, date: raw.date, parts: raw.parts, units: raw.units, byKey, unitOfId, anchors: raw.anchors };
  }).catch(e => { lib = null; throw e; });
}

/** A section id from what the F1 map or a link names: "menus#Help" (chapter key and title), an id, or a code row. */
export function resolveId(l: GuideLib, id: string): string {
  if (id.includes('#')) return l.anchors[id.toLowerCase()] ?? id.split('#')[0];
  if (id.startsWith('code-') && !l.unitOfId.has(id)) return l.anchors['diagnostics#every code, a to z'] ?? 'diagnostics';
  return id;
}

// ---- search
export interface Section { unit: GuideUnit; id: string; title: string; text: string; low: string }
let secs: Section[] | null = null;
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", middot: '·', hellip: '…', times: '×', rarr: '→' };
export const plain = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : m; }
  return ENT[e] ?? m;
}).replace(/\s+/g, ' ').trim();

export function sections(l: GuideLib): Section[] {
  if (secs) return secs;
  secs = [];
  for (const u of l.units) {
    const parts = u.html.split(/(<h3 id="[^"]+">)/);
    const own = u.html.match(/<(?:section|div)[^>]* id="([^"]+)"/)?.[1] ?? u.key;
    const add = (id: string, title: string, html: string) => { const text = plain(html); secs!.push({ unit: u, id, title, text, low: (title + ' ' + text).toLowerCase() }); };
    add(own, u.title, parts[0]);
    for (let i = 1; i < parts.length; i += 2) {
      const id = parts[i].match(/id="([^"]+)"/)![1];
      const sub = u.subs.find(s => s.id === id);
      add(id, sub ? plain(sub.title) : id, parts[i + 1] ?? '');
    }
  }
  return secs;
}

export interface Hit { s: Section; score: number; snippet: string }
/**
 * 搜索指南章节及正文。
 *
 * 用途：按空格拆分全部关键词，返回标题匹配优先、正文词频其次的前 max 条结果。
 * 背景：手册正文仍是英文，但中文目录标题已有译文；localizeTitle 让中文查询也能命中标题，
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
