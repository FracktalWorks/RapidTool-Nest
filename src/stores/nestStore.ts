/**
 * nestStore — imported parts (metadata only, see geometryCache.ts for
 * Invariant 2), quantities, rotation settings, and the current NestResult.
 */
import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { BendLine, NestResult, NestStopReason, Polygon } from '@rapidtool/nest-core';
import { geometryCache } from './geometryCache';
import { holesCache } from './holesCache';
import { bendLinesCache } from './bendLinesCache';
import { MAX_PROJECT_INSTANCES } from '@rapidtool/storage';

export interface PartMeta {
  id: string;
  sourceFileName: string;
  bbox: { width: number; height: number };
  quantity: number;
  rotationAllowed: number[] | 'free';
  /** Set on every part read from one nest-sheet export (the file name): the file nests as one rigid block — see src/utils/rigidGroups.ts. */
  groupId?: string;
}

interface NestState {
  parts: PartMeta[];
  result: NestResult | null;
  /** `result` is a first pass's layout so far (shown while it runs, or kept on Stop): the pass hadn't ended, so the parts missing from it aren't known not to fit. */
  resultUnfinished: boolean;
  /**
   * True for the duration of any real (non-preview) `nestBLF` worker run,
   * from whichever of `useNest()`'s several independent call sites (Nest
   * step, Review step's re-nest) started it — global, not per-instance
   * React state, since `Viewport2D`'s own preview pass needs to pause for
   * ALL of them, not just a run it happened to start itself.
   */
  isNesting: boolean;
  /** The "Fast Nest" checkbox: forces `nestBLF` for every full nest run, from any button (src/utils/nestRouting.ts). */
  fastNest: boolean;
  /** How the last full run that finished ended, and how long it took; `null` while one runs, or after Stop. */
  runFinish: { reason: NestStopReason; seconds: number } | null;
}

interface NestActions {
  addPart: (meta: PartMeta, outline: Polygon, holes?: Polygon[], bendLines?: BendLine[]) => void;
  /**
   * Same per-entry cache pairing as `addPart` (Invariant 2, root CLAUDE.md), batched into one `set()` so importing a whole file batch costs one Zustand commit instead of one per part.
   * Quantities are trimmed so the job stays within `MAX_PROJECT_INSTANCES` (a saved project over it couldn't be opened again); returns the copies trimmed, 0 normally.
   */
  addParts: (entries: { meta: PartMeta; outline: Polygon; holes?: Polygon[]; bendLines?: BendLine[] }[]) => number;
  removePart: (id: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setRotationAllowed: (id: string, rotationAllowed: number[] | 'free') => void;
  setAllQuantities: (quantity: number) => void;
  setAllRotationAllowed: (rotationAllowed: number[] | 'free') => void;
  setResult: (result: NestResult | null, unfinished?: boolean) => void;
  setIsNesting: (isNesting: boolean) => void;
  setFastNest: (fastNest: boolean) => void;
  setRunFinish: (runFinish: NestState['runFinish']) => void;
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
  resultUnfinished: false,
  isNesting: false,
  fastNest: false,
  runFinish: null,
};

// Non-reactive, module-level — mirrors the geometryCache pattern (Invariant
// 2, root CLAUDE.md): a cancel handle isn't serializable store data, just a
// live reference to whichever `useNest()` instance currently owns the
// active worker run. Lets ANY instance's Cancel control stop a run a
// DIFFERENT instance started (e.g. Viewport2D's "Run Nest" banner or
// Review's "Re-Nest", not just the Nest step's own Cancel button) — a run
// started outside the Nest step previously had no way to be cancelled at all.
let activeNestCancel: (() => void) | null = null;

export function registerActiveNestCancel(cancel: (() => void) | null) {
  activeNestCancel = cancel;
}

export function cancelActiveNestRun() {
  activeNestCancel?.();
}

const totalCopies = (parts: PartMeta[]) => parts.reduce((sum, p) => sum + p.quantity, 0);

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
            const room = Math.max(0, MAX_PROJECT_INSTANCES - totalCopies(state.parts));
            state.parts.push(meta.quantity <= room ? meta : { ...meta, quantity: room });
            state.result = null; // any part change invalidates the last nest result
            state.resultUnfinished = false;
          }),

        addParts: (entries) => {
          let trimmed = 0;
          set((state) => {
            let room = Math.max(0, MAX_PROJECT_INSTANCES - totalCopies(state.parts));
            for (const { meta, outline, holes, bendLines } of entries) {
              geometryCache.set(meta.id, outline);
              if (holes && holes.length > 0) holesCache.set(meta.id, holes);
              if (bendLines && bendLines.length > 0) bendLinesCache.set(meta.id, bendLines);
              const quantity = Math.min(meta.quantity, room);
              trimmed += meta.quantity - quantity;
              room -= quantity;
              state.parts.push(quantity === meta.quantity ? meta : { ...meta, quantity });
            }
            state.result = null;
            state.resultUnfinished = false;
          });
          return trimmed;
        },

        removePart: (id) =>
          set((state) => {
            geometryCache.delete(id);
            holesCache.delete(id);
            bendLinesCache.delete(id);
            state.parts = state.parts.filter((p) => p.id !== id);
            state.result = null;
            state.resultUnfinished = false;
          }),

        setQuantity: (id, quantity) =>
          set((state) => {
            const part = state.parts.find((p) => p.id === id);
            if (!part) return;
            const others = totalCopies(state.parts) - part.quantity;
            part.quantity = Math.min(Math.max(0, Math.round(quantity) || 0), Math.max(0, MAX_PROJECT_INSTANCES - others));
            state.result = null;
            state.resultUnfinished = false;
          }),

        setRotationAllowed: (id, rotationAllowed) =>
          set((state) => {
            const part = state.parts.find((p) => p.id === id);
            if (part) part.rotationAllowed = rotationAllowed;
            state.result = null;
            state.resultUnfinished = false;
          }),

        setAllQuantities: (quantity) =>
          set((state) => {
            const q = Math.min(Math.max(0, Math.round(quantity) || 0), Math.floor(MAX_PROJECT_INSTANCES / Math.max(1, state.parts.length)));
            for (const part of state.parts) {
              part.quantity = q;
            }
            state.result = null;
            state.resultUnfinished = false;
          }),

        setAllRotationAllowed: (rotationAllowed) =>
          set((state) => {
            for (const part of state.parts) {
              part.rotationAllowed = rotationAllowed;
            }
            state.result = null;
            state.resultUnfinished = false;
          }),

        setResult: (result, unfinished = false) =>
          set((state) => {
            state.result = result;
            state.resultUnfinished = result !== null && unfinished;
            // The finish message describes the run that produced the layout; any new layout replaces it.
            state.runFinish = null;
          }),

        setIsNesting: (isNesting) =>
          set((state) => {
            state.isNesting = isNesting;
          }),

        setFastNest: (fastNest) =>
          set((state) => {
            state.fastNest = fastNest;
          }),

        setRunFinish: (runFinish) =>
          set((state) => {
            state.runFinish = runFinish;
          }),

        restoreParts: (parts) =>
          set((state) => {
            state.parts = parts;
            state.result = null;
            state.resultUnfinished = false;
          }),

        reset: () =>
          set((state) => {
            geometryCache.clear();
            holesCache.clear();
            bendLinesCache.clear();
            state.parts = [];
            state.result = null;
            state.resultUnfinished = false;
          }),
      })),
    ),
    { name: 'nestStore' },
  ),
);
