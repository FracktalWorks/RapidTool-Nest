/**
 * nestStore — imported parts (metadata only, see geometryCache.ts for
 * Invariant 2), quantities, rotation settings, and the current NestResult.
 */
import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { NestResult, Point, Polygon } from '@rapidtool/nest-core';
import { geometryCache } from './geometryCache';
import { holesCache } from './holesCache';
import { bendLinesCache } from './bendLinesCache';

export interface PartMeta {
  id: string;
  sourceFileName: string;
  bbox: { width: number; height: number };
  quantity: number;
  rotationAllowed: number[] | 'free';
}

interface NestState {
  parts: PartMeta[];
  result: NestResult | null;
}

interface NestActions {
  addPart: (meta: PartMeta, outline: Polygon, holes?: Polygon[], bendLines?: { start: Point; end: Point }[]) => void;
  /** Same per-entry cache pairing as `addPart` (Invariant 2, root CLAUDE.md), batched into one `set()` so importing a whole file batch costs one Zustand commit instead of one per part. */
  addParts: (entries: { meta: PartMeta; outline: Polygon; holes?: Polygon[]; bendLines?: { start: Point; end: Point }[] }[]) => void;
  removePart: (id: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setRotationAllowed: (id: string, rotationAllowed: number[] | 'free') => void;
  setAllQuantities: (quantity: number) => void;
  setAllRotationAllowed: (rotationAllowed: number[] | 'free') => void;
  setResult: (result: NestResult | null) => void;
  /**
   * Bulk-replace all part metadata — for undo/redo and project-file load
   * (src/hooks/useProjectSession.ts). Metadata only, same as every other
   * action here: the caller must separately clear/repopulate geometryCache
   * with the matching outlines (Invariant 2, root CLAUDE.md) — this action
   * doesn't touch it, since a bulk restore's outlines come from the
   * snapshot/file being restored, not from a single new part.
   */
  restoreParts: (parts: PartMeta[]) => void;
  reset: () => void;
}

const initialState: NestState = {
  parts: [],
  result: null,
};

export const useNestStore = create<NestState & NestActions>()(
  devtools(
    subscribeWithSelector(
      immer((set) => ({
        ...initialState,

        addPart: (meta, outline, holes, bendLines) =>
          set((state) => {
            geometryCache.set(meta.id, outline);
            if (holes && holes.length > 0) holesCache.set(meta.id, holes);
            if (bendLines && bendLines.length > 0) bendLinesCache.set(meta.id, bendLines);
            state.parts.push(meta);
            state.result = null; // any part change invalidates the last nest result
          }),

        addParts: (entries) =>
          set((state) => {
            for (const { meta, outline, holes, bendLines } of entries) {
              geometryCache.set(meta.id, outline);
              if (holes && holes.length > 0) holesCache.set(meta.id, holes);
              if (bendLines && bendLines.length > 0) bendLinesCache.set(meta.id, bendLines);
              state.parts.push(meta);
            }
            state.result = null;
          }),

        removePart: (id) =>
          set((state) => {
            geometryCache.delete(id);
            holesCache.delete(id);
            bendLinesCache.delete(id);
            state.parts = state.parts.filter((p) => p.id !== id);
            state.result = null;
          }),

        setQuantity: (id, quantity) =>
          set((state) => {
            const part = state.parts.find((p) => p.id === id);
            if (part) part.quantity = quantity;
            state.result = null;
          }),

        setRotationAllowed: (id, rotationAllowed) =>
          set((state) => {
            const part = state.parts.find((p) => p.id === id);
            if (part) part.rotationAllowed = rotationAllowed;
            state.result = null;
          }),

        setAllQuantities: (quantity) =>
          set((state) => {
            const q = Math.max(0, Math.round(quantity));
            for (const part of state.parts) {
              part.quantity = q;
            }
            state.result = null;
          }),

        setAllRotationAllowed: (rotationAllowed) =>
          set((state) => {
            for (const part of state.parts) {
              part.rotationAllowed = rotationAllowed;
            }
            state.result = null;
          }),

        setResult: (result) =>
          set((state) => {
            state.result = result;
          }),

        restoreParts: (parts) =>
          set((state) => {
            state.parts = parts;
            state.result = null;
          }),

        reset: () =>
          set((state) => {
            geometryCache.clear();
            holesCache.clear();
            bendLinesCache.clear();
            state.parts = [];
            state.result = null;
          }),
      })),
    ),
    { name: 'nestStore' },
  ),
);
