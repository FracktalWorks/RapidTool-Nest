/**
 * @rapidtool/storage
 *
 * Client-side persistence for RapidTool-Nest.
 *
 * Strategy: File System Access API (Chrome/Edge/Safari 15.2+).
 *   - Project state is saved to a user-chosen `.rtnest` file on their disk.
 *   - Only the FileSystemFileHandle is kept in IndexedDB — not the state.
 *   - On reload: silent restore if permission is already granted,
 *     one-click resume otherwise.
 *   - Firefox fallback: `downloadSnapshot()` triggers a browser download.
 *
 * What this package does NOT do:
 *   - Know anything about nestStore/sheetStore/geometryCache — the Nest-
 *     specific wiring (building/applying a RapidToolNestFile) lives in
 *     src/hooks/useProjectSession.ts, per this monorepo's own layering rule
 *     (packages/* stay generic; product-domain glue lives in src/).
 *   - Sync to a backend — everything here is local-only.
 */

export type {
  RapidToolNestFile,
  SerializedPart,
  SerializedSheet,
  SerializedPoint,
  FileSessionStatus,
  FileSessionState,
} from './types';
export { RAPIDTOOL_NEST_FILE_VERSION, RAPIDTOOL_NEST_FILE_EXTENSION, RAPIDTOOL_NEST_MIME_TYPE } from './types';
export { MAX_PROJECT_INSTANCES, parseProjectFile } from './parseProjectFile';

export { FileAutoSave } from './FileAutoSave';
export type { FileAutoSaveOptions, SaveStatus } from './FileAutoSave';

export { useFileSession } from './useFileSession';
export type { UseFileSessionOptions, UseFileSessionResult } from './useFileSession';

export { UndoRedoManager } from './UndoRedoManager';
export type { UndoRedoConfig } from './UndoRedoManager';
