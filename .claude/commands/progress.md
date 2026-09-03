---
description: Update PROGRESS.md to reflect the session's meaningful changes
---

Update `PROGRESS.md` with the changes made in this session. Standing rule (root `CLAUDE.md` house style): meaningful changes update the doc proactively — do not ask first. This file is the project's memory across sessions until the project ships; treat it as authoritative over anyone's recollection of what's built, including your own.

Steps:

1. **List what changed.** Run `git status` and `git diff --stat` to enumerate touched files and the scope of edits.

2. **Decide what's meaningful.** Update PROGRESS.md for:
   - New workflow-step functionality (any of the six steps moving from "Not started" toward "Done")
   - Architecture decisions or reversals (e.g. compute-path threshold tuning, `NestResult` shape changes)
   - New helpers in `nest-core`, new packages adopted (e.g. `storage` wired up)
   - Anything a future maintainer or session needs to know about

   Skip:
   - Pure typo / whitespace / comment-only edits
   - Reverted experiments

3. **Edit PROGRESS.md.** Update:
   - The date stamp at the top
   - The "Branch" line if the commit head has moved
   - The relevant per-step "What's Done" bullets
   - The phase checklist (Phase 0/1/2/3 from `docs/PRD.md` §11) as items complete
   - The "What's Next" priorities if any moved up / down or closed
   - The "Known Issues" table — strike through anything resolved this session, add anything newly surfaced

4. **Cross-check** that PROGRESS.md and the matching `CLAUDE.md` files don't disagree (e.g. a `CLAUDE.md` describing a pattern as "not yet built" that this session just built). If they do, the PROGRESS.md update is authoritative — but flag it so the matching `CLAUDE.md` can be updated next.

5. **One-line summary** of what PROGRESS.md now says.
