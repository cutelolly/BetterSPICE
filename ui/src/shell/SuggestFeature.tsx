// Help > Suggest a feature: works like Report a problem. The user writes what they would like and what it would help them
// do, may add up to 3 pictures and tick the open circuit, a picture of the schematic and an address, sees every field Send
// sends, and presses Send. Nothing is sent by opening the dialog, ticking a box or adding a picture: only Send sends, once.
// The body is the report body with kind "suggestion" (reportSend.ts), sent the same way (ReportProblem.tsx send), and
// carries no diagnostics and no log. docs/PRIVACY.md says what is sent and where.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { closeDialog, showToast } from '@/state/ui';
import * as C from '@/state/circuit';
import { collectFacts, type DiagFacts } from './diagnostics';
import { circuitFile, schematicPicture, send } from './ReportProblem';
import { LIMITS, SUGGEST_LIMITS, PICTURE_TYPES, checkPictureFile, suggestionBody, suggestionPreview, suggestionProblem, type Picture, type SendResult } from './reportSend';
import { shrinkPicture } from './suggestPictures';
import { tr, trf } from '@/i18n/tr';

/**
 * 渲染“帮助 > 功能建议”对话框并管理附件、预览、复制和发送状态。
 *
 * 背景：打开对话框不会发送任何内容；只有点击“发送”才调用一次既有报告服务。电路、原理图、
 * 联系方式和图片均由用户显式选择，预览与实际 body 使用同一份数据。所有固定界面文案通过
 * tr/trf 本地化，用户输入和上报正文不翻译，避免改变开发者收到的原始信息。
 *
 * @returns Preact 对话框元素；无 props，对话框开关由全局 UI 状态控制。
 * @example
 * <SuggestFeatureDialog />; // 由 App.tsx 在 dialog === 'suggest' 时挂载
 */
export function SuggestFeatureDialog() {
  const [what, setWhat] = useState('');
  const [why, setWhy] = useState('');
  const [withCircuit, setWithCircuit] = useState(false);
  const [withShot, setWithShot] = useState(false);
  const [withContact, setWithContact] = useState(false);
  const [contact, setContact] = useState('');
  const [shot, setShot] = useState<Picture | null>(null);
  const [shotNote, setShotNote] = useState('');
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [pictureNote, setPictureNote] = useState('');
  const [working, setWorking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SendResult | null>(null);
  const [f, setF] = useState<DiagFacts | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => { void collectFacts().then(setF); }, []);
  useEffect(() => {
    if (!withShot) { setShot(null); setShotNote(''); return; }
    void schematicPicture().then(p => { setShot(p); setShotNote(p ? '' : tr('No schematic is on screen to take a picture of. Switch to the schematic and tick it again.')); });
  }, [withShot]);
  const circuit = useMemo(() => (withCircuit ? circuitFile() : null), [withCircuit]);
  const body = suggestionBody({ what, why, version: f?.version ?? '', build: f?.build ?? '', os: f?.os ?? '', contact: withContact ? contact : null, circuit, screenshot: withShot ? shot : null, pictures });
  const preview = suggestionPreview({ what, why }, body, shot, pictures);
  const problem = !f ? tr('Collecting the version…') : working ? tr('Reading the picture…') : suggestionProblem({ what }, body);
  const sent = result?.ok === true;
  const parts = C.root.peek().parts.length;

  /**
   * 校验并压缩用户选择的一张或多张图片，再加入附件列表。
   *
   * 背景：清空 file input 的值后才能再次选择同一文件；数量校验使用已接受的图片数，
   * 被拒绝或解码失败的文件只显示本地化原因，不会加入列表。
   *
   * @param list 文件选择器产生的 FileList；取消选择时为 null。
   * @returns 异步处理完成后更新图片列表和状态提示，无返回值。
   * @throws 单个文件的读取/压缩异常在循环内捕获，不中断其余图片处理。
   * @example
   * await addFiles(input.files); // 最多保留 LIMITS.pictures 张已接受图片
   */
  async function addFiles(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (picker.current) picker.current.value = '';
    if (!files.length) return;
    setPictureNote(''); setWorking(true);
    let have = pictures.length;
    const added: Picture[] = [];
    for (const file of files) {
      const refused = checkPictureFile(file, have);
      if (refused) { setPictureNote(refused); continue; }
      try { added.push(await shrinkPicture(file)); have++; } catch (e) { setPictureNote(String((e as Error).message)); }
    }
    setPictures(p => [...p, ...added].slice(0, LIMITS.pictures));
    setWorking(false);
  }
  /**
   * 将当前预览的完整建议文本复制到系统剪贴板。
   *
   * 背景：复制只写入剪贴板，不发送网络请求；剪贴板权限不可用时提示用户手动选择预览文本。
   *
   * @returns 异步完成后显示成功或失败 Toast，无返回值。
   * @throws 剪贴板读取/写入失败由内部 catch 处理，不向事件处理器外抛出。
   * @example
   * await copy(); // 成功时提示“建议文本已复制，未发送任何内容。”
   */
  async function copy() {
    try { await navigator.clipboard.writeText(preview); showToast(tr('The suggestion text is copied. Nothing was sent.')); }
    catch { showToast(tr('The clipboard is not available here: select the text in the box and copy it by hand.'), 6000); }
  }
  /**
   * 在用户明确点击“发送”后提交当前功能建议。
   *
   * 背景：problem 非空、正在发送或已经成功时直接返回，防止重复请求；发送内容仍是
   * suggestionBody 构造的原始数据，界面翻译不会改写用户输入或上报字段。
   *
   * @returns 异步完成后更新 busy 和 result，无返回值。
   * @throws send 的网络或服务错误由 send 转换为 SendResult，不在此函数重复抛出。
   * @example
   * await doSend(); // 成功显示建议编号，失败显示可手动复制文本的提示
   */
  async function doSend() {
    if (problem || busy || sent) return;
    setBusy(true); setResult(null);
    const r = await send(body);
    setBusy(false); setResult(r);
  }
  /**
   * 渲染一个带说明文字的附件复选项。
   *
   * @param label 已本地化的复选框标签。
   * @param tip 已本地化的悬停说明。
   * @param on 当前是否选中。
   * @param set 更新选中状态的回调。
   * @param testid 用于端到端测试的 data-testid，不参与翻译。
   * @returns Preact label 元素；禁用状态与整个对话框的 sent 状态一致。
   * @example
   * check(tr('Attach the open circuit file'), tip, withCircuit, setWithCircuit, 'sg-circuit');
   */
  const check = (label: string, tip: string, on: boolean, set: (v: boolean) => void, testid: string) => (
    <label class="update-auto" title={tip}><input type="checkbox" checked={on} disabled={sent} data-testid={testid} onChange={e => set((e.currentTarget as HTMLInputElement).checked)} /> {label}</label>
  );
  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg report-problem" role="dialog" aria-label={tr('Suggest a feature')}>
        <div class="dlg-h"><h2>{tr('Suggest a feature')}</h2><span class="x">{tr('Esc to close')}</span></div>
        <div class="about-b">
          <p class="muted">{tr('Write what you would like. The box below shows everything Send sends to the developer. Nothing is sent until you press Send.')}</p>
          <input class="rp-desc one" type="text" value={what} maxLength={SUGGEST_LIMITS.wish} disabled={sent} data-testid="sg-what" aria-label={tr('What would you like')}
            placeholder={tr('What would you like?')} title={tr('One line, for example: a Smith chart for the S-parameter plot.')} onInput={e => setWhat((e.currentTarget as HTMLInputElement).value)} />
          <textarea class="rp-desc" rows={4} value={why} maxLength={LIMITS.description - SUGGEST_LIMITS.wish - 2} disabled={sent} data-testid="sg-why" aria-label={tr('What it would help you do')}
            placeholder={tr('What would it help you do?')} title={tr('What you are trying to build or measure, and what is hard today.')} onInput={e => setWhy((e.currentTarget as HTMLTextAreaElement).value)} />
          <div class="rp-opts">
            {check(parts ? (parts === 1
              ? trf('Attach the open circuit file ({count} part)', { count: parts })
              : trf('Attach the open circuit file ({count} parts)', { count: parts }))
              : tr('Attach the open circuit file'), tr('The whole .bsc text goes with the suggestion, so the developer sees the circuit you mean.'), withCircuit, setWithCircuit, 'sg-circuit')}
            {check(tr('Attach a picture of the schematic'), tr('A picture of the schematic as you see it on screen. It is shown below before you send.'), withShot, setWithShot, 'sg-shot')}
            {check(tr('Add an address so the developer can answer'), tr('Only used to answer you. Not stored with anything else.'), withContact, setWithContact, 'sg-contact-on')}
            {withContact && <input class="rp-contact" type="text" value={contact} maxLength={LIMITS.contact} disabled={sent} data-testid="sg-contact" aria-label={tr('Contact address')}
              placeholder={tr('Email address or GitHub name')} onInput={e => setContact((e.currentTarget as HTMLInputElement).value)} />}
          </div>
          <div class="sg-pics-h">
            <input ref={picker} type="file" accept={PICTURE_TYPES.join(',')} multiple hidden data-testid="sg-file" onChange={e => { void addFiles((e.currentTarget as HTMLInputElement).files); }} />
            <button class="btn2" type="button" data-testid="sg-add" disabled={sent || working || pictures.length >= LIMITS.pictures} title={tr('PNG, JPEG or WebP, at most 2 MB each. Each is shrunk below 1 MB before it is sent.')}
              onClick={() => picker.current?.click()}>{trf('Add pictures (up to {count})', { count: LIMITS.pictures })}</button>
            {pictureNote && <span class="sg-note" role="status" data-testid="sg-note">{pictureNote}</span>}
          </div>
          {pictures.length > 0 && <div class="sg-pics">
            {pictures.map((p, n) => (
              <figure class="sg-pic" key={n}>
                <img src={`data:${p.type};base64,${p.data}`} alt={trf('Picture {number}: {name}', { number: n + 1, name: p.name ?? '' })} data-testid="sg-thumb" />
                <button class="btn2" type="button" aria-label={trf('Remove picture {number}', { number: n + 1 })} data-testid="sg-remove" disabled={sent} onClick={() => setPictures(l => l.filter((_, i) => i !== n))}>{tr('Remove')}</button>
              </figure>
            ))}
          </div>}
          <p class="muted rp-label">{tr('This is what will be sent')}</p>
          <textarea class="rp-text" readOnly rows={9} value={preview} aria-label={tr('What will be sent')} data-testid="sg-text" onFocus={e => (e.currentTarget as HTMLTextAreaElement).select()} />
          {withShot && shot && <img class="rp-shot" src={`data:${shot.type};base64,${shot.data}`} alt={tr('The picture of the schematic that will be sent')} data-testid="sg-shot-img" />}
          {withShot && shotNote && <p class="muted">{shotNote}</p>}
          {circuit && <details class="rp-circuit"><summary>{trf('Show the circuit file that will be sent ({name})', { name: circuit.name })}</summary><pre>{circuit.text.length > 200000 ? circuit.text.slice(0, 200000) + '\n…' : circuit.text}</pre></details>}
          <p class="muted">{tr('Sent to the BetterSPICE report service (report.bspicesim.com), read only by the developer.')} <span class="sg-tip" title={tr("Run on Cloudflare, and deleted from the service once it is on the developer's PC. docs/PRIVACY.md has the details.")}>{tr('Details')}</span></p>
        </div>
        {result && (result.ok
          ? <p class="rp-result ok" role="status" data-testid="sg-result">{trf('Sent. Thank you. The suggestion number is {id}.', { id: result.id })}</p>
          : <p class="rp-result err" role="status" data-testid="sg-result">{trf('Could not send the suggestion: {message} Press Copy the text and send it by hand.', { message: result.message })}</p>)}
        <div class="dlg-f">
          <button class="btn2" onClick={closeDialog}>{sent ? tr('Done') : tr('Close')}</button><span class="grow" />
          <button class="btn2" data-testid="sg-copy" title={tr('Copies the same text. Nothing is sent.')} onClick={() => { void copy(); }}>{tr('Copy the text')}</button>
          <button class="btn2 pri" data-testid="sg-send" disabled={!!problem || busy || sent} title={problem ?? ''} onClick={() => { void doSend(); }}>{busy ? tr('Sending…') : sent ? tr('Sent') : tr('Send')}</button>
        </div>
      </div>
    </div>
  );
}
