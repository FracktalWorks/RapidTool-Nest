/**
 * useFileSession
 *
 * React hook that wires the File System Access API into a workflow.
 *
 * Ported from RapidTool-Fixture's packages/storage/src/useFileSession.ts —
 * that version is hard-coded to `RapidToolFile`; this one is generic over
 * `TFile` and takes the file-type options `FileAutoSave` needs, so it isn't
 * coupled to any one product's file format or extension.
 *
 * Responsibilities:
 *   - On mount: attempt silent session restore from last IDB handle
 *   - Expose `newFile()` / `openFile()` / `resumeSession()` for UI buttons
 *   - Accept a `getSnapshot` callback → called on every save tick
 *   - Expose `save()` for the Save button: writes now, or, with no file attached,
 *     opens the save picker, so it must be called from a click
 *   - Expose `fileName`, `status`, `lastSavedAt`, `needsPermission` for the UI
 *
 * Fallback where the File System Access API is missing (Firefox, Safari):
 *   session.isSupported === false → offer "Download project" (session.download())
 *   to save, and an ordinary file input that hands the chosen file to
 *   session.loadFromFile() to open one.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { downloadFile } from '@rapidtool/cad-core';
import { FileAutoSave, type FileAutoSaveOptions } from './FileAutoSave';
import type { FileSessionStatus } from './types';

export interface UseFileSessionOptions<TFile> {
  /** File extension, MIME type, and OS-picker description for this file type. */
  fileType: Pick<FileAutoSaveOptions, 'fileExtension' | 'mimeType' | 'description'>;
  /** Parses and checks an opened file — see `FileAutoSaveOptions.parse`. */
  parse: (text: string) => TFile;
  /**
   * Called to get the current project state whenever a save is triggered.
   * Must return a fully serialized, plain-JSON file object.
   */
  getSnapshot: () => TFile;
  /** Suggested file name (without extension) offered in the save picker. */
  suggestedName: () => string;
  /**
   * Called after a file is opened or a session is restored — gives the
   * caller the parsed file data to load into its own state.
   */
  onLoad?: (file: TFile, fileName: string) => void;
}

export interface UseFileSessionResult<TFile> {
  isSupported: boolean;
  status: FileSessionStatus;
  fileName: string | null;
  lastSavedAt: string | null;
  error: string | null;
  /**
   * True when a previous session was found but needs a user gesture to
   * re-grant write permission. Show a "Resume last session" button.
   */
  needsPermission: boolean;
  /** Last file name while waiting for permission (for the resume button label). */
  pendingFileName: string | null;

  /** Create a new project file — shows the system save picker. */
  newFile: () => Promise<void>;
  /** Open an existing project file — shows the system open picker. */
  openFile: () => Promise<void>;
  /** Re-grant permission and restore last session (must be called from a click handler). */
  resumeSession: () => Promise<void>;
  /** Write the current snapshot now; with no file attached, open the save picker first (call from a click). */
  save: () => Promise<void>;
  /** Queue a save (debounced via the auto-save loop). Call on every significant state change. */
  markDirty: () => void;
  /** Firefox fallback: trigger a browser download of the given data. */
  downloadSnapshot: (data: TFile) => void;
  /** Firefox fallback convenience: builds the snapshot via `getSnapshot` and downloads it. */
  download: () => void;
  /**
   * Opens a project file the user picked through an ordinary file input —
   * the open path where the File System Access API is missing. Nothing is
   * kept to save back to: saving stays a download.
   */
  loadFromFile: (file: File) => Promise<void>;
  /** Detach from the current file (new session, clear IDB handle). */
  detach: () => Promise<void>;
}

export function useFileSession<TFile>({
  fileType,
  getSnapshot,
  suggestedName,
  onLoad,
  parse,
}: UseFileSessionOptions<TFile>): UseFileSessionResult<TFile> {
  const isSupported = FileAutoSave.isSupported();

  const [status, setStatus] = useState<FileSessionStatus>('idle');
  const [fileName, setFileName] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsPermission, setNeedsPermission] = useState(false);
  const [pendingFileName, setPendingFileName] = useState<string | null>(null);

  // "Latest value" refs — updated in an effect, not during render
  // (react-hooks/refs forbids writing ref.current in the render body).
  const getSnapshotRef = useRef(getSnapshot);
  const suggestedNameRef = useRef(suggestedName);
  useEffect(() => {
    getSnapshotRef.current = getSnapshot;
    suggestedNameRef.current = suggestedName;
  });

  // Constructed once via a lazy useState initializer, not a ref — same
  // one-time-construction intent, but doesn't touch a ref during render.
  const [autoSave] = useState(
    () =>
      new FileAutoSave<TFile>({
        ...fileType,
        parse,
        onStatusChange: (s, err) => {
          const mapped: FileSessionStatus = s === 'saving' ? 'saving' : s === 'saved' ? 'saved' : s === 'error' ? 'error' : 'idle';
          setStatus(mapped);
          setError(err ?? null);
          if (s === 'saved') setLastSavedAt(new Date().toISOString());
        },
        onFileNameChange: (name) => setFileName(name),
      }),
  );

  // ── Attempt silent restore on mount ───────────────────────────────────────

  // While the last session's file is being read back, no file is attached yet:
  // a Save then must not attach another one under it.
  const restoringRef = useRef(isSupported);

  useEffect(() => {
    if (!isSupported) return;

    void (async () => {
      const result = await autoSave.tryRestore();
      restoringRef.current = false;

      if (result.type === 'restored') {
        setStatus('saved');
        setLastSavedAt(new Date().toISOString());
        onLoad?.(result.data, result.name);
      } else if (result.type === 'needs-permission') {
        setNeedsPermission(true);
        setPendingFileName(result.name);
        setStatus('idle');
      }
      // 'none' → stay idle
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSupported]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const newFile = useCallback(async () => {
    const snapshot = getSnapshotRef.current();
    const name = await autoSave.newFile(snapshot, suggestedNameRef.current());
    if (name) {
      setNeedsPermission(false);
      setStatus('saved');
      setLastSavedAt(new Date().toISOString());
    }
  }, [autoSave]);

  const openFile = useCallback(async () => {
    const result = await autoSave.openFile();
    if (result) {
      setNeedsPermission(false);
      setStatus('saved');
      setLastSavedAt(new Date().toISOString());
      onLoad?.(result.data, result.name);
    }
  }, [autoSave, onLoad]);

  const resumeSession = useCallback(async () => {
    const result = await autoSave.resumeWithPermission();
    if (result) {
      setNeedsPermission(false);
      setPendingFileName(null);
      setStatus('saved');
      setLastSavedAt(new Date().toISOString());
      onLoad?.(result.data, result.name);
    }
  }, [autoSave, onLoad]);

  // With no file attached yet there is nowhere to write: ask where, keeping the current project.
  const save = useCallback(async () => {
    if (!autoSave.currentFileName) {
      if (!restoringRef.current) await newFile();
      return;
    }
    const snapshot = getSnapshotRef.current();
    await autoSave.flush(snapshot);
  }, [autoSave, newFile]);

  const markDirty = useCallback(() => {
    setStatus('unsaved');
    const snapshot = getSnapshotRef.current();
    autoSave.queue(snapshot);
  }, [autoSave]);

  const downloadSnapshot = useCallback(
    (data: TFile) => {
      // Shared with cad-core rather than hand-rolled here — its version
      // also appends the anchor to the DOM before `.click()`, which some
      // browsers (older Safari in particular) require for a programmatic
      // download click to actually fire; this file's own previous inline
      // version skipped that and never hit the case in testing.
      downloadFile(JSON.stringify(data, null, 2), `${suggestedNameRef.current()}${fileType.fileExtension}`, fileType.mimeType);
    },
    [fileType.mimeType, fileType.fileExtension],
  );

  const download = useCallback(() => {
    downloadSnapshot(getSnapshotRef.current());
  }, [downloadSnapshot]);

  const loadFromFile = useCallback(
    async (file: File) => {
      try {
        const data = await autoSave.read(file);
        onLoad?.(data, file.name);
        setFileName(file.name);
        setStatus('idle');
        setError(null);
      } catch (err) {
        setStatus('error');
        setError(`Couldn't open ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [autoSave, onLoad],
  );

  const detach = useCallback(async () => {
    await autoSave.detach();
    setStatus('idle');
    setFileName(null);
    setLastSavedAt(null);
    setError(null);
    setNeedsPermission(false);
    setPendingFileName(null);
  }, [autoSave]);

  return {
    isSupported,
    status,
    fileName,
    lastSavedAt,
    error,
    needsPermission,
    pendingFileName,
    newFile,
    openFile,
    resumeSession,
    save,
    markDirty,
    downloadSnapshot,
    download,
    loadFromFile,
    detach,
  };
}
