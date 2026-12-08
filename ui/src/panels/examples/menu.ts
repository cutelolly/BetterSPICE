// Examples menu: one entry per category (opens the Examples dialog on that category).
import type { Command } from '@/shell/commands';
import { openDialog } from '@/state/ui';
import { exampleCategoryName } from '@/i18n/exampleText';
import { categories } from './data';
import { exCategory } from './state';

export function exampleMenuExtras(): Command[] {
  return categories.value.map(c => ({
    id: `examples.cat.${c.name}`, label: `${exampleCategoryName(c.name)} (${c.count})`, group: 1,
    run: () => { exCategory.value = c.name; openDialog('examples'); },
  }));
}
