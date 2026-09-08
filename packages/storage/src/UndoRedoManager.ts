/**
 * UndoRedoManager
 *
 * In-memory undo/redo stack for any plain, serializable snapshot type.
 *
 * Ported from RapidTool-Fixture's packages/storage/src/UndoRedoManager.ts —
 * that version hard-codes a `FixtureSnapshot` type; this one is generic over
 * `T` instead, since the class body never actually touches Fixture-specific
 * fields. Same algorithm, same caps, same semantics.
 *
 * Design:
 *   - Stores up to `maxStates` past snapshots (default 50).
 *   - O(1) undo/redo — snapshots are plain object copies, caller's responsibility.
 *   - No IndexedDB — history lives only in memory; intentionally discarded on
 *     page refresh (a saved project file, if any, is the persistence layer).
 *   - Thread-safe for React: all methods are synchronous and side-effect free.
 *
 * Usage:
 *   const manager = new UndoRedoManager<MySnapshot>({ maxStates: 50 });
 *   manager.push(currentSnapshot());   // after every user action
 *   const prev = manager.undo();       // apply prev back into your state
 *   const next = manager.redo();
 */

export interface UndoRedoConfig {
  /** Maximum number of past states to keep. Default: 50. */
  maxStates: number;
}

const DEFAULT_CONFIG: UndoRedoConfig = {
  maxStates: 50,
};

export class UndoRedoManager<T> {
  private past: T[] = [];
  private future: T[] = [];
  private current: T | null = null;
  private config: UndoRedoConfig;

  constructor(config: Partial<UndoRedoConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Push the current state onto the undo stack, then record `next` as current.
   * Clears the redo stack (any action after undo discards the redo branch).
   *
   * Call this AFTER every user action that mutates the tracked state.
   */
  push(next: T): void {
    if (this.current !== null) {
      this.past.push(this.current);
      if (this.past.length > this.config.maxStates) {
        this.past.shift();
      }
    }
    this.future = [];
    this.current = next;
  }

  /**
   * Move one step back in history.
   * Returns the previous snapshot (apply it into your state), or null if
   * there is nothing to undo.
   */
  undo(): T | null {
    if (this.past.length === 0) return null;

    const prev = this.past.pop()!;
    if (this.current !== null) {
      this.future.unshift(this.current);
    }
    this.current = prev;
    return prev;
  }

  /**
   * Move one step forward in history.
   * Returns the next snapshot, or null if there is nothing to redo.
   */
  redo(): T | null {
    if (this.future.length === 0) return null;

    const next = this.future.shift()!;
    if (this.current !== null) {
      this.past.push(this.current);
    }
    this.current = next;
    return next;
  }

  /** True when there is at least one state to undo. */
  get canUndo(): boolean {
    return this.past.length > 0;
  }

  /** True when there is at least one state to redo. */
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Number of states in the undo stack. */
  get undoDepth(): number {
    return this.past.length;
  }

  /** Number of states in the redo stack. */
  get redoDepth(): number {
    return this.future.length;
  }

  /**
   * Replace the entire history — useful when loading a file from disk.
   * Sets `initialState` as current with empty past/future.
   */
  reset(initialState: T): void {
    this.past = [];
    this.future = [];
    this.current = initialState;
  }

  /** Discard all history and current state. */
  clear(): void {
    this.past = [];
    this.future = [];
    this.current = null;
  }
}
