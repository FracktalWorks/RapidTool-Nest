/**
 * Store for managing sheet remnants / offcut inventory and viewport overlay state.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { RemnantRect, SheetConfig } from '@rapidtool/nest-core';

export interface SavedRemnantItem {
  id: string;
  name: string;
  width: number;
  height: number;
  areaM2: number;
  sourceSheet: string;
  createdAt: string;
}

interface RemnantState {
  showRemnantOverlay: boolean;
  /** The shop cuts remnants free on a shear: every cut runs straight through the piece it cuts (`calculateSheetRemnant`'s `guillotineOnly`). */
  remnantsOnShear: boolean;
  savedRemnants: SavedRemnantItem[];
  setShowRemnantOverlay: (show: boolean) => void;
  setRemnantsOnShear: (onShear: boolean) => void;
  saveRemnantItem: (remnant: RemnantRect, sheetConfig: SheetConfig, sheetIndex: number) => void;
  removeSavedRemnant: (id: string) => void;
  clearSavedRemnants: () => void;
}

export const useRemnantStore = create<RemnantState>()(
  persist(
    (set) => ({
      showRemnantOverlay: true,
      remnantsOnShear: false,
      savedRemnants: [],
      setShowRemnantOverlay: (show) => set({ showRemnantOverlay: show }),
      setRemnantsOnShear: (onShear) => set({ remnantsOnShear: onShear }),
      saveRemnantItem: (remnant, sheetConfig, sheetIndex) =>
        set((state) => {
          const id = `remnant-${Date.now()}`;
          const name = `Remnant ${Math.round(remnant.width)}×${Math.round(remnant.height)} mm`;
          const areaM2 = remnant.areaMM2 / 1_000_000;
          const sourceSheet = `From Sheet ${sheetIndex + 1} (${sheetConfig.width}×${sheetConfig.height} mm)`;
          const newItem: SavedRemnantItem = {
            id,
            name,
            width: Math.round(remnant.width),
            height: Math.round(remnant.height),
            areaM2,
            sourceSheet,
            createdAt: new Date().toLocaleDateString(),
          };
          // Keep up to 10 most recent remnants
          const updated = [newItem, ...state.savedRemnants.filter((r) => r.name !== name)].slice(0, 10);
          return { savedRemnants: updated };
        }),
      removeSavedRemnant: (id) =>
        set((state) => ({
          savedRemnants: state.savedRemnants.filter((r) => r.id !== id),
        })),
      clearSavedRemnants: () => set({ savedRemnants: [] }),
    }),
    {
      name: 'rapidtool-nest-remnants',
      // How the shop cuts remnants is a fact about the shop, not the job: kept across sessions.
      partialize: (state) => ({ savedRemnants: state.savedRemnants, remnantsOnShear: state.remnantsOnShear }),
    },
  ),
);
