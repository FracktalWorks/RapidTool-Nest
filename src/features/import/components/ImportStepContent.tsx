/**
 * Step 1 — Import Parts. DXF upload -> @rapidtool/nest-core's parseDXF (in a
 * worker, `readDxfInWorker`) -> geometryCache + nestStore (Invariant 2, root CLAUDE.md).
 * Phase B.4: Supports DXF layer inspection, per-layer role overrides, and live re-parse.
 * Everything here is listed per uploaded file, never per extracted part.
 *
 * Every handler reads all its files first and changes the stores only after
 * the last one, in one synchronous step, so Cancel (which stops the whole
 * batch) leaves everything as it was. A file stopped at the time limit is
 * left out of an upload with an error naming it; in a re-read, it stops the
 * re-read, since a re-read replaces every file's parts at once.
 */
import { useCallback, useRef } from 'react';
import { Upload, Trash2, Sparkles, Box, Loader2 } from 'lucide-react';
import { Button } from '@rapidtool/cad-ui';
import type { DxfLayerInfo, DxfLengthUnit, DxfUnits } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { useSheetStore, stockSheetSize, type SheetState } from '@/stores/sheetStore';
import {
  dxfFileCache,
  dxfLayerInfoCache,
  useLayerOverridesStore,
  useImportMessagesStore,
  useDxfReadingStore,
  registerActiveDxfReadCancel,
  cancelActiveDxfRead,
  currentLayerChoices,
  type LayerChoices,
} from '@/stores/dxfFileCache';
import { buildReimportedNestResult } from '@/utils/buildReimportedNestResult';
import { ImportedFileRow } from './ImportedFileRow';
import { LayerMappingCard } from './LayerMappingCard';
import { SAMPLE_SHEET_METAL_FIXTURES, type SampleFixture } from '../sampleFixtures';
import { ingestParsedParts, type PartEntry } from '../utils/ingestParsedParts';
import { mergeLayerInfo } from '../utils/mergeLayerInfo';
import { matchReparsedParts, reparseScale, type PreviousPart } from '../utils/matchReparsedParts';
import { useRemoveImportedFile } from '../hooks/useRemoveImportedFile';
import { useImportedFiles } from '../hooks/useImportedFiles';
import { createDxfReader, DXF_READ_TIME_LIMIT_MS, type DxfReader, type DxfReadOutcome } from '../worker/readDxfInWorker';
import { MAX_PROJECT_INSTANCES } from '@rapidtool/storage';

/**
 * No cap on file COUNT per batch — the browser's own file picker has none
 * either, and `handleFiles`' per-file `await file.text()` loop already
 * yields to the browser between files, keeping a large batch responsive
 * without needing one. The per-file size check below still guards against
 * a single malformed/huge file.
 *
 * 50MB, not 5MB: this path also re-imports this app's own nest-sheet
 * exports (tests/unit/sourceLayerRoundtrip.test.ts), which routinely exceed 5MB
 * once holes/tabs/common-cut lines are in verbose ASCII R12 DXF.
 */
const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

const copiesTrimmedWarning = (trimmed: number) =>
  `Nest takes up to ${MAX_PROJECT_INSTANCES.toLocaleString('en-US')} copies in a job: ${trimmed.toLocaleString('en-US')} were left off, and the last parts added are at a lower quantity (some at 0). Remove parts or lower quantities before adding more.`;

interface ExportedSheetFile {
  fileName: string;
  size?: { width: number; height: number };
  physicalSize?: { width: number; height: number };
  entries: PartEntry[];
}

/**
 * When a fresh project is opened from this app's own nest-sheet export(s)
 * alone, the sheet size and layout they were cut with — so continuing
 * straight to Review/Export gives back the exact exported sheet. `undefined`
 * when the sheets disagree on size. An export that also carries the physical
 * stock size (`RTK_SHEET_BOUNDARY_PHYSICAL`) restores that stock, so its
 * leftover shows as a remnant. Exports written before `RTK_SHEET_BOUNDARY`
 * existed carry no size; their cut sheet was the auto-tightened one, i.e.
 * the contents' extent plus the border margin.
 */
function exportedSheetSize(sheets: ExportedSheetFile[]): Partial<SheetState> | undefined {
  const sized = sheets.filter((s) => s.size);
  if (sized.length === sheets.length) {
    const keys = new Set(sized.map((s) => `${s.size!.width}x${s.size!.height}`));
    if (keys.size !== 1) return undefined;
    // Largest stock across the batch, so a mix of old cropped and new exports doesn't depend on file order.
    const stocks = sized.map((s) => stockSheetSize(s.size!, s.physicalSize));
    return { stockMode: 'sheet', width: Math.max(...stocks.map((s) => s.width)), height: Math.max(...stocks.map((s) => s.height)) };
  }
  if (sized.length > 0) return undefined;
  let maxX = 0;
  let maxY = 0;
  for (const s of sheets) for (const e of s.entries) for (const p of e.outline) {
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const { borderGap } = useSheetStore.getState();
  return { stockMode: 'sheet', width: Math.ceil(maxX + borderGap), height: Math.ceil(maxY + borderGap) };
}

/** nest-sheet-1, nest-sheet-2, … nest-sheet-10 — the sheet order the exports were written in. */
function sortSheetFiles<T extends { fileName: string }>(sheets: T[]): T[] {
  return [...sheets].sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true }));
}

/** A nest-sheet export is one finished layout: its parts nest together as one rigid block (src/utils/rigidGroups.ts). */
function markRigidGroup(entries: PartEntry[], fileName: string) {
  for (const e of entries) e.meta.groupId = fileName;
}

const timeLimitMessage = (fileName: string, consequence: string) =>
  `${fileName}: reading stopped after ${Math.round(DXF_READ_TIME_LIMIT_MS / 1000)} s, so ${consequence}. The drawing is too complex to read in time.`;

/**
 * Starts a batch read that the Cancel button (and Reset, New project, opening
 * a project) can stop. `onCancel` runs inside that stop, before whatever
 * stopped it goes on, so a Reset isn't undone by it afterwards.
 */
function beginDxfRead(onCancel?: () => void): { reader: DxfReader; show: (fileName: string, index: number, count: number) => void; end: () => void } {
  const reader = createDxfReader();
  const { setReading } = useDxfReadingStore.getState();
  registerActiveDxfReadCancel(() => {
    reader.cancel();
    onCancel?.();
  });
  return {
    reader,
    show: (fileName, index, count) => setReading({ fileName, index, count }),
    end: () => {
      reader.close();
      registerActiveDxfReadCancel(null);
      setReading(null);
    },
  };
}

export function ImportStepContent() {
  const parts = useNestStore((s) => s.parts);
  const addParts = useNestStore((s) => s.addParts);
  const resetStore = useNestStore((s) => s.reset);

  const setDetectedLayers = useLayerOverridesStore((s) => s.setDetectedLayers);
  const resetOverrides = useLayerOverridesStore((s) => s.resetOverrides);
  const fileUnits = useLayerOverridesStore((s) => s.fileUnits);
  const setFileUnits = useLayerOverridesStore((s) => s.setFileUnits);

  // Not local useState — AppHeader's Reset/New-file actions need to clear
  // this from outside this component tree (see useImportMessagesStore's own
  // comment for the bug this fixes).
  const errors = useImportMessagesStore((s) => s.errors);
  const setErrors = useImportMessagesStore((s) => s.setErrors);
  const warnings = useImportMessagesStore((s) => s.warnings);
  const setWarnings = useImportMessagesStore((s) => s.setWarnings);
  const reading = useDxfReadingStore((s) => s.reading);
  const isImporting = reading !== null;
  const inputRef = useRef<HTMLInputElement>(null);
  const removeFile = useRemoveImportedFile();

  const handleFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0 || useDxfReadingStore.getState().reading) return;
      const files = Array.from(fileList);
      const { overrides } = useLayerOverridesStore.getState();

      const newErrors: string[] = [];
      const newWarnings: string[] = [];
      const allEntries: PartEntry[] = [];
      const exportedSheets: ExportedSheetFile[] = [];
      const readFileNames = new Set<string>();
      const readContents = new Map<string, string>();
      const readLayers = new Map<string, DxfLayerInfo[]>();
      const readUnits: Record<string, DxfUnits> = {};
      let everyFileIsAnExport = true;

      const { reader, show, end } = beginDxfRead();
      try {
        for (const [index, file] of files.entries()) {
          show(file.name, index, files.length);
          if (file.size > MAX_FILE_SIZE_BYTES) {
            newErrors.push(`${file.name}: exceeds ${MAX_FILE_SIZE_BYTES / (1024 * 1024)}MB limit`);
            everyFileIsAnExport = false;
            continue;
          }
          let contents: string;
          try {
            contents = await file.text();
          } catch (err) {
            newErrors.push(err instanceof Error ? err.message : String(err));
            everyFileIsAnExport = false;
            continue;
          }
          // parseDXF throws before returning `layers` (e.g. "no closed part
          // outlines found"), so a failed read scans the layers on its own and
          // the file still shows up in the Layer Mapping card.
          const outcome = await reader.read({ contents, fileName: file.name, overrides, layersOnError: true });
          if (outcome.status === 'cancelled') return;
          if (outcome.status === 'timed-out') {
            newErrors.push(timeLimitMessage(file.name, 'it was not imported'));
            everyFileIsAnExport = false;
            continue;
          }
          readContents.set(file.name, contents);
          readFileNames.add(file.name);
          if (outcome.status === 'failed') {
            newErrors.push(outcome.message);
            if (outcome.layers) readLayers.set(file.name, outcome.layers);
            everyFileIsAnExport = false;
            continue;
          }

          const { parts: extractedParts, warnings: fileWarnings, layers, isReimportedNestSheet, reimportedSheetSize, reimportedPhysicalSheetSize, units } = outcome.parsed;
          readLayers.set(file.name, layers);
          readUnits[file.name] = units;
          const { errors: fileErrors, warnings: classifiedWarnings, entries } = ingestParsedParts(file.name, extractedParts, fileWarnings);
          if (isReimportedNestSheet) markRigidGroup(entries, file.name);
          newErrors.push(...fileErrors);
          newWarnings.push(...classifiedWarnings);
          allEntries.push(...entries);
          if (isReimportedNestSheet && entries.length > 0) {
            exportedSheets.push({ fileName: file.name, size: reimportedSheetSize, physicalSize: reimportedPhysicalSheetSize, entries });
          } else {
            everyFileIsAnExport = false;
          }
        }
      } finally {
        end();
        if (inputRef.current) inputRef.current.value = '';
      }

      useLayerOverridesStore.getState().clearUnitChoices(files.map((f) => f.name));
      for (const [name, contents] of readContents) dxfFileCache.set(name, contents);
      for (const [name, layers] of readLayers) dxfLayerInfoCache.set(name, layers);

      // Re-uploading a file replaces it — the file is the unit, so its old
      // parts must not linger alongside the new ones under the same name.
      const { parts: existingParts, removePart } = useNestStore.getState();
      for (const p of existingParts) if (readFileNames.has(p.sourceFileName)) removePart(p.id);

      // Read after the awaits (and the replacement above), so a batch that landed meanwhile counts.
      const startedEmpty = useNestStore.getState().parts.length === 0;
      const sheetPatch = startedEmpty && everyFileIsAnExport && exportedSheets.length > 0 && newErrors.length === 0
        ? exportedSheetSize(exportedSheets)
        : undefined;

      if (sheetPatch) useSheetStore.getState().updateSheet(sheetPatch);
      const trimmed = allEntries.length > 0 ? addParts(allEntries) : 0;
      if (trimmed > 0) newWarnings.push(copiesTrimmedWarning(trimmed));
      if (sheetPatch && trimmed === 0) {
        // After `updateSheet` and `addParts` — both null `result`.
        const ordered = sortSheetFiles(exportedSheets);
        useNestStore.getState().setResult(buildReimportedNestResult(ordered.map((s) => s.entries)));
      }

      setFileUnits(readUnits);
      setDetectedLayers(mergeLayerInfo(dxfLayerInfoCache));
      setErrors(newErrors);
      setWarnings(newWarnings);
    },
    [addParts, setDetectedLayers, setErrors, setFileUnits, setWarnings],
  );

  /**
   * `before`: the layer and unit choices from before the change this re-read
   * applies, put back if it is cancelled or stopped, so the Layer Mapping
   * card and file list don't show a choice the parts weren't read with.
   */
  const reparseAllFiles = useCallback(async (before?: LayerChoices) => {
    const restoreChoices = () => {
      if (before) useLayerOverridesStore.getState().restoreLayerChoices(before);
    };
    if (dxfFileCache.size === 0) return;
    if (useDxfReadingStore.getState().reading) {
      restoreChoices();
      return;
    }

    // Live store read, not a closure-captured hook value: `LayerMappingCard`
    // calls this via a `setTimeout(() => onReparse(), 0)` indirection (to let
    // its own state-setting call land first), which means the `onReparse`
    // reference it invokes was captured at ITS last render — i.e. from
    // *before* the very store update that triggered this call. Reading the
    // store directly here is what actually guarantees this reparse sees the
    // change that triggered it, independent of how many renders have or
    // haven't happened yet.
    const { overrides: currentOverrides, unitChoices } = useLayerOverridesStore.getState();
    const files = [...dxfFileCache.entries()];
    const outcomes: { fileName: string; outcome: Extract<DxfReadOutcome, { status: 'parsed' | 'failed' }> }[] = [];
    const { reader, show, end } = beginDxfRead(restoreChoices);
    try {
      for (const [index, [fileName, contents]] of files.entries()) {
        show(fileName, index, files.length);
        const outcome = await reader.read({ contents, fileName, overrides: currentOverrides, options: { units: unitChoices[fileName] } });
        if (outcome.status === 'cancelled') return;
        if (outcome.status === 'timed-out') {
          restoreChoices();
          setErrors([timeLimitMessage(fileName, 'no file was re-read and the parts are as they were')]);
          return;
        }
        outcomes.push({ fileName, outcome });
      }
    } finally {
      end();
    }

    const newErrors: string[] = [];
    const newWarnings: string[] = [];
    const allEntries: PartEntry[] = [];

    // After the reads, so edits made while they ran are kept, and before
    // `resetStore`, which clears geometryCache: the outlines are how each
    // part is found again after the re-parse.
    const previousParts = new Map<string, PreviousPart[]>();
    for (const p of useNestStore.getState().parts) {
      const outline = geometryCache.get(p.id);
      if (!outline) continue;
      const list = previousParts.get(p.sourceFileName) ?? [];
      list.push({ outline, quantity: p.quantity, rotationAllowed: p.rotationAllowed });
      previousParts.set(p.sourceFileName, list);
    }
    const previousUnits = useLayerOverridesStore.getState().fileUnits;

    resetStore();

    const exportedSheets: { fileName: string; entries: PartEntry[] }[] = [];
    const readUnits: Record<string, DxfUnits> = {};
    let everyFileIsAnExport = true;

    for (const { fileName, outcome } of outcomes) {
      // Removed while the files were being read.
      if (!dxfFileCache.has(fileName)) continue;
      if (outcome.status === 'failed') {
        newErrors.push(outcome.message);
        everyFileIsAnExport = false;
        continue;
      }
      const { parts: extractedParts, warnings: fileWarnings, isReimportedNestSheet, units } = outcome.parsed;
      readUnits[fileName] = units;
      const scale = reparseScale(previousUnits[fileName]?.unit, units.unit);
      // An unknown scale matches nothing: every part back at the default beats a guess.
      const kept = scale === null ? [] : matchReparsedParts(previousParts.get(fileName) ?? [], extractedParts.map((p) => p.outline), scale);
      const { errors: fileErrors, warnings: classifiedWarnings, entries } = ingestParsedParts(
        fileName,
        extractedParts,
        fileWarnings,
        (_, i) => kept[i],
      );
      if (isReimportedNestSheet) markRigidGroup(entries, fileName);
      if (isReimportedNestSheet && entries.length > 0) exportedSheets.push({ fileName, entries });
      else everyFileIsAnExport = false;
      newErrors.push(...fileErrors);
      newWarnings.push(...classifiedWarnings);
      allEntries.push(...entries);
    }

    const trimmed = addParts(allEntries);
    if (trimmed > 0) newWarnings.push(copiesTrimmedWarning(trimmed));
    // Same convenience `handleFiles` offers: a project made only of exported
    // nest sheets keeps their exact layout through a re-parse instead of
    // dropping back to "needs nesting".
    if (everyFileIsAnExport && exportedSheets.length > 0 && newErrors.length === 0 && trimmed === 0) {
      useNestStore.getState().setResult(buildReimportedNestResult(sortSheetFiles(exportedSheets).map((s) => s.entries)));
    }
    // Layer detection itself doesn't depend on `overrides` (see
    // `dxfLayerInfoCache`'s own comment), so the cache built up across
    // earlier imports is still valid here — no need to re-run
    // `inspectDXFLayers` just because the role overrides changed.
    setFileUnits(readUnits);
    setDetectedLayers(mergeLayerInfo(dxfLayerInfoCache));
    setErrors(newErrors);
    setWarnings(newWarnings);
  }, [resetStore, addParts, setDetectedLayers, setErrors, setFileUnits, setWarnings]);

  // Re-reads every file, not just this one: the same path "Apply Layer
  // Rules" takes, which keeps quantities and rotations and pairs every
  // geometryCache write with its store entry.
  const handleChooseUnits = useCallback(
    (fileName: string, unit: DxfLengthUnit) => {
      const before = currentLayerChoices();
      useLayerOverridesStore.getState().chooseUnits(fileName, unit);
      void reparseAllFiles(before);
    },
    [reparseAllFiles],
  );

  const handleClearAll = () => {
    cancelActiveDxfRead();
    resetStore();
    dxfFileCache.clear();
    dxfLayerInfoCache.clear();
    resetOverrides();
    setErrors([]);
    setWarnings([]);
  };

  const handleLoadFixtures = async (fixtures: SampleFixture[]) => {
    if (useDxfReadingStore.getState().reading) return;
    const outcomes: { file: SampleFixture; outcome: DxfReadOutcome }[] = [];
    const { reader, show, end } = beginDxfRead();
    try {
      for (const [index, file] of fixtures.entries()) {
        show(file.name, index, fixtures.length);
        // Auto rules, not the ones in force now: the commit below resets the
        // rules to Auto, so parts read under any other rules wouldn't match the card.
        const outcome = await reader.read({ contents: file.content, fileName: file.name, overrides: {} });
        if (outcome.status === 'cancelled') return;
        outcomes.push({ file, outcome });
      }
    } finally {
      end();
    }

    const newErrors: string[] = [];
    const newWarnings: string[] = [];
    const allEntries: PartEntry[] = [];

    // A Quick-Load always starts from a clean workspace — otherwise anything
    // already uploaded or quick-loaded earlier this session lingers in
    // dxfFileCache (never cleared by this function before) and "Apply Layer
    // Rules" silently re-parses that stale leftover alongside the new set.
    resetStore();
    dxfFileCache.clear();
    dxfLayerInfoCache.clear();
    resetOverrides();

    const readUnits: Record<string, DxfUnits> = {};
    for (const { file, outcome } of outcomes) {
      if (outcome.status === 'timed-out') {
        newErrors.push(timeLimitMessage(file.name, 'it was not imported'));
        continue;
      }
      dxfFileCache.set(file.name, file.content);
      if (outcome.status !== 'parsed') {
        if (outcome.status === 'failed') newErrors.push(outcome.message);
        continue;
      }
      const { parts: extractedParts, warnings: fileWarnings, layers, units } = outcome.parsed;
      dxfLayerInfoCache.set(file.name, layers);
      readUnits[file.name] = units;
      const { errors: fileErrors, warnings: classifiedWarnings, entries } = ingestParsedParts(file.name, extractedParts, fileWarnings);
      newErrors.push(...fileErrors);
      newWarnings.push(...classifiedWarnings);
      allEntries.push(...entries);
    }

    const trimmed = addParts(allEntries);
    if (trimmed > 0) newWarnings.push(copiesTrimmedWarning(trimmed));
    setFileUnits(readUnits);
    setDetectedLayers(mergeLayerInfo(dxfLayerInfoCache));
    setErrors(newErrors);
    setWarnings(newWarnings);
  };

  const { files } = useImportedFiles();

  return (
    <div className="p-4 space-y-3">
      <label className="flex flex-col items-center gap-2 border-2 border-dashed border-border rounded-lg p-6 text-center text-sm text-muted-foreground cursor-pointer hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <Upload className="w-6 h-6 text-muted-foreground" />
        <span className="font-medium text-foreground text-xs">
          {isImporting ? 'Reading…' : 'Click or drop DXF file(s)'}
        </span>
        <span className="text-[11px] text-muted-foreground">Auto-extracts profiles, holes, and bend lines</span>
        <input
          ref={inputRef}
          type="file"
          accept=".dxf"
          multiple
          className="hidden"
          disabled={isImporting}
          onChange={(e) => handleFiles(e.target.files)}
        />
      </label>

      {reading && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-border bg-card/60 px-2.5 py-1.5 text-xs">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          <span className="min-w-0 flex-1 truncate text-foreground" title={reading.fileName}>
            Reading {reading.fileName}…{reading.count > 1 ? ` (${reading.index + 1} of ${reading.count})` : ''}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={cancelActiveDxfRead} className="h-6 px-1.5 text-[11px]">
            Cancel
          </Button>
        </div>
      )}

      {/* Sample Fixtures Quick-Load */}
      <div className="rounded-lg border border-border/70 bg-card/60 p-3 space-y-2">
        <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
          Quick-Load Sample DXF Fixtures
        </span>
        <div className="flex flex-col gap-1.5 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isImporting}
            onClick={() => void handleLoadFixtures(SAMPLE_SHEET_METAL_FIXTURES)}
            className="w-full text-xs justify-start h-8 px-2.5 gap-2 border-border hover:bg-secondary cursor-pointer"
            title="Load Top Plate (25 holes, 4 bends) + 4 Z-Frame brackets from /fixtures"
          >
            <Box className="h-3.5 w-3.5 text-primary shrink-0" />
            <div className="flex-1 text-left truncate">
              <span className="font-medium text-foreground">Industrial Sheet Metal</span>
              <span className="text-[10px] text-muted-foreground ml-1">(5 Parts: Plate + 4 Brackets)</span>
            </div>
          </Button>
        </div>
      </div>

      {/* Layer Classification Card */}
      <LayerMappingCard onReparse={reparseAllFiles} isReparsing={isImporting} />

      {errors.length > 0 && (
        <ul className="space-y-1">
          {errors.map((message) => (
            <li key={message} className="text-xs text-destructive">
              {message}
            </li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
          {warnings.map((message) => (
            <li key={message} className="text-xs text-amber-700 dark:text-amber-400">
              {message}
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
        <span>
          {files.length} file{files.length === 1 ? '' : 's'} · {parts.length} part{parts.length === 1 ? '' : 's'}
        </span>
        {files.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClearAll}
            className="h-6 px-1.5 text-[11px] text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="w-3 h-3 mr-1" />
            Clear all
          </Button>
        )}
      </div>

      {files.length > 0 && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
          {files.map((file) => (
            <ImportedFileRow
              key={file.fileName}
              fileName={file.fileName}
              parts={file.parts}
              units={fileUnits[file.fileName]}
              onRemove={removeFile}
              onChooseUnits={handleChooseUnits}
              disabled={isImporting}
            />
          ))}
        </div>
      )}
    </div>
  );
}
