// 受限 Markdown 渲染：AI 内容是不可信文本，只生成 Preact 节点，不使用 innerHTML。
import type { ComponentChildren } from 'preact';

function inline(text: string, keyPrefix: string): ComponentChildren[] {
  const nodes: ComponentChildren[] = [];
  // 依次提取行内代码、粗体、斜体和 HTTPS 链接；未匹配内容仍作为纯文本。
  const pattern = /(`[^`\n]{1,200}`)|(\*\*[^*\n]{1,300}\*\*)|(\*[^*\n]{1,300}\*)|(\[[^\]\n]{1,200}\]\(https:\/\/[^\s)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith('`')) {
      nodes.push(<code key={key} className="ai-md-code">{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('[')) {
      const parsed = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(token);
      if (parsed) {
        nodes.push(<a key={key} href={parsed[2]} target="_blank" rel="noreferrer noopener nofollow">{parsed[1]}</a>);
      } else nodes.push(token);
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** 将简单 Markdown 行渲染为安全节点；表格仅显示分隔行之前的标准管道表。 */
export function MarkdownText({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ComponentChildren[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let code: string[] | null = null;
  let codeLang = '';
  let key = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const value = paragraph.join(' ').trim();
    if (value) blocks.push(<p key={`p-${key++}`}>{inline(value, `p${key}`)}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list?.items.length) { list = null; return; }
    const Tag = list.ordered ? 'ol' : 'ul';
    const items = list.items;
    blocks.push(<Tag key={`l-${key++}`}>{items.map((item, i) => <li key={i}>{inline(item, `li${key}-${i}`)}</li>)}</Tag>);
    list = null;
  };
  const flushAll = () => { flushParagraph(); flushList(); };

  for (const line of lines) {
    const fence = /^\s*```([\w+-]{0,20})\s*$/.exec(line);
    if (fence) {
      if (code === null) {
        flushAll();
        code = [];
        codeLang = fence[1] || '';
      } else {
        blocks.push(
          <pre key={`c-${key++}`} className="ai-md-pre" data-language={codeLang || undefined}>
            <code>{code.join('\n')}</code>
          </pre>,
        );
        code = null;
        codeLang = '';
      }
      continue;
    }
    if (code !== null) { code.push(line); continue; }
    if (!line.trim()) { flushAll(); continue; }
    const heading = /^\s{0,3}(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      const Tag = (`h${Math.min(4, level)}`) as 'h1' | 'h2' | 'h3' | 'h4';
      blocks.push(<Tag key={`h-${key++}`}>{inline(heading[2], `h${key}`)}</Tag>);
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushAll();
      blocks.push(<blockquote key={`q-${key++}`}>{inline(quote[1], `q${key}`)}</blockquote>);
      continue;
    }
    const unordered = /^\s{0,3}[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s{0,3}\d{1,3}[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      flushParagraph();
      const isOrdered = !!ordered;
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push((unordered?.[1] || ordered?.[1] || '').trim());
      continue;
    }
    if (/^\s{0,3}(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      flushAll();
      blocks.push(<hr key={`r-${key++}`} />);
      continue;
    }
    paragraph.push(line);
  }
  if (code !== null) blocks.push(<pre key={`c-${key++}`} className="ai-md-pre"><code>{code.join('\n')}</code></pre>);
  flushAll();
  return <div className="ai-md">{blocks}</div>;
}
