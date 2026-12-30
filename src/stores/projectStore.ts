/**
 * The project's name: shown and renamed in the header, saved in the project
 * file (`projectName`) and used to name exported files. Not in undo history:
 * a rename is not an edit of the layout. '' means the project has no name yet.
 */
import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';

export const MAX_PROJECT_NAME_LENGTH = 100;

interface ProjectState {
  name: string;
  setName: (name: string) => void;
}

export const useProjectStore = create<ProjectState>()(
  devtools(
    immer((set) => ({
      name: '',
      setName: (name) =>
        set((state) => {
          // By code point, so a cap never splits an emoji in two.
          state.name = Array.from(name.trim()).slice(0, MAX_PROJECT_NAME_LENGTH).join('');
        }),
    })),
    { name: 'projectStore' },
  ),
);
