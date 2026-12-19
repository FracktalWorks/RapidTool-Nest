/**
 * @rapidtool/nest-core — pure 2D nesting compute.
 * See packages/nest-core/CLAUDE.md before adding anything here: no React,
 * no DOM, no browser-only globals — this package must run identically in a
 * browser Web Worker and in RapidTool-Backend's plain Node job runner.
 */
export * from './types';
export * from './geometry/polygon';
export * from './dxf/parser';
export * from './dxf/writer';
export * from './export/svgWriter';
// Explicit (not `export *`) — `nestBLF.ts` also exports its own internal
// shelf/column bookkeeping types (`PlacedInstance`, `SheetState`, etc.),
// needed only for `holeSubNest.ts`'s direct file import, not for any real
// consumer of this package. `SheetState` in particular collides by name
// with the unrelated app-level `SheetState` in `src/stores/sheetStore.ts`
// (sheet *config*, not nest-core's placement bookkeeping) — keeping this
// barrel narrow avoids that landmine for anyone importing both.
export { nestBLF, nestBLFAlong, DEFAULT_BEND_CLEARANCE_MM, type NestBLFOptions } from './algorithms/nestBLF';
export * from './algorithms/holeSubNest';
// `nestNFP` — the precision-over-speed alternative engine (same narrow,
// explicit style as `nestBLF` above; its own internal `NfpPlacedInstance`/
// `NfpSheetState` bookkeeping stays file-private, nothing else needs it).
export { nestNFP } from './nfp/nestNFP';
export * from './algorithms/resultCost';
export { longerSideAxis, resultSqueezeAxis } from './algorithms/squeezeAxis';
export { rotationBoxes } from './algorithms/placementUtils';
export { stripLengthBound, stripCutLength } from './algorithms/strip';
export * from './remnant/remnant';
export * from './common-cut/commonCut';
export * from './common-cut/commonCutWriter';
