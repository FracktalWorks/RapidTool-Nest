/**
 * inspectStore — lightweight UI inspection state for hovering and selecting
 * parts across the 2D Viewport, legend, and review sidebar.
 */
import { create } from 'zustand';

interface InspectState {
  hoveredPartId: string | null;
  selectedPartId: string | null;
  setHoveredPartId: (id: string | null) => void;
  setSelectedPartId: (id: string | null) => void;
  clear: () => void;
}

export const useInspectStore = create<InspectState>((set) => ({
  hoveredPartId: null,
  selectedPartId: null,
  setHoveredPartId: (id) => set({ hoveredPartId: id }),
  setSelectedPartId: (id) =>
    set((state) => ({ selectedPartId: state.selectedPartId === id ? null : id })),
  clear: () => set({ hoveredPartId: null, selectedPartId: null }),
}));
