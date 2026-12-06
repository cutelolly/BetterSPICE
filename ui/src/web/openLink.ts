// Web app only (IS_WEB_APP): opens a share link in the full editor. A short link (app.bspicesim.com/s/<id>) arrives as
// /#s=<id> and a long one as /#c=<circuit>. Both open the circuit in a new tab; the address is then cleaned so a reload
// does not open it twice.
import { decodeDoc, ShareError } from '@/share/codec';
import { openDoc } from '@/shell/adapters';
import { showToast } from '@/state/ui';
import { sessionStarted } from '@/state/session';
import { fetchShortLink, parseWebHash, ShortLinkError } from './shortLink';
import { tr, trf } from '@/i18n/tr';

/**
 * 把打开分享链接时的异常转换为可显示文案。
 *
 * 用途：仅在 Toast 展示层翻译本地已知的分享链接错误，不修改 codec、ShortLinkError.code
 * 或服务端原始 message。HTTP 状态仍作为数值保留，未知服务端错误也原样显示。
 * 参数：`error` 为 catch 捕获的未知值；ShareError/ShortLinkError 按完整英文原句查词，
 * 其他 Error 的 message 或字符串作为 `{error}` 原始异常细节保留。
 * 返回值：当前语言下的完整 Toast 文本；未命中词条时回退英文原文。
 * 异常：本函数不抛异常；非 Error 对象通过 String() 安全转换。
 * 示例：`linkErrorText(new ShortLinkError('This share link is not valid.', 'not_found'))`
 * 在中文界面返回“此分享链接无效。”。
 */
function linkErrorText(error: unknown): string {
  if (error instanceof ShortLinkError) {
    const http = /^The share service answered (\d+)\.$/.exec(error.message);
    if (http) return trf('The share service answered {status}.', { status: http[1] });
    return tr(error.message);
  }
  if (error instanceof ShareError) return tr(error.message);
  return trf('The shared circuit could not be opened: {error}', { error: error instanceof Error ? error.message : String(error) });
}

export async function openFromAddress(): Promise<void> {
  const h = parseWebHash(location.hash);
  if (!h) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    const text = h.kind === 's' ? await fetchShortLink(h.value) : h.value;
    const doc = await decodeDoc(text) as { name?: string };
    if (!openDoc(doc, `${doc.name || 'shared circuit'}.bsc`, { newTab: true })) throw new ShareError('The circuit could not be opened. The Diagnostics tab says why.');
    showToast(trf('Opened the shared circuit {name}', { name: doc.name || '' }).trim(), 4000, { kind: 'ok' });
  } catch (e) {
    showToast(linkErrorText(e), 9000, { kind: 'error' });
  }
}

/** After the start-up session (last time's tabs) is back, so the shared circuit is the tab on top. Automated runs do not
 *  start a session, so the wait ends by itself. */
export function startOpenLinks() {
  const first = () => {
    const t0 = Date.now();
    const tick = () => {
      if (sessionStarted() || Date.now() - t0 > 4000) setTimeout(() => void openFromAddress(), 300);
      else setTimeout(tick, 100);
    };
    tick();
  };
  first();
  window.addEventListener('hashchange', () => void openFromAddress());
}
