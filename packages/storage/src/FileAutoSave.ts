/**
 * FileAutoSave
 *
 * Manages writing a project file to the user's local filesystem using the
 * File System Access API (Chrome 86+, Edge 86+, Safari 15.2+).
 *
 * Ported from RapidTool-Fixture's packages/storage/src/FileAutoSave.ts —
 * that version hard-codes `RapidToolFile`; this one is generic over `TFile`
 * so it isn't coupled to any one product's file format. Same algorithm,
 * same IndexedDB-handle-only persistence, same Firefox-fallback contract.
 *
 * Responsibilities:
 *   1. Show the system save-file picker (once per session).
 *   2. Write the serialized project to disk silently on every auto-save tick.
 *   3. Persist the FileSystemFileHandle across page reloads via IndexedDB
 *      so the user only has to pick the file once.
 *   4. On next visit, re-request write permission with a single click (no
 *      picker re-shown) and restore the last file.
 *
 * What this does NOT do:
 *   - Store project state in IndexedDB — only the file handle lives there.
 *   - Communicate with any backend — all storage is local.
 *   - Block the UI — every disk write is fire-and-forget from the call site.
 *
 * Firefox fallback: FSA not supported → callers fall back to manual download.
 *   Check `FileAutoSave.isSupported()` before instantiating.
 */

// ─── IDB handle store ─────────────────────────────────────────────────────────

const IDB_NAME = 'rapidtool-nest-session';
const IDB_VERSION = 1;
const IDB_STORE = 'file-handles';
const HANDLE_KEY = 'last-file-handle';

function openHandleDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function persistHandle(handle: FileSystemFileHandle): Promise<void> {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const req = tx.objectStore(IDB_STORE).put(handle, HANDLE_KEY);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function loadPersistedHandle(): Promise<FileSystemFileHandle | null> {
  try {
    const db = await openHandleDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemFileHandle) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function clearPersistedHandle(): Promise<void> {
  try {
    const db = await openHandleDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).delete(HANDLE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Best-effort
  }
}

// ─── FileAutoSave ─────────────────────────────────────────────────────────────

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface FileAutoSaveOptions<TFile = unknown> {
  /** File extension, including the leading dot (e.g. ".rtnest"). */
  fileExtension: string;
  /** MIME type used for the save/open picker and the download fallback. */
  mimeType: string;
  /** Human-readable file-type description shown in the OS picker. */
  description: string;
  /** Auto-save interval in milliseconds. Default: 30 000 (30s). */
  intervalMs?: number;
  onStatusChange?: (status: SaveStatus, error?: string) => void;
  onFileNameChange?: (name: string | null) => void;
  /**
   * Turns a file's text into project data, throwing an `Error` that says what's
   * wrong when it can't. Runs before a file is attached for auto-save, so a
   * refused file is never written over. Required: an opened file can come from
   * anyone, so it is always checked.
   */
  parse: (text: string) => TFile;
  /** Larger files are refused before they're read. Default: 100 MB. */
  maxFileBytes?: number;
}

export class FileAutoSave<TFile> {
  private handle: FileSystemFileHandle | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private pendingData: TFile | null = null;
  private status: SaveStatus = 'idle';
  private options: Required<Pick<FileAutoSaveOptions<TFile>, 'fileExtension' | 'mimeType' | 'description' | 'intervalMs' | 'parse' | 'maxFileBytes'>> &
    Pick<FileAutoSaveOptions<TFile>, 'onStatusChange' | 'onFileNameChange'>;

  constructor(opts: FileAutoSaveOptions<TFile>) {
    this.options = {
      fileExtension: opts.fileExtension,
      mimeType: opts.mimeType,
      description: opts.description,
      intervalMs: opts.intervalMs ?? 30_000,
      onStatusChange: opts.onStatusChange,
      onFileNameChange: opts.onFileNameChange,
      parse: opts.parse,
      maxFileBytes: opts.maxFileBytes ?? 100 * 1024 * 1024,
    };
  }

  /** Reads and parses a project file with this instance's `parse` and size limit. */
  async read(file: File): Promise<TFile> {
    if (file.size > this.options.maxFileBytes) throw new Error(`It's larger than ${Math.round(this.options.maxFileBytes / (1024 * 1024))} MB`);
    return this.options.parse(await file.text());
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /** True when the File System Access API is available in this browser. */
  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'showSaveFilePicker' in window;
  }

  /**
   * Show the system file picker and create a new project file.
   * Returns the chosen file name, or null if the user cancelled.
   */
  async newFile(initialData: TFile, suggestedName: string): Promise<string | null> {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: `${suggestedName}${this.options.fileExtension}`,
        types: [
          {
            description: this.options.description,
            accept: { [this.options.mimeType]: [this.options.fileExtension] },
          },
        ],
      });

      this.handle = handle;
      await persistHandle(handle);
      await this._writeToDisk(initialData);
      this._startLoop();
      this._emitFileName(handle.name);
      return handle.name;
    } catch (err) {
      // AbortError = user cancelled — not an error
      if (err instanceof Error && err.name === 'AbortError') return null;
      this._setStatus('error', `Couldn't open the project: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * Show the system file picker to open an existing project file.
   * Returns the parsed file, or null if the user cancelled or parse failed.
   */
  async openFile(): Promise<{ data: TFile; name: string } | null> {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [
          {
            description: this.options.description,
            accept: { [this.options.mimeType]: [this.options.fileExtension] },
          },
        ],
        multiple: false,
      });

      const data = await this.read(await handle.getFile());

      this.handle = handle;
      await persistHandle(handle);
      this._startLoop();
      this._emitFileName(handle.name);
      return { data, name: handle.name };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return null;
      this._setStatus('error', String(err));
      return null;
    }
  }

  /**
   * Try to restore the last file handle from IDB.
   * If permission is already granted → returns the file data silently.
   * If permission needs a user gesture → returns the handle so the caller can
   *   show a "Resume last session" button that calls `resumeWithPermission()`.
   */
  async tryRestore(): Promise<
    | { type: 'restored'; data: TFile; name: string }
    | { type: 'needs-permission'; name: string }
    | { type: 'none' }
  > {
    const handle = await loadPersistedHandle();
    if (!handle) return { type: 'none' };

    try {
      const perm = await handle.queryPermission({ mode: 'readwrite' });

      if (perm === 'granted') {
        const data = await this.read(await handle.getFile());
        this.handle = handle;
        this._startLoop();
        this._emitFileName(handle.name);
        return { type: 'restored', data, name: handle.name };
      }

      if (perm === 'prompt') {
        return { type: 'needs-permission', name: handle.name };
      }

      // 'denied' — clear stale handle
      await clearPersistedHandle();
      return { type: 'none' };
    } catch {
      await clearPersistedHandle();
      return { type: 'none' };
    }
  }

  /**
   * Called after the user clicks "Resume last session" — requests permission
   * and reads the file. Must be called from a user-gesture handler.
   */
  async resumeWithPermission(): Promise<{ data: TFile; name: string } | null> {
    const handle = await loadPersistedHandle();
    if (!handle) return null;

    try {
      const perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') return null;

      const data = await this.read(await handle.getFile());
      this.handle = handle;
      this._startLoop();
      this._emitFileName(handle.name);
      return { data, name: handle.name };
    } catch {
      return null;
    }
  }

  /**
   * Queue new data for the next auto-save tick.
   * Also triggers an immediate write so no changes are lost on quick close.
   */
  queue(data: TFile): void {
    this.pendingData = data;
    void this._flushIfPending();
  }

  /** Force an immediate save. Useful before navigating away. */
  async flush(data: TFile): Promise<void> {
    this.pendingData = data;
    await this._flushIfPending();
  }

  /** Detach from the current file and clear the persisted handle. */
  async detach(): Promise<void> {
    this._stopLoop();
    this.handle = null;
    this.pendingData = null;
    this._setStatus('idle');
    this._emitFileName(null);
    await clearPersistedHandle();
  }

  get currentFileName(): string | null {
    return this.handle?.name ?? null;
  }

  get currentStatus(): SaveStatus {
    return this.status;
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private _startLoop(): void {
    this._stopLoop();
    this.intervalId = setInterval(() => {
      void this._flushIfPending();
    }, this.options.intervalMs);
  }

  private _stopLoop(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async _flushIfPending(): Promise<void> {
    if (!this.pendingData || !this.handle) return;
    const data = this.pendingData;
    this.pendingData = null;
    await this._writeToDisk(data);
  }

  private async _writeToDisk(data: TFile): Promise<void> {
    if (!this.handle) return;
    this._setStatus('saving');
    try {
      const writable = await this.handle.createWritable();
      await writable.write(JSON.stringify(data, null, 2));
      await writable.close();
      this._setStatus('saved');
    } catch (err) {
      this._setStatus('error', String(err));
    }
  }

  private _setStatus(s: SaveStatus, error?: string): void {
    this.status = s;
    this.options.onStatusChange?.(s, error);
  }

  private _emitFileName(name: string | null): void {
    this.options.onFileNameChange?.(name);
  }
}
