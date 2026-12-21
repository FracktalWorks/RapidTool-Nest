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
import type { BendDirection, DxfLengthUnit } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import type { PartMeta } from '@/stores/nestStore';
import { useSheetStore, stockSheetSize, DEFAULT_SHEET } from '@/stores/sheetStore';
import type { SheetState } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { dxfFileCache, dxfLayerInfoCache, useLayerOverridesStore, useImportMessagesStore, useDxfReadingStore, cancelActiveDxfRead } from '@/stores/dxfFileCache';
import { mergeLayerInfo } from '@/features/import/utils/mergeLayerInfo';

const HISTORY_DEBOUNCE_MS = 500;

interface Snapshot {
  parts: PartMeta[];
  outlines: Record<string, SerializedPoint[]>;
  /** Only present for parts that actually have holes — mirrors holesCache's own sparse Map. */
  holes: Record<string, SerializedPoint[][]>;
  /** Only present for parts that actually have bend lines — mirrors bendLinesCache's own sparse Map. */
  bendLines: Record<string, { start: SerializedPoint; end: SerializedPoint; direction?: BendDirection }[]>;
  sheet: SheetState;
  /** Units chosen for files that don't state theirs — what the outlines above were scaled by. Not written to project files: those hold millimetres and no source DXF. */
  unitChoices: Record<string, DxfLengthUnit>;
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
  return { parts, outlines, holes, bendLines, sheet: currentSheetState(), unitChoices: { ...useLayerOverridesStore.getState().unitChoices } };
}

/** Applies a snapshot into nestStore/sheetStore/geometryCache/holesCache/bendLinesCache — the one place both undo/redo and file-load restore through. */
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
  useLayerOverridesStore.getState().restoreUnitChoices(snapshot.unitChoices);
  // The Import step lists uploaded files from `dxfFileCache` and "Apply Layer
  // Rules" re-parses it — a file whose parts this restore removed (undoing
  // its import) must leave both, or it lingers and its parts come back.
  const restoredFiles = new Set(snapshot.parts.map((p) => p.sourceFileName));
  let pruned = false;
  for (const name of [...dxfFileCache.keys()]) {
    if (restoredFiles.has(name)) continue;
    dxfFileCache.delete(name);
    dxfLayerInfoCache.delete(name);
    pruned = true;
  }
  if (pruned) useLayerOverridesStore.getState().setDetectedLayers(mergeLayerInfo(dxfLayerInfoCache));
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
  return { parts, outlines, holes, bendLines, sheet: { ...stock, ...sheet, ...stockSheetSize(sheet, preTightenSize) }, unitChoices: {} };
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

  const fileSession = useFileSession<RapidToolNestFile>({
    fileType: {
      fileExtension: RAPIDTOOL_NEST_FILE_EXTENSION,
      mimeType: RAPIDTOOL_NEST_MIME_TYPE,
      description: 'RapidTool Nest Project File',
    },
    parse: parseProjectFile,
    getSnapshot: () => snapshotToFile(takeSnapshot(), 'Nest Project'),
    suggestedName: () => 'nest-project',
    onLoad: (file) => {
      // Built first: a file of the wrong shape throws here, before the flag
      // is set or anything is restored — a flag left set would stop undo
      // history and autosave for the rest of the session.
      const snapshot = fileToSnapshot(file);
      cancelActiveDxfRead();
      isRestoringRef.current = true;
      try {
        restoreSnapshot(snapshot);
      } finally {
        isRestoringRef.current = false;
      }
      // A saved project file doesn't carry raw DXF content or import
      // warnings (restoreSnapshot's own doc comment: parts/outlines/holes/
      // bendLines/sheet only) — so without this, opening a different
      // project left whatever the Import step was showing before (stale
      // warnings, a now-irrelevant dxfFileCache/layer-override state) on
      // screen, same bug class AppHeader.tsx's Reset/New-file actions
      // already guard against for exactly this reason. Deliberately not
      // inside restoreSnapshot itself — undo/redo also calls that, and
      // undoing an unrelated quantity/sheet edit should not wipe an
      // import warning that's still accurate.
      dxfFileCache.clear();
      dxfLayerInfoCache.clear();
      useLayerOverridesStore.getState().resetOverrides();
      useImportMessagesStore.getState().clearMessages();
      history.reset(takeSnapshot());
      refreshFlags();
    },
  });
  const fileSessionRef = useRef(fileSession);
  useEffect(() => {
    fileSessionRef.current = fileSession;
  });

  useEffect(() => {
    const onDocumentChanged = () => {
      if (isRestoringRef.current) return;
      fileSessionRef.current.markDirty();
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        history.push(takeSnapshot());
        refreshFlags();
      }, HISTORY_DEBOUNCE_MS);
    };

    const unsubParts = useNestStore.subscribe((state) => state.parts, onDocumentChanged);
    const unsubSheet = useSheetStore.subscribe(onDocumentChanged);

    return () => {
      unsubParts();
      unsubSheet();
      clearTimeout(debounceRef.current);
    };
  }, [history, refreshFlags]);

  const undo = useCallback(() => {
    if (useDxfReadingStore.getState().reading) return;
    const snapshot = history.undo();
    if (snapshot) {
      isRestoringRef.current = true;
      restoreSnapshot(snapshot);
      isRestoringRef.current = false;
      fileSessionRef.current.markDirty();
    }
    refreshFlags();
  }, [history, refreshFlags]);

  const redo = useCallback(() => {
    if (useDxfReadingStore.getState().reading) return;
    const snapshot = history.redo();
    if (snapshot) {
      isRestoringRef.current = true;
      restoreSnapshot(snapshot);
      isRestoringRef.current = false;
      fileSessionRef.current.markDirty();
    }
    refreshFlags();
  }, [history, refreshFlags]);

  /** Clears undo history and detaches the open file — for a full session Reset, so it can't silently overwrite a saved file with an empty project on the next autosave tick. */
  const clearHistoryAndFile = useCallback(async () => {
    history.clear();
    history.reset(takeSnapshot());
    refreshFlags();
    await fileSessionRef.current.detach();
  }, [history, refreshFlags]);

  return { undo, redo, canUndo: canUndo && !reading, canRedo: canRedo && !reading, fileSession, clearHistoryAndFile };
}
