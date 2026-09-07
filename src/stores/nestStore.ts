/**
 * nestStore — imported parts (metadata only, see geometryCache.ts for
 * Invariant 2), quantities, rotation settings, and the current NestResult.
 */
import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { NestResult } from '@rapidtool/nest-core';
import { geometryCache } from './geometryCache';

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
  addPart: (meta: PartMeta, outline: import('@rapidtool/nest-core').Polygon) => void;
  removePart: (id: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setRotationAllowed: (id: string, rotationAllowed: number[] | 'free') => void;
  setResult: (result: NestResult | null) => void;
  reset: () => void;
}

const initialState: NestState = {
  parts: [],
  result: null,
};

export const useNestStore = create<NestState & NestActions>()(
  devtools(
    immer((set) => ({
      ...initialState,

      addPart: (meta, outline) =>
        set((state) => {
          geometryCache.set(meta.id, outline);
          state.parts.push(meta);
          state.result = null; // any part change invalidates the last nest result
        }),

      removePart: (id) =>
        set((state) => {
          geometryCache.delete(id);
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

      setResult: (result) =>
        set((state) => {
          state.result = result;
        }),

      reset: () =>
        set((state) => {
          geometryCache.clear();
          state.parts = [];
          state.result = null;
        }),
    })),
    { name: 'nestStore' },
  ),
);
