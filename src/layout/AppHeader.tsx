/**
 * AppHeader — logo, session controls (Reset/Undo/Redo), project file
 * controls (New/Open/Save via useProjectSession's File System Access API
 * wrapper), and the theme toggle. Matches Fixture's actual WorkflowShell
 * header layout (RapidTool-Fixture/src/layout/WorkflowShell.tsx) — the one
 * sibling product where these are real, wired features, not stub buttons
 * (SoftJaws' equivalent Undo/Redo buttons are permanently disabled; it has
 * no Save/Open UI at all).
 *
 * Deliberately not copied from Fixture: 3D view-orientation preset icons
 * (no 3D scene in this app) and a Help/tutorial button (no tutorial content
 * exists yet — a dead button would be worse than no button).
 *
 * "New" deliberately clears the current project before opening the save
 * picker, unlike Fixture's literal implementation (which saves the
 * *current* state under a newly chosen file name, more like "Save As") —
 * a FolderPlus icon reads as "blank project" to a user regardless of what
 * the underlying file-picker call technically does.
 */
import { useRef } from 'react';
import { Download, FolderOpen, FolderPlus, Redo2, RotateCcw, Save, Undo2 } from 'lucide-react';
import { RAPIDTOOL_NEST_FILE_EXTENSION } from '@rapidtool/storage';
import { Button, useWorkflowStore } from '@rapidtool/cad-ui';
import { RapidToolLogo } from '@/components/RapidToolLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { dxfFileCache, dxfLayerInfoCache, useLayerOverridesStore, useImportMessagesStore, cancelActiveDxfRead } from '@/stores/dxfFileCache';
import { useProjectSession } from '@/hooks/useProjectSession';
import { useProjectStore } from '@/stores/projectStore';
import { ProjectNameField } from './ProjectNameField';

const iconButtonClass = 'h-8 w-8 text-muted-foreground';

export function AppHeader() {
  const { undo, redo, canUndo, canRedo, fileSession, clearHistoryAndFile } = useProjectSession();
  const projectInputRef = useRef<HTMLInputElement>(null);

  const handleReset = async () => {
    if (!window.confirm('Reset the current session? This clears all imported parts, quantities, and sheet settings.')) {
      return;
    }
    // First: autosave writes the moment a change is marked, so clearing the stores
    // with the file still attached would overwrite the saved project with an empty one.
    await fileSession.detach();
    cancelActiveDxfRead();
    useNestStore.getState().reset();
    useSheetStore.getState().resetSheet();
    useRemnantStore.getState().clearSavedRemnants();
    useProjectStore.getState().setName('');
    useWorkflowStore.getState().reset();
    // dxfFileCache/layer overrides aren't owned by any of the stores above —
    // dxfFileCache accumulates every file ever uploaded, keyed by filename,
    // independent of nestStore.parts: without this,
    // "Apply Layer Rules" after a confirmed Reset silently resurrects every
    // part that reset was supposed to clear. dxfLayerInfoCache mirrors
    // dxfFileCache 1:1 (see its own comment) and needs the same treatment.
    dxfFileCache.clear();
    dxfLayerInfoCache.clear();
    useLayerOverridesStore.getState().resetOverrides();
    // Same bug class, one more casualty: the Import step's error/warning
    // banner is driven by this store specifically so Reset can reach it —
    // local component state would leave "0 imported parts" sitting next to
    // the previous import's stale warning text (see that store's own
    // comment).
    useImportMessagesStore.getState().clearMessages();
    await clearHistoryAndFile();
  };

  const handleNewFile = async () => {
    if (!window.confirm('Start a new project? This clears all imported parts and sheet settings.')) {
      return;
    }
    await fileSession.detach();
    cancelActiveDxfRead();
    useNestStore.getState().reset();
    useSheetStore.getState().resetSheet();
    useRemnantStore.getState().clearSavedRemnants();
    useProjectStore.getState().setName('');
    useWorkflowStore.getState().reset();
    dxfFileCache.clear();
    dxfLayerInfoCache.clear();
    useLayerOverridesStore.getState().resetOverrides();
    useImportMessagesStore.getState().clearMessages();
    await clearHistoryAndFile();
    await fileSession.newFile();
  };

  // Only meaningful once a file is actually attached — "unsaved changes"
  // is a confusing thing to show when there's no file to be out of sync with.
  const statusLabel = !fileSession.fileName
    ? null
    : fileSession.status === 'saving'
      ? 'Saving…'
      : fileSession.status === 'saved'
        ? 'Saved'
        : fileSession.status === 'unsaved'
          ? 'Unsaved changes'
          : fileSession.status === 'error'
            ? 'Save failed'
            : null;

  return (
    <div className="flex items-center justify-between w-full px-4 h-full">
      <div className="flex items-center gap-1">
        <RapidToolLogo size="sm" />
        <div className="w-px h-6 bg-border mx-2" />
        <Button variant="ghost" size="icon" onClick={handleReset} aria-label="Reset session" title="Reset session" className={iconButtonClass}>
          <RotateCcw className="w-4 h-4" />
        </Button>
        <div className="w-px h-6 bg-border mx-2" />
        <Button variant="ghost" size="icon" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo" className={iconButtonClass}>
          <Undo2 className="w-4 h-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo" className={iconButtonClass}>
          <Redo2 className="w-4 h-4" />
        </Button>
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        {fileSession.needsPermission ? (
          <Button variant="outline" size="sm" onClick={fileSession.resumeSession} className="gap-1.5">
            <FolderOpen className="w-3.5 h-3.5" />
            Resume {fileSession.pendingFileName}
          </Button>
        ) : fileSession.isSupported ? (
          <>
            <Button variant="ghost" size="icon" onClick={handleNewFile} aria-label="New project" title="New project" className={iconButtonClass}>
              <FolderPlus className="w-4 h-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={fileSession.openFile} aria-label="Open project" title="Open project" className={iconButtonClass}>
              <FolderOpen className="w-4 h-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={fileSession.save} aria-label="Save project" title="Save project" className={iconButtonClass}>
              <Save className="w-4 h-4" />
            </Button>
            <ProjectNameField />
            {fileSession.fileName && <span className="text-xs text-muted-foreground min-w-0 truncate max-w-40">{fileSession.fileName}</span>}
            {statusLabel && (
              <span className={`text-xs ${fileSession.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{statusLabel}</span>
            )}
            {/* A save picker that failed with no file attached has no status label to show it. */}
            {!fileSession.fileName && fileSession.status === 'error' && fileSession.error && (
              <span className="text-xs text-destructive min-w-0 truncate max-w-60" title={fileSession.error}>
                {fileSession.error}
              </span>
            )}
          </>
        ) : (
          // Without the File System Access API (Firefox, Safari) a project is
          // saved as a download and opened through an ordinary file input.
          <>
            <input
              ref={projectInputRef}
              type="file"
              accept={RAPIDTOOL_NEST_FILE_EXTENSION}
              aria-label="Project file to open"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void fileSession.loadFromFile(file);
              }}
            />
            <Button variant="outline" size="sm" onClick={() => projectInputRef.current?.click()} className="gap-1.5">
              <FolderOpen className="w-3.5 h-3.5" />
              Open project
            </Button>
            <Button variant="outline" size="sm" onClick={fileSession.download} className="gap-1.5">
              <Download className="w-3.5 h-3.5" />
              Download project
            </Button>
            <ProjectNameField />
            {fileSession.fileName && <span className="text-xs text-muted-foreground min-w-0 truncate max-w-40">{fileSession.fileName}</span>}
            {fileSession.status === 'error' && fileSession.error && (
              <span className="text-xs text-destructive min-w-0 truncate max-w-60" title={fileSession.error}>
                {fileSession.error}
              </span>
            )}
          </>
        )}
      </div>

      <ThemeToggle />
    </div>
  );
}
