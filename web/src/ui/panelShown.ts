import { createContext, useContext } from 'react';
import { ALL_PANELS, type PanelId } from './simpleView.js';

/** The panels the simple view shows; null in the full view, where every panel is shown (see PanelVisibility). */
export const ShownPanels = createContext<ReadonlySet<PanelId> | null>(null);
const isPanel = (id: string): id is PanelId => (ALL_PANELS as readonly string[]).includes(id);

/** False only in the simple view, for a panel the current step does not use. */
export function usePanelShown(id: string | undefined): boolean {
  const shown = useContext(ShownPanels);
  return shown === null || id === undefined || !isPanel(id) || shown.has(id);
}
