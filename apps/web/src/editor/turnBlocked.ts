// Whether Turn left / Turn right do anything for what is picked, for the
// touch bar: they say why when they don't, instead of a tap that does nothing.

import type { BbmMap } from '@cld/model';
import type { SidecarModule } from '@cld/bbm';
import type { AnnoSelection } from './editorStore';
import { pinnedAmong } from './moduleEdit';
import { pinnedText } from './moduleActions';

export const CIRCLE_TURN_TEXT = 'A circle looks the same whichever way it’s turned.';

/** Why the picked things can't be turned, in the words people see; null when they can. */
export function turnBlocked(
  map: BbmMap | null | undefined,
  modules: readonly SidecarModule[],
  picked: { parts: readonly string[]; anno: AnnoSelection; editingModuleId: string | null },
): string | null {
  const pinned = pinnedAmong(picked.parts, modules, picked.editingModuleId);
  if (pinned) return pinnedText(pinned);
  // A circle on its own turns about its own middle.
  const { rulers, texts } = picked.anno;
  if (picked.parts.length > 0 || texts.length > 0 || rulers.length !== 1) return null;
  for (const l of map?.layers ?? []) {
    if (l.type !== 'ruler') continue;
    const r = l.rulerItems.find((x) => x.id === rulers[0]);
    if (r) return r.kind === 'circular' ? CIRCLE_TURN_TEXT : null;
  }
  return null;
}
