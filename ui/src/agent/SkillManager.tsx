import { useMemo, useRef, useState } from 'preact/hooks';
import { tr, trf } from '@/i18n/tr';
import { showToast } from '@/state/ui';
import { Icon } from '@/shell/icons';
import { downloadText } from '@/shell/files';
import {
  BUILTIN_SKILLS, SKILL_ACTIONS, SKILL_ICONS, deleteSkill, duplicateSkill, exportSkills,
  importSkills, moveSkill, resetSkills, skills, toggleFavorite, upsertSkill,
  type AiSkill, type SkillAction, type SkillIcon,
} from './skills';

const NEW_SKILL = (): AiSkill => ({
  id: '', name: '', description: '', icon: 'spark', category: 'Custom', prompt: '', action: 'none',
  favorite: false, enabled: true, builtin: false, order: Date.now(),
});

const ACTION_LABELS: Record<SkillAction, string> = {
  none: 'Prompt only',
  'circuit.summary': 'Read circuit summary',
  'circuit.explain': 'Explain circuit with AI',
  'sim.op': 'Start operating point analysis',
  'sim.tran': 'Start transient analysis',
  'analysis.results': 'Read latest analysis results',
  'diagnostics.show': 'Open diagnostics and summarize',
  'activity.show': 'Open activity log',
  'mcp.show': 'Show MCP interaction history',
  'wizard.open': 'Open part wizard',
  'model.assistant': 'Open model assistant',
};

interface Props {
  /** 新 tab 页可传入“返回当前对话”。 */
  onUse?: (skill: AiSkill) => void;
  embedded?: boolean;
}

export function SkillManager({ onUse, embedded = false }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AiSkill | null>(null);
  const [importError, setImportError] = useState('');
  const [replaceImport, setReplaceImport] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => [...new Set(skills.value.map(s => s.category))], [skills.value]);
  const allSkills = skills.value;
  const filtered = useMemo(() => allSkills.slice().sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)).filter(s => {
    if (category !== 'all' && s.category !== category) return false;
    const q = query.trim().toLocaleLowerCase();
    return !q || `${s.name} ${s.description} ${s.prompt} ${s.category}`.toLocaleLowerCase().includes(q);
  }), [allSkills, query, category]);

  const selected = draft ?? skills.value.find(s => s.id === selectedId) ?? null;
  const sortedAll = skills.value.slice().sort((a, b) => a.order - b.order);

  function edit(skill: AiSkill) {
    setSelectedId(skill.id);
    setDraft({ ...skill });
    setImportError('');
  }

  function create() {
    const next = NEW_SKILL();
    setSelectedId(null);
    setDraft(next);
    setImportError('');
  }

  function save() {
    if (!draft?.name.trim()) { setImportError(tr('Skill name is required.')); return; }
    if (draft.name.length > 80) { setImportError(tr('Skill names are limited to 80 characters.')); return; }
    try {
      const saved = upsertSkill({ ...draft, name: draft.name.trim(), category: draft.category.trim() || 'Custom' });
      setSelectedId(saved.id);
      setDraft({ ...saved });
      setImportError('');
      showToast(tr('Skill saved'));
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  }

  function toggle(id: string) {
    toggleFavorite(id);
    if (draft?.id === id) setDraft({ ...draft, favorite: !draft.favorite });
  }

  function move(id: string, dir: -1 | 1) {
    moveSkill(id, dir);
    const updated = skills.value.find(s => s.id === id);
    if (updated && draft?.id === id) setDraft({ ...updated });
  }

  function remove(skill: AiSkill) {
    if (skill.builtin) return;
    if (!window.confirm(tr('Delete this custom skill? This cannot be undone.'))) return;
    deleteSkill(skill.id);
    if (selectedId === skill.id) { setSelectedId(null); setDraft(null); }
    showToast(tr('Skill deleted'));
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 1024 * 1024) { setImportError(tr('Skill packages are limited to 1 MiB.')); return; }
    try {
      const text = await file.text();
      const result = importSkills(text, replaceImport ? 'replace' : 'merge');
      setImportError('');
      setDraft(null);
      showToast(result.skipped ? trfImported(result.added, result.skipped) : trfImported(result.added, 0), 5000, { kind: result.skipped ? 'warn' : 'ok' });
    } catch (e) {
      setImportError(e instanceof SyntaxError ? tr('The selected file is not valid JSON.') : e instanceof Error ? e.message : String(e));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function doExport() {
    downloadText(`betterspice-skills-${new Date().toISOString().slice(0, 10)}.json`, exportSkills());
    showToast(tr('Skill package exported'));
  }

  function restore() {
    if (!window.confirm(tr('Restore all built-in skills? Your custom skills and edited copies of built-ins will be replaced by the default library.'))) return;
    resetSkills();
    setDraft(null);
    setSelectedId(null);
    showToast(tr('Built-in skills restored'));
  }

  return (
    <section class={'ai-skills-manager' + (embedded ? ' embedded' : '')} data-testid="ai-skill-manager">
      <div class="ai-sm-toolbar">
        <input class="input" value={query} placeholder={tr('Search skills')} aria-label={tr('Search skills')} onInput={e => setQuery(e.currentTarget.value)} />
        <select class="input" value={category} aria-label={tr('Skill category')} onChange={e => setCategory(e.currentTarget.value)}>
          <option value="all">{tr('All categories')}</option>
          {categories.map(c => <option key={c} value={c}>{tr(c)}</option>)}
        </select>
        <button type="button" class="btn2 sm pri" onClick={create}><Icon name="plus" size={14} />{tr('New skill')}</button>
      </div>
      <div class="ai-sm-tools">
        <button type="button" class="btn2 sm" onClick={doExport}>{tr('Export skills')}</button>
        <button type="button" class="btn2 sm" onClick={() => fileRef.current?.click()}>{tr('Import skills')}</button>
        <label class="ai-sm-replace"><input type="checkbox" checked={replaceImport} onChange={e => setReplaceImport(e.currentTarget.checked)} />{tr('Replace custom skills on import')}</label>
        <button type="button" class="btn2 sm ai-sm-restore" onClick={restore}>{tr('Restore built-ins')}</button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={e => void importFile(e.currentTarget.files?.[0])} />
      </div>
      {importError && <p class="ai-sm-error" role="alert">{importError}</p>}
      <div class="ai-sm-body">
        <div class="ai-sm-list" aria-label={tr('Skill library')}>
          {filtered.map(skill => (
            <article key={skill.id} class={'ai-sm-row' + (selected?.id === skill.id ? ' on' : '') + (!skill.enabled ? ' disabled' : '')}>
              <button type="button" class="ai-sm-select" onClick={() => edit(skill)} title={tr('Edit skill')}>
                <span class="ai-skill-icon"><SkillGlyph name={skill.icon} /></span>
                <span class="ai-sm-name"><b>{skill.builtin ? tr(skill.name) : skill.name}</b><small>{skill.builtin ? tr(skill.description) : skill.description || tr(ACTION_LABELS[skill.action])}</small></span>
              </button>
              <div class="ai-sm-row-actions">
                <button type="button" class={'ai-icon-btn' + (skill.favorite ? ' active' : '')} aria-label={skill.favorite ? tr('Remove from favorites') : tr('Add to favorites')} title={skill.favorite ? tr('Remove from favorites') : tr('Add to favorites')} onClick={() => toggle(skill.id)}>{skill.favorite ? '★' : '☆'}</button>
                <button type="button" class="ai-icon-btn" aria-label={tr('Move skill up')} title={tr('Move up')} onClick={() => move(skill.id, -1)}>↑</button>
                <button type="button" class="ai-icon-btn" aria-label={tr('Move skill down')} title={tr('Move down')} onClick={() => move(skill.id, 1)}>↓</button>
                {onUse && <button type="button" class="btn2 sm" data-skill-run={skill.id} disabled={!skill.enabled} onClick={() => onUse(skill)}>{tr('Run')}</button>}
              </div>
            </article>
          ))}
          {!filtered.length && <p class="ai-empty">{tr('No skills match this search.')}</p>}
        </div>
        {draft ? (
          <SkillEditor
            draft={draft}
            isNew={!selectedId}
            canMoveUp={!!selectedId && sortedAll.findIndex(s => s.id === selectedId) > 0}
            canMoveDown={!!selectedId && sortedAll.findIndex(s => s.id === selectedId) < sortedAll.length - 1}
            onChange={patch => setDraft(old => old ? { ...old, ...patch } : old)}
            onSave={save}
            onCancel={() => setDraft(selectedId ? { ...skills.value.find(s => s.id === selectedId)! } : null)}
            onDuplicate={() => {
              if (!draft.id) return;
              try { const copy = duplicateSkill(draft.id); if (copy) edit(copy); }
              catch (e) { setImportError(e instanceof Error ? e.message : String(e)); }
            }}
            onDelete={() => selected && remove(selected)}
            onMove={dir => { if (selectedId) move(selectedId, dir); }}
          />
        ) : (
          <aside class="ai-sm-help">
            <h3>{tr('Skill editor')}</h3>
            <p>{tr('Select a skill to edit its prompt, icon and one-click action, or create a new custom skill.')}</p>
            <h4>{tr('Safe actions')}</h4>
            <p>{tr('Skills may send a prompt or use the listed read-only and interface actions. Imported skills cannot run scripts, shell commands or edit the circuit.')}</p>
            <h4>{tr('Built-in circuit library')}</h4>
            <p>{trf('{count} built-in skills are available. Favorites appear in the left rail of every chat tab.', { count: String(BUILTIN_SKILLS.length) })}</p>
          </aside>
        )}
      </div>
    </section>
  );
}

function trfImported(added: number, skipped: number): string {
  return skipped
    ? trf('Imported {added} skills. Skipped {skipped} invalid or built-in entries.', { added: String(added), skipped: String(skipped) })
    : trf('Imported {count} skills', { count: String(added) });
}

interface EditorProps {
  draft: AiSkill;
  isNew: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onChange: (patch: Partial<AiSkill>) => void;
  onSave: () => void;
  onCancel: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
}

function SkillEditor({ draft, isNew, canMoveUp, canMoveDown, onChange, onSave, onCancel, onDuplicate, onDelete, onMove }: EditorProps) {
  return (
    <aside class="ai-skill-editor" aria-label={tr('Edit skill')}>
      <div class="ai-se-head">
        <h3>{isNew ? tr('New skill') : draft.builtin ? tr('Built-in skill') : tr('Custom skill')}</h3>
        <span class={'pill' + (draft.enabled ? '' : ' warn')}>{draft.enabled ? tr('Enabled') : tr('Disabled')}</span>
      </div>
      <label><span>{tr('Name')}</span><input class="input" value={draft.name} maxLength={80} onInput={e => onChange({ name: e.currentTarget.value })} /></label>
      <label><span>{tr('Description')}</span><input class="input" value={draft.description} maxLength={300} onInput={e => onChange({ description: e.currentTarget.value })} /></label>
      <div class="ai-se-grid">
        <label><span>{tr('Category')}</span><input class="input" value={draft.category} maxLength={60} onInput={e => onChange({ category: e.currentTarget.value })} /></label>
        <label><span>{tr('Icon')}</span><select class="input" value={draft.icon} onChange={e => onChange({ icon: e.currentTarget.value as SkillIcon })}>{SKILL_ICONS.map(icon => <option key={icon} value={icon}>{icon}</option>)}</select></label>
      </div>
      <label><span>{tr('One-click action')}</span>
        <select class="input" value={draft.action} onChange={e => onChange({ action: e.currentTarget.value as SkillAction })}>
          {SKILL_ACTIONS.map(action => <option key={action} value={action}>{tr(ACTION_LABELS[action])}</option>)}
        </select>
      </label>
      <label class="ai-se-prompt"><span>{tr('Prompt sent to AI')}</span><textarea class="input" value={draft.prompt} maxLength={4000} placeholder={tr('Optional. Leave empty for a local action, or describe what the AI should explain from the supplied context.')} onInput={e => onChange({ prompt: e.currentTarget.value })} /></label>
      <div class="ai-se-checks">
        <label><input type="checkbox" checked={draft.favorite} onChange={e => onChange({ favorite: e.currentTarget.checked })} />{tr('Show in favorite skill rail')}</label>
        <label><input type="checkbox" checked={draft.enabled} onChange={e => onChange({ enabled: e.currentTarget.checked })} />{tr('Enabled')}</label>
      </div>
      <p class="ai-se-note">{tr('The prompt is sent only when you run this skill with AI or send a message. Circuit summaries are limited to parts, nets, key parameters and diagnostics.')}</p>
      <div class="ai-se-actions">
        <button type="button" class="btn2 sm pri" onClick={onSave}>{tr('Save skill')}</button>
        <button type="button" class="btn2 sm" onClick={onCancel}>{tr('Cancel')}</button>
        {!isNew && <button type="button" class="btn2 sm" onClick={onDuplicate}>{tr('Duplicate')}</button>}
        {!isNew && <button type="button" class="btn2 sm" disabled={!canMoveUp} onClick={() => onMove(-1)}>{tr('Move up')}</button>}
        {!isNew && <button type="button" class="btn2 sm" disabled={!canMoveDown} onClick={() => onMove(1)}>{tr('Move down')}</button>}
        {!isNew && !draft.builtin && <button type="button" class="btn2 sm danger" onClick={onDelete}>{tr('Delete')}</button>}
      </div>
    </aside>
  );
}

export function SkillGlyph({ name }: { name: SkillIcon }) {
  const icon = name === 'spark' ? 'ai' : name === 'circuit' ? 'pane' : name === 'search' ? 'search'
    : name === 'simulate' ? 'play' : name === 'diagnostic' ? 'meter' : name === 'chart' ? 'energy'
      : name === 'book' ? 'label' : name === 'wave' ? 'simgo' : name === 'chip' ? 'select'
        : name === 'history' ? 'history' : name === 'checklist' ? 'check' : 'shield';
  return <Icon name={icon} size={18} />;
}
