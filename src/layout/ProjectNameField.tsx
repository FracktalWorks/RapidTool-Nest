/**
 * The project name in the header, renamed by double-clicking it as in
 * Fixture's header (RapidTool-Fixture/src/layout/WorkflowShell.tsx). A button,
 * so Enter, F2 or a screen reader's click starts a rename too. Enter or leaving
 * the field keeps the new name, Escape the old one; an empty name keeps the old
 * one, as in Fixture.
 */
import { useEffect, useRef, useState } from 'react';
import { useProjectStore, MAX_PROJECT_NAME_LENGTH } from '@/stores/projectStore';

export function ProjectNameField() {
  const name = useProjectStore((s) => s.name);
  const setName = useProjectStore((s) => s.setName);
  const [draft, setDraft] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Escape removes the field, and a browser may then fire its blur: the first ending of an edit wins.
  const finishedRef = useRef(false);
  // Enter and Escape hand focus back to the name, so a keyboard user's place isn't lost; a click elsewhere doesn't.
  const refocusRef = useRef(false);

  useEffect(() => {
    if (draft === null && refocusRef.current) {
      refocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [draft]);

  const startEditing = () => {
    finishedRef.current = false;
    setDraft(name);
  };

  if (draft !== null) {
    const finish = (keep: boolean, refocus: boolean) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      if (keep && draft.trim()) setName(draft);
      refocusRef.current = refocus;
      setDraft(null);
    };
    return (
      <input
        type="text"
        aria-label="Project name"
        value={draft}
        maxLength={MAX_PROJECT_NAME_LENGTH}
        placeholder="Untitled"
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true, false)}
        onKeyDown={(e) => {
          // Enter that picks an input-method candidate, or held down from the button, isn't a commit.
          // keyCode 229: Safari ends the composition before the Enter that picks the candidate.
          if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return;
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          // Focus is back on the name button before this key finishes: left to its
          // default, Enter would press that button and open the field again.
          e.preventDefault();
          finish(e.key === 'Enter', true);
        }}
        className="h-7 w-48 rounded border border-border bg-muted/50 px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
      />
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onDoubleClick={startEditing}
      // A click with no pointer (detail 0) comes from a screen reader, switch or voice control.
      onClick={(e) => {
        if (e.detail === 0) startEditing();
      }}
      onKeyDown={(e) => {
        // A held Enter's repeats land here once a commit hands focus back: not a new rename.
        if (e.repeat) return;
        if (e.key === 'Enter' || e.key === 'F2') {
          e.preventDefault();
          startEditing();
        }
      }}
      title={name ? `${name} — double-click to rename` : 'Double-click to rename'}
      aria-label={`Project name: ${name || 'Untitled'}. Double-click or press Enter to rename.`}
      className={`min-w-0 max-w-48 truncate rounded px-2 py-0.5 text-xs transition-colors hover:bg-muted/40 hover:text-primary ${name ? 'text-foreground' : 'text-muted-foreground'}`}
    >
      {name || 'Untitled'}
    </button>
  );
}
