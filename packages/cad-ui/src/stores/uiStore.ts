/**
 * UI Store
 * 
 * Manages UI preferences and panel states.
 * Persisted to localStorage.
 */

import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { ThemeMode } from './types';

export interface UIState {
  /** Theme preference */
  theme: ThemeMode;
  
  /** Panel visibility */
  panels: {
    leftSidebar: boolean;
    rightSidebar: boolean;
    bottomPanel: boolean;
  };
  
  /** Debug options */
  debug: {
    showStats: boolean;
    showDebugInfo: boolean;
    logEvents: boolean;
  };
}

export interface UIActions {
  /** Set theme */
  setTheme: (theme: ThemeMode) => void;
  
  /** Toggle panel */
  togglePanel: (panel: keyof UIState['panels']) => void;
  
  /** Set panel visibility */
  setPanel: (panel: keyof UIState['panels'], visible: boolean) => void;
  
  /** Toggle debug option */
  toggleDebugOption: (option: keyof UIState['debug']) => void;
  
  /** Reset to defaults */
  reset: () => void;
}

export type UIStore = UIState & UIActions;

const INITIAL_STATE: UIState = {
  theme: 'system',
  panels: {
    leftSidebar: true,
    rightSidebar: true,
    bottomPanel: false,
  },
  debug: {
    showStats: false,
    showDebugInfo: false,
    logEvents: false,
  },
};

export const useUIStore = create<UIStore>()(
  devtools(
    persist(
      immer((set) => ({
        ...INITIAL_STATE,

        setTheme: (theme) => {
          set((state) => {
            state.theme = theme;
          });
        },

        togglePanel: (panel) => {
          set((state) => {
            state.panels[panel] = !state.panels[panel];
          });
        },

        setPanel: (panel, visible) => {
          set((state) => {
            state.panels[panel] = visible;
          });
        },

        toggleDebugOption: (option) => {
          set((state) => {
            state.debug[option] = !state.debug[option];
          });
        },

        reset: () => {
          set(INITIAL_STATE);
        },
      })),
      { name: 'cad-ui-preferences' }
    ),
    { name: 'cad-ui' }
  )
);

// Selectors
export const selectTheme = (state: UIStore) => state.theme;
export const selectPanels = (state: UIStore) => state.panels;
export const selectDebug = (state: UIStore) => state.debug;
