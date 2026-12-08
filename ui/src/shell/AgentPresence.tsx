// "Following AI: <name> · <action>" bar with Take over (Esc). Shown while an AI agent acts on the shared view.
import { agentPresence, followAI, openDialog, takeOver } from '@/state/ui';
import { Icon } from './icons';
import { tr } from '@/i18n/tr';

export function AgentPresence() {
  const p = agentPresence.value;
  if (!p) return null;
  return (
    <div class="presence" role="status" aria-live="polite">
      <Icon name="ai" size={16} />
      <span class="who">{tr(followAI.value ? 'Following AI' : 'AI editing')}: {p.name}</span>
      <span class="act">· {p.action}</span>
      <span class="grow" />
      <button class="btn2 sm" onClick={() => openDialog('mcp')} title={tr('MCP / Agent connections')}>{tr('Settings')}</button>
      <label class="follow"><input type="checkbox" checked={followAI.value} onChange={e => { followAI.value = (e.currentTarget as HTMLInputElement).checked; }} /> {tr('Follow AI')}</label>
      <button class="btn2 sm" onClick={takeOver}>{tr('Take over')} <kbd>Esc</kbd></button>
    </div>
  );
}
