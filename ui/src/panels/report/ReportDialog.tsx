// File > Generate report: choose the sections and whether to run the analyses that have no result yet.
import { signal } from '@preact/signals';
import { closeDialog } from '@/state/ui';
import { analysisResults } from '@/panels/analysis/state';
import { isDesktop } from '@/agent/desktop';
import { REPORT_SECTIONS, BROWSER_SECTIONS, defaultChoice, choiceFor, sessionRan, missingSections, type ReportChoice } from './options';
import { generateReport } from './report';
import './report.css';
import { tr, trf } from '@/i18n/tr';
import { locale } from '@/i18n/core';

const choice = signal<ReportChoice>(defaultChoice());

/**
 * 生成报告对话框底部的本地化摘要。
 *
 * 背景/约束：options.ts 的 choiceSummary() 同时被报告生成流程使用，返回英文；本函数仅用于
 * 对话框显示。分区 ID、是否运行缺失分析及浏览器能力判断与原函数保持一致，避免界面承诺与
 * 实际报告内容不一致。
 *
 * @param ch 用户选择的报告分区及“运行缺失项”开关。
 * @param ran 本次会话已经有结果的分析类型。
 * @param desktop 是否为桌面应用；浏览器只能生成简短报告。
 * @returns 当前界面语言的摘要；未选择任何分区时提示至少选择一项。
 * @example
 * reportSummary(defaultChoice(), [], true); // '10 / 10 个分区。……'
 */
function reportSummary(ch: ReportChoice, ran: string[], desktop: boolean): string {
  if (!desktop) {
    const n = choiceFor(ch, false).sections.length;
    return n
      ? trf('{count} of {total} sections. This page runs in a browser, which writes the short report. The other sections need the desktop app.', { count: n, total: BROWSER_SECTIONS.length })
      : tr('Tick at least one section.');
  }
  const n = ch.sections.length;
  if (!n) return tr('Tick at least one section.');
  const miss = missingSections(ch, ran);
  const summary = trf('{count} of {total} sections.', { count: n, total: REPORT_SECTIONS.length });
  if (!miss.length) return summary;
  const names = miss.map(m => tr(m.label)).join(', ');
  return ch.runMissing
    ? `${summary} ${trf('{names} will be run for the report.', { names })}`
    : `${summary} ${trf('{names} have no result yet and are listed as missing in the report. Tick "run what is missing" to run them.', { names })}`;
}

export function ReportDialog() {
  const ch = choice.value;
  const desktop = isDesktop();
  const ran = sessionRan(Object.keys(analysisResults.value));
  const miss = missingSections(ch, ran).map(m => m.id);
  // a plain browser writes the short report: the sections it does not have cannot be ticked
  const can = (id: string) => desktop || BROWSER_SECTIONS.includes(id);
  const count = choiceFor(ch, desktop).sections.length;
  locale.value; // 摘要在渲染期间随界面语言重新计算，不修改报告生成器的英文选项。
  const toggle = (id: string) => {
    const on = ch.sections.includes(id);
    choice.value = { ...ch, sections: on ? ch.sections.filter(x => x !== id) : [...ch.sections, id] };
  };
  const go = () => { if (!count) return; closeDialog(); void generateReport(choiceFor(ch, desktop)); };
  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg report" role="dialog" aria-label={tr('Generate report')}>
        <div class="dlg-h"><h2>{tr('Generate report')}</h2><span class="x">{tr('Esc to close')}</span></div>
        <div class="report-b">
          <p>{tr('One HTML file with the analyses you have run, each in its own section. It prints cleanly to PDF from the browser.')}</p>
          <div class="report-secs" role="group" aria-label={tr('Report sections')}>
            {REPORT_SECTIONS.map(s => (
              <label key={s.id} class="report-sec" title={can(s.id) ? tr(s.help) : tr('Needs the desktop app: a browser writes the short report.')}>
                <input type="checkbox" checked={can(s.id) && ch.sections.includes(s.id)} disabled={!can(s.id)} onChange={() => toggle(s.id)} />
                <span class="nm">{tr(s.label)}</span>
                {!can(s.id) ? <span class="rs-st no">{tr('desktop app only')}</span>
                  : desktop && s.needs && <span class={`rs-st ${miss.includes(s.id) ? 'no' : 'ok'}`}>{miss.includes(s.id) ? tr('not run yet') : tr('has a result')}</span>}
              </label>
            ))}
          </div>
          {desktop && <label class="report-run"><input type="checkbox" checked={ch.runMissing} onChange={() => { choice.value = { ...ch, runMissing: !ch.runMissing }; }} /><span>{tr('Run what is missing')}</span></label>}
          <p class="report-note" role="status">{reportSummary(ch, ran, desktop)}</p>
        </div>
        <div class="dlg-f">
          <button class="btn2" onClick={() => { choice.value = { ...ch, sections: REPORT_SECTIONS.map(s => s.id) }; }}>{tr('All sections')}</button>
          <span style="flex:1" />
          <button class="btn2" onClick={closeDialog}>{tr('Cancel')}</button>
          <button class="btn2 pri" disabled={!count} onClick={go}>{tr('Generate')}</button>
        </div>
      </div>
    </div>
  );
}
