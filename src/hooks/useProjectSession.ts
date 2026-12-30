/**
 * useProjectSession — Nest-specific glue between @rapidtool/storage's
 * generic UndoRedoManager/useFileSession and this app's own stores
 * (nestStore, sheetStore, geometryCache). Per src/CLAUDE.md's layer rule:
 * the generic mechanism lives in packages/storage, the product-domain
 * wiring (what a "snapshot" actually contains, how to apply one back) lives
 * here.
 *
 * One combined snapshot (parts metadata + their outlines + sheet config)
 * backs both undo/redo and the saved project file — the same "whole
 * project document" concept either way, just one kept in memory and one
 * written to disk.
 *
 * Debounced (500ms) history recording is driven by a Zustand subscription
 * on nestStore.parts / sheetStore's whole state, rather than instrumenting
 * every call site that mutates them (NumberInput fires onChange per
 * keystroke; per-call-site recording would flood the undo stack one entry
 * per digit typed). `result` changes are deliberately excluded — a nest
 * run doesn't belong in undo history, and nestStore already re-derives
 * `result: null` on every parts/sheet mutation, restored or not.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UndoRedoManager,
  parseProjectFile,
  useFileSession,
  RAPIDTOOL_NEST_FILE_EXTENSION,
  RAPIDTOOL_NEST_FILE_VERSION,
  RAPIDTOOL_NEST_MIME_TYPE,
} from '@rapidtool/storage';
import type { RapidToolNestFile, SerializedPoint } from '@rapidtool/storage';
import type { BendDirection, DxfLayerInfo } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import type { PartMeta } from '@/stores/nestStore';
import { useSheetStore, stockSheetSize, DEFAULT_SHEET } from '@/stores/sheetStore';
import type { SheetState } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { dxfFileCache, dxfLayerInfoCache, useLayerOverridesStore, useImportMessagesStore, useDxfReadingStore, cancelActiveDxfRead } from '@/stores/dxfFileCache';
import type { LayerChoices } from '@/stores/dxfFileCache';
import { mergeLayerInfo } from '@/features/import/utils/mergeLayerInfo';
import { useProjectStore } from '@/stores/projectStore';
import { fileNameStem } from '@/utils/fileNameStem';

/** What every project file was named before names could be edited (#1327): a placeholder, not a name anyone chose. */
const OLD_DEFAULT_PROJECT_NAME = 'Nest Project';

const HISTORY_DEBOUNCE_MS = 500;

interface Snapshot {
  parts: PartMeta[];
  outlines: Record<string, SerializedPoint[]>;
  /** Only present for parts that actually have holes — mirrors holesCache's own sparse Map. */
  holes: Record<string, SerializedPoint[][]>;
  /** Only present for parts that actually have bend lines — mirrors bendLinesCache's own sparse Map. */
  bendLines: Record<string, { start: SerializedPoint; end: SerializedPoint; direction?: BendDirection }[]>;
  sheet: SheetState;
  /**
   * The uploaded files and how the parts above were read from them: layer
   * rules, units. An undo puts these back with the parts, so the Layer Mapping
   * card shows the rules the parts were read with and a later re-read uses
   * them. Holds the cached strings, not copies. Not written to project files:
   * those hold millimetres and no source DXF.
   */
  files: [string, string][];
  layerInfo: [string, DxfLayerInfo[]][];
  reading: Omit<LayerChoices, 'detectedLayers'>;
}

function currentSheetState(): SheetState {
  const { stockMode, stripWidth, stripLength, width, height, spacing, borderGap, sheetCount, bendClearance } = useSheetStore.getState();
  return { stockMode, stripWidth, stripLength, width, height, spacing, borderGap, sheetCount, bendClearance };
}

function takeSnapshot(): Snapshot {
  const parts = useNestStore.getState().parts;
  const outlines: Record<string, SerializedPoint[]> = {};
  const holes: Record<string, SerializedPoint[][]> = {};
  const bendLines: Record<string, { start: SerializedPoint; end: SerializedPoint; direction?: BendDirection }[]> = {};
  for (const part of parts) {
    outlines[part.id] = geometryCache.get(part.id) ?? [];
    const partHoles = holesCache.get(part.id);
    if (partHoles && partHoles.length > 0) holes[part.id] = partHoles;
    const partBendLines = bendLinesCache.get(part.id);
    if (partBendLines && partBendLines.length > 0) bendLines[part.id] = partBendLines;
  }
  const { overrides, fileUnits, unitChoices } = useLayerOverridesStore.getState();
  return {
    parts,
    outlines,
    holes,
    bendLines,
    sheet: currentSheetState(),
    files: [...dxfFileCache],
    layerInfo: [...dxfLayerInfoCache],
    reading: { overrides, fileUnits, unitChoices },
  };
}

/** Applies a snapshot into nestStore/sheetStore/geometryCache/holesCache/bendLinesCache and the uploaded-file caches — the one place both undo/redo and file-load restore through. */
function restoreSnapshot(snapshot: Snapshot): void {
  geometryCache.clear();
  holesCache.clear();
  bendLinesCache.clear();
  for (const part of snapshot.parts) {
    geometryCache.set(part.id, snapshot.outlines[part.id] ?? []);
    const partHoles = snapshot.holes[part.id];
    if (partHoles && partHoles.length > 0) holesCache.set(part.id, partHoles);
    const partBendLines = snapshot.bendLines[part.id];
    if (partBendLines && partBendLines.length > 0) bendLinesCache.set(part.id, partBendLines);
  }
  useNestStore.getState().restoreParts(snapshot.parts);
  useSheetStore.getState().updateSheet(snapshot.sheet);
  // The Import step lists files from `dxfFileCache` and Apply Layer Rules
  // re-reads it: an undone import must leave it, and the files an undone
  // Clear all replaced must come back.
  dxfFileCache.clear();
  for (const [name, contents] of snapshot.files) dxfFileCache.set(name, contents);
  dxfLayerInfoCache.clear();
  for (const [name, layers] of snapshot.layerInfo) dxfLayerInfoCache.set(name, layers);
  useLayerOverridesStore.getState().restoreLayerChoices({ ...snapshot.reading, detectedLayers: mergeLayerInfo(dxfLayerInfoCache) });
}

function snapshotToFile(snapshot: Snapshot, projectName: string): RapidToolNestFile {
  return {
    version: RAPIDTOOL_NEST_FILE_VERSION,
    savedAt: new Date().toISOString(),
    projectName,
    sheet: snapshot.sheet,
    parts: snapshot.parts.map((part) => ({
      id: part.id,
      sourceFileName: part.sourceFileName,
      outline: snapshot.outlines[part.id] ?? [],
      holes: snapshot.holes[part.id],
      bendLines: snapshot.bendLines[part.id],
      bbox: part.bbox,
      quantity: part.quantity,
      rotationAllowed: part.rotationAllowed,
      ...(part.groupId ? { groupId: part.groupId } : {}),
    })),
  };
}

function fileToSnapshot(file: RapidToolNestFile): Snapshot {
  const parts: PartMeta[] = [];
  const outlines: Record<string, SerializedPoint[]> = {};
  const holes: Record<string, SerializedPoint[][]> = {};
  const bendLines: Record<string, { start: SerializedPoint; end: SerializedPoint; direction?: BendDirection }[]> = {};
  for (const part of file.parts) {
    parts.push({
      id: part.id,
      sourceFileName: part.sourceFileName,
      bbox: part.bbox,
      quantity: part.quantity,
      rotationAllowed: part.rotationAllowed,
      ...(part.groupId ? { groupId: part.groupId } : {}),
    });
    outlines[part.id] = part.outline;
    if (part.holes && part.holes.length > 0) holes[part.id] = part.holes;
    if (part.bendLines && part.bendLines.length > 0) bendLines[part.id] = part.bendLines;
  }
  const { preTightenSize, stockMode, stripWidth, stripLength, ...sheet } = file.sheet;
  const stock = {
    stockMode: stockMode ?? 'sheet',
    stripWidth: stripWidth ?? DEFAULT_SHEET.stripWidth,
    stripLength: stripLength ?? null,
  };
  return {
    parts,
    outlines,
    holes,
    bendLines,
    sheet: { ...stock, ...sheet, ...stockSheetSize(sheet, preTightenSize) },
    files: [],
    layerInfo: [],
    reading: { overrides: {}, fileUnits: {}, unitChoices: {} },
  };
}

export function useProjectSession() {
  // Constructed once via a lazy useState initializer, not a ref — same
  // one-time-construction intent, but doesn't touch a ref during render
  // (react-hooks/refs forbids that).
  const [history] = useState(() => {
    const manager = new UndoRedoManager<Snapshot>({ maxStates: 50 });
    manager.reset(takeSnapshot());
    return manager;
  });

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  // Off while a DXF batch is being read: it commits on top of whatever the
  // session holds when it ends, so an undo in the meantime would be lost.
  const reading = useDxfReadingStore((s) => s.reading !== null);
  const refreshFlags = useCallback(() => {
    setCanUndo(history.canUndo);
    setCanRedo(history.canRedo);
  }, [history]);

  // Guards the history-push subscription against firing on a restore we
  // triggered ourselves (undo/redo/file-load) — those must not create a new
  // history entry, or undo would immediately re-push what it just popped.
  const isRestoringRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelPendingRecord = () => {
    clearTimeout(debounceRef.current);
    debounceRef.current = undefined;
  };

  const fileSession = useFileSession<RapidToolNestFile>({
    fileType: {
      fileExtension: RAPIDTOOL_NEST_FILE_EXTENSION,
      mimeType: RAPIDTOOL_NEST_MIME_TYPE,
      description: 'RapidTool Nest Project File',
    },
    parse: parseProjectFile,
    getSnapshot: () => snapshotToFile(takeSnapshot(), useProjectStore.getState().name),
    suggestedName: () => fileNameStem(useProjectStore.getState().name) || 'nest-project',
    onLoad: (file) => {
      // Built first: a file of the wrong shape throws here, before the flag
      // is set or anything is restored — a flag left set would stop undo
      // history and autosave for the rest of the session.
      const snapshot = fileToSnapshot(file);
      cancelActiveDxfRead();
      isRestoringRef.current = true;
      try {
        restoreSnapshot(snapshot);
        useProjectStore.getState().setName(file.projectName === OLD_DEFAULT_PROJECT_NAME ? '' : file.projectName);
      } finally {
        isRestoringRef.current = false;
      }
      // A project file carries no DXF, so the restore above emptied the
      // uploaded files and layer rules; the Import step's messages are about
      // those files, so they go too. Not inside restoreSnapshot: undoing an
      // unrelated quantity or sheet edit must keep a warning that's still accurate.
      useImportMessagesStore.getState().clearMessages();
      cancelPendingRecord();
      history.reset(takeSnapshot());
      refreshFlags();
    },
  });
  const fileSessionRef = useRef(fileSession);
  useEffect(() => {
    fileSessionRef.current = fileSession;
  });

  useEffect(() => {
    const record = () => {
      // A read sets the layer rules or units it reads with before its parts
      // land: a snapshot now would pair those with the parts from before.
      if (useDxfReadingStore.getState().reading) {
        debounceRef.current = setTimeout(record, HISTORY_DEBOUNCE_MS);
        return;
      }
      debounceRef.current = undefined;
      history.push(takeSnapshot());
      refreshFlags();
    };
    const onDocumentChanged = () => {
      if (isRestoringRef.current) return;
      fileSessionRef.current.markDirty();
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(record, HISTORY_DEBOUNCE_MS);
    };

    const unsubParts = useNestStore.subscribe((state) => state.parts, onDocumentChanged);
    const unsubSheet = useSheetStore.subscribe(onDocumentChanged);
    // A rename is saved with the file but isn't an undo step.
    const unsubName = useProjectStore.subscribe((state, previous) => {
      if (state.name !== previous.name && !isRestoringRef.current) fileSessionRef.current.markDirty();
    });

    return () => {
      unsubParts();
      unsubSheet();
      unsubName();
      clearTimeout(debounceRef.current);
    };
  }, [history, refreshFlags]);

  // An undo or redo pressed before an edit's record landed records the edit
  // first: otherwise the undo skips it, and the late record wipes the redo steps.
  const recordPending = useCallback(() => {
    if (debounceRef.current === undefined) return;
    cancelPendingRecord();
    history.push(takeSnapshot());
  }, [history]);

  const undo = useCallback(() => {
    if (useDxfReadingStore.getState().reading) return;
    recordPending();
    const snapshot = history.undo();
    if (snapshot) {
      isRestoringRef.current = true;
      restoreSnapshot(snapshot);
      isRestoringRef.current = false;
      fileSessionRef.current.markDirty();
    }
    refreshFlags();
  }, [history, refreshFlags, recordPending]);

  const redo = useCallback(() => {
    if (useDxfReadingStore.getState().reading) return;
    recordPending();
    const snapshot = history.redo();
    if (snapshot) {
      isRestoringRef.current = true;
      restoreSnapshot(snapshot);
      isRestoringRef.current = false;
      fileSessionRef.current.markDirty();
    }
    refreshFlags();
  }, [history, refreshFlags, recordPending]);

  /** Clears undo history and detaches the open file, for a full session Reset. Callers detach before clearing the stores too: autosave writes as soon as a change is marked. */
  const clearHistoryAndFile = useCallback(async () => {
    cancelPendingRecord();
    history.clear();
    history.reset(takeSnapshot());
    refreshFlags();
    await fileSessionRef.current.detach();
  }, [history, refreshFlags]);

  return { undo, redo, canUndo: canUndo && !reading, canRedo: canRedo && !reading, fileSession, clearHistoryAndFile };
}
