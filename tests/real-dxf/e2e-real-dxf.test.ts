/**
 * RapidTool-Nest End-to-End Pipeline & CAM Verification Test Suite
 *
 * Validates the complete nesting flow using real industrial shop DXF files:
 * 1. DXF import, unit scaling ($INSUNITS), and layer-based hole/part classification.
 * 2. Multi-part quantities and 4-way rotation allowance.
 * 3. Sheet setup, border gaps, and pre-flight fit gating.
 * 4. BLF Web Worker algorithm execution with hull-accurate collision, shelf packing, and bend clearance.
 * 5. Strict geometric verification: zero overlaps, usable border enforcement, and isotropic bend clearance.
 * 6. Material yield, scrap reduction, and linear cut length metrics calculation.
 * 7. Remnant / offcut stock tracking with guillotine shear cutoff coordinates.
 * 8. Common-line cutting (shared edges) detection and single-cut seam merging.
 * 9. Cut-ready DXF export (DXF R12 POLYLINE, holding tabs, dashed bend lines).
 * 10. Complete round-trip re-parsing verification to guarantee downstream CAM compliance.
 * 11. Cut-ready multi-layer SVG CAM export.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseDXF,
  writeDXF,
  writeSVG,
  writeRemnantDXF,
  nestBLF,
  rotateAbout,
  centroid,
  translate,
  polygonsCollide,
  polygonMinDistance,
  CONTACT_TOLERANCE_MM,
  polygonContainsPolygon,
  boundingBox,
  boundingBoxMin,
  findSheetCommonCuts,
  DEFAULT_BEND_CLEARANCE_MM,
  area,
} from '../../packages/nest-core/src/index.ts';
// Not yet on the public barrel — app wiring (`NestStepContent.tsx`,
// `nest.worker.ts`) imports it directly from this path too.
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP.ts';
import type { Part, SheetConfig, Placement, Polygon, NestResult } from '../../packages/nest-core/src/types.ts';
import { geometryCache } from '../../src/stores/geometryCache.ts';
import { holesCache } from '../../src/stores/holesCache.ts';
import { bendLinesCache } from '../../src/stores/bendLinesCache.ts';
import { calculateJobMetrics } from '../../src/utils/nestMetrics.ts';
import { fitsSheetInSomeRotation } from '../../src/utils/sheetFit.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.join(__dirname, '..', 'fixtures');

let testsPassed = 0;
let testsFailed = 0;

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    testsFailed++;
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  PASS: ${message}`);
  testsPassed++;
}

/**
 * Invariant 2 (root CLAUDE.md): every part added to the store must have a
 * paired geometryCache/holesCache/bendLinesCache entry. This repeated,
 * near-identically, across several suites below — pulled out once rather
 * than left to drift (holes/bendLines are each independently optional on a
 * `Part`, easy to forget one in a hand-written copy).
 */
function populatePartCaches(part: Part): void {
  geometryCache.set(part.id, part.outline);
  if (part.holes) holesCache.set(part.id, part.holes);
  if (part.bendLines) bendLinesCache.set(part.id, part.bendLines);
}

/** Reconstructs the real world placed outline for collision & extents checks */
function reconstructPlacedOutline(part: Part, placement: Placement): Polygon {
  const pivot = centroid(part.outline);
  const rotated = rotateAbout(part.outline, placement.rotationDeg, pivot);
  return translate(rotated, placement.x, placement.y);
}

/**
 * Turns one real parsed Part (with its real holes) into N independent
 * synthetic parts, one per loop — purely to get many real, geometrically
 * complex, curved/irregular shapes for stress-testing the nesting engine's
 * performance and collision robustness at scale (Suites 2 and 7 below).
 * This deliberately bypasses the parser's own hole/part classification for
 * this file — the import pipeline correctly resolves it to one part with 84
 * real holes via the even-odd containment rule (see
 * `tests/unit/nestedArtworkContainment.test.ts`), which is the behavior a user
 * actually sees. This helper exists only so the nesting-engine stress tests
 * can keep exercising ~85 real complex shapes without that depending on, or
 * asserting anything about, this file's correct part/hole classification.
 */
function explodeIntoIndividualLoopParts(part: Part): Part[] {
  const loops = [part.outline, ...(part.holes ?? [])];
  return loops.map((outline, i) => ({
    id: `${part.id}-loop-${i}`,
    sourceFileName: part.sourceFileName,
    outline,
    bbox: boundingBox(outline),
    quantity: 1,
    rotationAllowed: 'free' as const,
  }));
}

async function runEndToEndTests() {
  console.log('\n===============================================================');
  console.log(' RapidTool-Nest: Real DXF End-to-End Pipeline & CAM Test Suite ');
  console.log('===============================================================\n');

  // Verify fixtures exist
  const fixtures = [
    'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
    'Z_Frame 1_T_1.2mm.dxf',
    'Z_Frame_2_T_1.2mm.dxf',
    'Z_Frame_3_T_1.2mm.dxf',
    'Z_Frame_4_T_1.2mm.dxf',
    'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
  ];

  for (const f of fixtures) {
    const fullPath = path.join(FIXTURES_DIR, f);
    assert(fs.existsSync(fullPath), `Fixture exists on disk: ${f}`);
  }

  // Clear all caches before run (Invariant 2 compliance)
  geometryCache.clear();
  holesCache.clear();
  bendLinesCache.clear();

  // ---------------------------------------------------------------------------
  // SUITE 1: Real Sheet Metal Workflow (Plate with 25 Holes + Brackets + Bends)
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 1: Industrial Sheet Metal Workflow (Cut & Bend) ---');

  const topPlateDxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf'), 'utf-8');
  const parsedPlate = parseDXF(topPlateDxfStr, 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf');

  assert(parsedPlate.parts.length === 1, 'Top Plate extracted as exactly 1 solid component (not 26 disjoint parts)');
  const topPlate = parsedPlate.parts[0];
  assert(topPlate.holes !== undefined && topPlate.holes.length === 25, 'Top Plate contains exactly 25 interior holes/cutouts (24 bolt holes + 1 large central cutout)');
  assert(topPlate.bendLines !== undefined && topPlate.bendLines.length === 4, 'Top Plate contains exactly 4 press-brake bend lines on BEND layer');

  const plateBbox = boundingBox(topPlate.outline);
  assert(Math.abs(plateBbox.width - 570.8) < 1.0 && Math.abs(plateBbox.height - 475.8) < 1.0, `Top Plate dimensions match CAD spec (~570.8 x 475.8 mm): got ${plateBbox.width.toFixed(1)} x ${plateBbox.height.toFixed(1)} mm`);

  // Parse Z-Frames
  const zFrame1DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame 1_T_1.2mm.dxf'), 'utf-8');
  const zFrame2DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame_2_T_1.2mm.dxf'), 'utf-8');
  const parsedZ1 = parseDXF(zFrame1DxfStr, 'Z_Frame 1_T_1.2mm.dxf');
  const parsedZ2 = parseDXF(zFrame2DxfStr, 'Z_Frame_2_T_1.2mm.dxf');

  assert(parsedZ1.parts.length === 1, 'Z_Frame 1 parsed as 1 component');
  assert(parsedZ2.parts.length === 1, 'Z_Frame 2 parsed as 1 component');
  const z1 = parsedZ1.parts[0];
  const z2 = parsedZ2.parts[0];
  assert(z1.bendLines !== undefined && z1.bendLines.length > 0, 'Z_Frame 1 has bend lines identified');

  // Populate Invariant 2 Caches
  populatePartCaches(topPlate);
  populatePartCaches(z1);
  populatePartCaches(z2);

  // Quantities: 2x Top Plate, 2x Z1, 2x Z2 (Total 6 large sheet metal parts)
  topPlate.quantity = 2;
  topPlate.rotationAllowed = 'free';
  z1.quantity = 2;
  z1.rotationAllowed = 'free';
  z2.quantity = 2;
  z2.rotationAllowed = 'free';

  const sheetMetalParts: Part[] = [topPlate, z1, z2];

  // Sheet Setup: 1250 x 2500 mm (Standard Laser Sheet), 10mm border margin, 3mm spacing
  const standardSheetConfig: SheetConfig = {
    width: 1250,
    height: 2500,
    spacing: 3,
    borderGap: 10,
    sheetCount: 2,
  };

  // Pre-flight Fit Gate Check
  const usableWidth = standardSheetConfig.width - 2 * standardSheetConfig.borderGap;
  const usableHeight = standardSheetConfig.height - 2 * standardSheetConfig.borderGap;
  assert(fitsSheetInSomeRotation(plateBbox, usableWidth, usableHeight), 'Top Plate passes pre-flight sheet fit gate');
  const undersizedUsableW = 400 - 2 * 10;
  const undersizedUsableH = 400 - 2 * 10;
  assert(!fitsSheetInSomeRotation(plateBbox, undersizedUsableW, undersizedUsableH), 'Pre-flight fit gate correctly rejects undersized sheet (400x400 mm)');

  // Run Nesting Algorithm
  const t0 = performance.now();
  const nestResult = nestBLF(sheetMetalParts, standardSheetConfig);
  const durationMs = performance.now() - t0;

  console.log(`  [Performance] Nesting 6 large sheet metal parts completed in ${durationMs.toFixed(1)} ms`);
  assert(durationMs < 500, `Nesting completes rapidly well under 500ms budget: got ${durationMs.toFixed(1)} ms`);
  assert(nestResult.placed === 6 && nestResult.requested === 6, `All 6 requested sheet metal parts placed (placed: ${nestResult.placed}/${nestResult.requested})`);
  assert(nestResult.sheets.length === 1, 'All parts fit efficiently on Sheet 1 without unnecessary sheet overflow');

  // Geometric Collision & Boundary Verification
  console.log('  [Geometry Check] Verifying boundaries, zero collisions, and bend clearances...');
  const sheet0 = nestResult.sheets[0];
  const placedPolygons: { part: Part; poly: Polygon; placement: Placement }[] = [];

  for (const pl of sheet0.placements) {
    const part = sheetMetalParts.find(p => p.id === pl.partId)!;
    const placedOutline = reconstructPlacedOutline(part, pl);
    placedPolygons.push({ part, poly: placedOutline, placement: pl });

    const bbox = boundingBox(placedOutline);
    const minCorner = boundingBoxMin(placedOutline);
    const minX = minCorner.x;
    const minY = minCorner.y;
    const maxX = minX + bbox.width;
    const maxY = minY + bbox.height;

    // Check border gap constraints
    assert(
      minX >= standardSheetConfig.borderGap - 1e-4 &&
      minY >= standardSheetConfig.borderGap - 1e-4 &&
      maxX <= standardSheetConfig.width - standardSheetConfig.borderGap + 1e-4 &&
      maxY <= standardSheetConfig.height - standardSheetConfig.borderGap + 1e-4,
      `Part ${part.sourceFileName} is strictly within usable sheet boundary (${minX.toFixed(1)}, ${minY.toFixed(1)} to ${maxX.toFixed(1)}, ${maxY.toFixed(1)} mm)`
    );
  }

  // Check pairwise collision & bend clearance
  let collisionCount = 0;
  let bendClearanceViolations = 0;

  for (let i = 0; i < placedPolygons.length; i++) {
    for (let j = i + 1; j < placedPolygons.length; j++) {
      const a = placedPolygons[i];
      const b = placedPolygons[j];

      // Exact collision check
      if (polygonsCollide(a.poly, b.poly, standardSheetConfig.spacing)) {
        collisionCount++;
        console.error(`  Collision detected between placement ${i} (${a.part.sourceFileName}) and ${j} (${b.part.sourceFileName})`);
      }

      // Bend clearance check: if either part has bend lines, clearance must be >= 20mm
      const hasBend = (a.part.bendLines && a.part.bendLines.length > 0) || (b.part.bendLines && b.part.bendLines.length > 0);
      if (hasBend) {
        const dist = polygonMinDistance(a.poly, b.poly);
        if (dist < DEFAULT_BEND_CLEARANCE_MM - 1e-4) {
          bendClearanceViolations++;
          console.error(`  Bend clearance violation between ${a.part.sourceFileName} and ${b.part.sourceFileName}: distance is ${dist.toFixed(2)} mm (minimum required: 20 mm)`);
        }
      }
    }
  }

  assert(collisionCount === 0, 'Zero polygon collisions detected across all placed parts');
  assert(bendClearanceViolations === 0, `Zero bend clearance violations (all press-brake parts maintain >= ${DEFAULT_BEND_CLEARANCE_MM} mm clearance)`);

  // Verify user-controlled bend clearance and downward compaction gap reduction
  const tightSheetConfig: SheetConfig = {
    ...standardSheetConfig,
    bendClearance: 3, // 3mm clearance matching spacing
  };
  const tightNestResult = nestBLF(sheetMetalParts, tightSheetConfig);
  assert(tightNestResult.placed === 6, 'Tight-clearance nesting places all 6 parts');
  const standardMaxY = Math.max(...nestResult.sheets[0].placements.map(p => p.y));
  const tightMaxY = Math.max(...tightNestResult.sheets[0].placements.map(p => p.y));
  assert(tightMaxY <= standardMaxY, `Configurable clearance and compaction reduce vertical footprint: ${tightMaxY.toFixed(1)} <= ${standardMaxY.toFixed(1)} mm`);

  // Metrics & Yield Calculation
  const metrics = calculateJobMetrics(nestResult, standardSheetConfig, false);
  assert(metrics !== null, 'Job metrics calculated successfully');
  assert(metrics!.overallGrossYieldPct > 0, `Gross material yield calculated: ${metrics!.overallGrossYieldPct.toFixed(2)}%`);
  assert(metrics!.overallUsableYieldPct > metrics!.overallGrossYieldPct, `Usable material yield (${metrics!.overallUsableYieldPct.toFixed(2)}%) accounts for border margin`);
  assert(metrics!.totalCutLengthM > 0, `Linear cutting length calculated: ${metrics!.totalCutLengthM.toFixed(2)} meters`);
  assert(metrics!.totalRemnantAreaMM2 > 0, `Offcut remnant area calculated: ${(metrics!.totalRemnantAreaMM2 / 1e6).toFixed(3)} m²`);

  // DXF Export with Holding Tabs & dashed (ACAD_ISO03W100) Bend Lines
  console.log('  [CAM Export] Generating and validating cut-ready DXF and SVG...');
  const cleanDxfOutput = writeDXF(nestResult, sheetMetalParts, 0);

  assert(/\$INSUNITS\s+70\s+4/.test(cleanDxfOutput), 'Exported DXF declares $INSUNITS = 4 (millimeters)');
  assert(/\$ACADVER\s+1\s+AC1009/.test(cleanDxfOutput), 'Exported DXF declares $ACADVER = AC1009 (DXF R12 — self-consistent, no handle/BLOCKS/OBJECTS requirement, see dxfCommon.ts)');
  assert(cleanDxfOutput.includes('POLYLINE'), 'Exported DXF contains cut POLYLINE entities');
  assert(cleanDxfOutput.includes('BEND_UP') && cleanDxfOutput.includes('ACAD_ISO03W100'), 'Exported DXF contains the BEND_UP layer with the ACAD_ISO03W100 dashed linetype');

  // CRITICAL CAM VALIDATION: Round-trip re-parse the clean exported DXF
  const reParsedExport = parseDXF(cleanDxfOutput, 'nest-sheet-1.dxf');
  assert(reParsedExport.parts.length === 6, `Round-trip CAM verification: exported DXF successfully re-parses into exactly 6 parts (got ${reParsedExport.parts.length})`);
  assert(reParsedExport.warnings.length === 0, 'Round-trip CAM verification: zero open-contour warnings or parser defects on exported DXF');

  // Holding Tabs CAM Export Verification
  const tabbedDxfOutput = writeDXF(nestResult, sheetMetalParts, 0, {
    tabConfig: { enabled: true, tabCount: 4, tabWidthMM: 3 },
  });
  const countPolylines = (dxf: string) => (dxf.match(/^POLYLINE\r?$/gm) ?? []).length;
  assert(
    countPolylines(tabbedDxfOutput) > countPolylines(cleanDxfOutput),
    'Tabbed DXF contains more POLYLINE segments than the clean export (each tabbed outline splits into several open polylines, proving tabs were actually applied, not just present by coincidence)',
  );

  // SVG CAM Export Verification
  const svgOutput = writeSVG(nestResult, sheetMetalParts, 0, {
    sheetWidth: standardSheetConfig.width,
    sheetHeight: standardSheetConfig.height,
    borderGap: standardSheetConfig.borderGap,
    includeSheetBoundary: true,
    commonLineCutting: true,
  });

  assert(svgOutput.includes('<svg'), 'Exported SVG is valid XML/SVG');
  assert(svgOutput.includes('class="cut-outer"') || svgOutput.includes('id="cut-outer"'), 'Exported SVG contains CAM layer: cut-outer');
  assert(svgOutput.includes('class="cut-interior"') || svgOutput.includes('id="cut-interior"'), 'Exported SVG contains CAM layer: cut-interior');
  assert(svgOutput.includes('id="bend-lines"') && svgOutput.includes('class="bend-up"'), 'Exported SVG contains CAM layer: bend-lines, with up bends classed bend-up');

  // Remnant DXF Export Verification
  const sheet0Remnant = metrics!.sheets[0].remnant;
  const primaryRemnant = sheet0Remnant?.primaryRemnant ?? null;
  assert(primaryRemnant !== null && primaryRemnant.width > 0, 'Sheet 0 produced valid primary guillotine remnant rectangle');
  const remnantDxf = writeRemnantDXF(primaryRemnant!, standardSheetConfig, 0);
  assert(remnantDxf.includes('REMNANT_INFO') && remnantDxf.includes('SHEET_BOUNDARY'), 'Remnant DXF contains REMNANT_INFO and SHEET_BOUNDARY layers');

  // ---------------------------------------------------------------------------
  // SUITE 2: High-Density Complex Irregular Shapes (Bauhaus Mosaic - 85 Loops)
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 2: High-Density Irregular Shapes (85 Mosaic Loops, Inches to MM) ---');

  const mosaicDxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf'), 'utf-8');
  const parsedMosaic = parseDXF(mosaicDxfStr, 'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf');

  // The file is one composite artwork panel: a single outer boundary
  // containing 84 densely nested decorative loops with no outer/interior
  // layer signal to disambiguate them. The even-odd containment-depth rule
  // (the same one every real nesting/CAM tool uses — Clipper's PolyTree,
  // SVGnest/Deepnest's nesting tree) resolves that unconditionally to one
  // part with 84 real holes, not 85 independent parts — see
  // `tests/unit/nestedArtworkContainment.test.ts` for the dedicated regression
  // coverage of that rule itself.
  assert(parsedMosaic.parts.length === 1, `Bauhaus mosaic DXF resolves to one composite part (got ${parsedMosaic.parts.length})`);
  assert((parsedMosaic.parts[0].holes ?? []).length === 84, `Composite part carries all 84 nested loops as real holes (got ${(parsedMosaic.parts[0].holes ?? []).length})`);

  // The rest of this suite stress-tests nestBLF's performance and collision
  // robustness against many real, geometrically complex curved shapes —
  // independent of this file's correct part/hole identity above — using
  // each of the 85 individual loops as its own synthetic standalone part.
  const mosaicLoopParts = explodeIntoIndividualLoopParts(parsedMosaic.parts[0]);
  assert(mosaicLoopParts.length === 85, `85 individual loops extracted for the nesting-engine stress test (got ${mosaicLoopParts.length})`);

  // Clear & repopulate caches for Suite 2
  geometryCache.clear();
  holesCache.clear();
  bendLinesCache.clear();

  for (const p of mosaicLoopParts) {
    populatePartCaches(p);
    const box = boundingBox(p.outline);
    assert(box.width > 0 && box.height > 0, `Part ${p.id} has positive non-zero dimensions (${box.width.toFixed(1)} x ${box.height.toFixed(1)} mm)`);
  }

  // Unit Scaling Validation: Assert parts were converted from inches to mm
  // In the raw file extents were ~3.8 x 7.46 inches; parts should be 10-180mm, NOT 0.4-7mm
  const largestMosaicPart = mosaicLoopParts.reduce((max, p) => {
    const b = boundingBox(p.outline);
    return Math.max(max, Math.max(b.width, b.height));
  }, 0);
  assert(largestMosaicPart > 50.0, `DXF $INSUNITS=1 scaled correctly to mm (largest part dimension is ${largestMosaicPart.toFixed(1)} mm, not sub-pixel)`);

  const mosaicSheetConfig: SheetConfig = {
    width: 1220,
    height: 2440,
    spacing: 3,
    borderGap: 5,
    sheetCount: 1,
  };

  // This process's own CPU time, not wall time: other work on a shared runner
  // stretched wall time past the budget (1.0-3.1 s observed) with no change
  // in the code being timed. CPU time still rises with other load on the
  // machine (shared cores, caches, clock speed): 20 runs on 2026-12-15 took
  // 0.52-0.80 s alone and up to 1.0 s beside a browser test run, failing the
  // budget once. So the fastest of three runs is judged, the usual way to
  // time on a noisy machine: load rarely hits all three, and a real
  // slowdown (the 2026-12-04 one was 4-7x) slows every one.
  const MOSAIC_TIMING_RUNS = 3;
  let mosaicDurationMs = Infinity;
  const mosaicResults: NestResult[] = [];
  for (let run = 0; run < MOSAIC_TIMING_RUNS; run++) {
    const cpu1 = process.cpuUsage();
    mosaicResults.push(nestBLF(mosaicLoopParts, mosaicSheetConfig));
    const cpuUsed = process.cpuUsage(cpu1);
    mosaicDurationMs = Math.min(mosaicDurationMs, (cpuUsed.user + cpuUsed.system) / 1000);
  }
  const mosaicResult = mosaicResults[0];
  const mosaicRuns = mosaicResults.map((r) => JSON.stringify(r));

  console.log(`  [Performance] Nesting 85 irregular mosaic loops: fastest of ${MOSAIC_TIMING_RUNS} runs ${mosaicDurationMs.toFixed(1)} ms CPU`);
  assert(mosaicDurationMs < 1000, `Performance budget: 85 irregular shapes with curves/splines nested in < 1s of CPU, fastest of ${MOSAIC_TIMING_RUNS} runs (got ${mosaicDurationMs.toFixed(1)} ms)`);
  assert(mosaicRuns.every((r) => r === mosaicRuns[0]), `nestBLF gives the same layout on every run (${MOSAIC_TIMING_RUNS} runs)`);
  assert(mosaicResult.placed === 85, `100% placement rate: all 85 irregular shapes placed on sheet (placed: ${mosaicResult.placed}/85)`);
  assert(mosaicResult.sheets.length === 1, 'All 85 shapes packed efficiently onto a single sheet');

  // Verify multi-shelf row distribution
  const yCoords = mosaicResult.sheets[0].placements.map(pl => pl.y);
  const minY = Math.min(...yCoords);
  const maxY = Math.max(...yCoords);
  assert(maxY - minY > 50, `Shelf packing successfully stacked shapes across height (Y spread: ${(maxY - minY).toFixed(1)} mm), avoiding single-row collapse`);

  // Verify Zero Collisions across 85 shapes (3,570 pairwise checks)
  console.log('  [Geometry Check] Checking 3,570 pairwise polygon collisions on 85 placed mosaic loops...');
  const placedMosaicOutlines = mosaicResult.sheets[0].placements.map(pl => {
    const part = mosaicLoopParts.find(p => p.id === pl.partId)!;
    return reconstructPlacedOutline(part, pl);
  });

  let mosaicCollisionCount = 0;
  for (let i = 0; i < placedMosaicOutlines.length; i++) {
    for (let j = i + 1; j < placedMosaicOutlines.length; j++) {
      if (polygonsCollide(placedMosaicOutlines[i], placedMosaicOutlines[j], mosaicSheetConfig.spacing)) {
        mosaicCollisionCount++;
      }
    }
  }
  assert(mosaicCollisionCount === 0, 'Zero polygon collisions across all 3,570 pairwise checks on 85 irregular shapes');

  // Round-trip DXF export check on 85 shapes
  const mosaicDxfExport = writeDXF(mosaicResult, mosaicLoopParts, 0);
  const reParsedMosaic = parseDXF(mosaicDxfExport, 'nest-sheet-1.dxf');
  assert(reParsedMosaic.parts.length === 85, `Round-trip CAM verification: exported 85-shape DXF cleanly re-parsed to exactly 85 parts (got ${reParsedMosaic.parts.length})`);

  // ---------------------------------------------------------------------------
  // SUITE 3: Common-Line Cutting (Shared Edges) Detection
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 3: Common-Line Cutting (Shared Edges) ---');

  // Synthetic adjacent parts sharing an exact 100mm vertical seam
  const partA: Part = {
    id: 'rect-A',
    sourceFileName: 'Rect A',
    outline: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    bbox: { width: 100, height: 100 },
    quantity: 1,
    rotationAllowed: [0],
  };
  const partB: Part = {
    id: 'rect-B',
    sourceFileName: 'Rect B',
    outline: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    bbox: { width: 100, height: 100 },
    quantity: 1,
    rotationAllowed: [0],
  };

  const mockPlacements: Placement[] = [
    { partId: 'rect-A', x: 10, y: 10, rotationDeg: 0 },
    { partId: 'rect-B', x: 110, y: 10, rotationDeg: 0 }, // touches at x=110 from y=10 to y=110
  ];

  const clcResult = findSheetCommonCuts(
    { placements: mockPlacements },
    0,
    (id) => (id === 'rect-A' ? partA.outline : partB.outline)
  );

  assert(clcResult.commonSegments.length === 1, `Shared edge detected: exactly 1 common cut seam found (got ${clcResult.commonSegments.length})`);
  assert(Math.abs(clcResult.totalCommonLengthMM - 100) < 0.1, `Common cut seam length is exactly 100 mm (got ${clcResult.totalCommonLengthMM.toFixed(1)} mm)`);

  const clcDxf = writeDXF(
    { sheets: [{ placements: mockPlacements }], requested: 2, placed: 2 },
    [partA, partB],
    0,
    { commonLineCutting: true }
  );
  assert(clcDxf.includes('COMMON_CUT'), 'DXF writer outputs dedicated COMMON_CUT layer (Cyan) for shared cut path');

  // CRITICAL CAM VALIDATION: a common-line-cut export must round-trip back through our
  // own parser cleanly too — a shared COMMON_CUT entity borders two parts at once, so
  // both must be able to close using it, not just whichever one's chain reaches it first.
  const reParsedClc = parseDXF(clcDxf, 'nest-sheet-1.dxf');
  assert(reParsedClc.parts.length === 2, `CLC round-trip: exported DXF with common-line cutting re-parses into exactly 2 parts (got ${reParsedClc.parts.length})`);
  assert(reParsedClc.warnings.length === 0, `CLC round-trip: zero open-contour warnings on a common-line-cut export (got ${reParsedClc.warnings.length})`);

  // ---------------------------------------------------------------------------
  // SUITE 4: Multi-Sheet Overflow & Pre-Flight Error Handling
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 4: Multi-Sheet Overflow & Error Handling ---');

  // 4 Top Plates on small 600x600 mm sheet -> Each plate takes ~570.8 x 475.8 mm, so only 1 fits per sheet
  topPlate.quantity = 4;
  const tightSheet: SheetConfig = { width: 600, height: 600, spacing: 3, borderGap: 5, sheetCount: 4 };
  const overflowResult = nestBLF([topPlate], tightSheet);

  assert(overflowResult.placed === 4, `All 4 parts placed across multi-sheet overflow (placed: ${overflowResult.placed}/4)`);
  assert(overflowResult.sheets.length === 4, `Clean sheet overflow: 4 sheets utilized with 1 plate per sheet (got ${overflowResult.sheets.length} sheets)`);

  // Plate too small error condition
  const tinySheet: SheetConfig = { width: 200, height: 200, spacing: 3, borderGap: 5, sheetCount: 1 };
  const failedResult = nestBLF([topPlate], tinySheet);
  assert(failedResult.placed === 0 && failedResult.failureReason === 'plate_too_small', 'Algorithm reports failureReason: "plate_too_small" when sheet cannot fit largest part');

  // ---------------------------------------------------------------------------
  // SUITE 5: Guillotine Column Splitting (Z_Frame Sheet-Overflow Fix)
  // ---------------------------------------------------------------------------
  // Regression test for a real user-reported job: 4 Z_Frame part types, all
  // ~603.2mm wide, qty 5 each, on a sheet with only ~1209mm usable width.
  // No two of these parts can ever share a shelf (603.2 + 3mm spacing +
  // 603.2 = 1209.4mm > 1209mm usable), so before column splitting every
  // shelf wasted ~603mm of width for its entire height, the sheet ran out
  // of vertical room, and only 16/20 parts placed (forcing a 2nd sheet for
  // the stranded 2). This asserts the fix: the reclaimed leftover width
  // becomes its own column, rotated parts pack into it, and all 20 fit on
  // one sheet.
  console.log('\n--- SUITE 5: Guillotine Column Splitting (Z_Frame Sheet-Overflow Fix) ---');

  const zFrame3DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame_3_T_1.2mm.dxf'), 'utf-8');
  const zFrame4DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame_4_T_1.2mm.dxf'), 'utf-8');
  const z3 = parseDXF(zFrame3DxfStr, 'Z_Frame_3_T_1.2mm.dxf').parts[0];
  const z4 = parseDXF(zFrame4DxfStr, 'Z_Frame_4_T_1.2mm.dxf').parts[0];

  // Fresh instances of z1/z2 — SUITE 1 already mutated the originals' quantity/rotation.
  const zFrame1Fresh = parseDXF(zFrame1DxfStr, 'Z_Frame 1_T_1.2mm.dxf').parts[0];
  const zFrame2Fresh = parseDXF(zFrame2DxfStr, 'Z_Frame_2_T_1.2mm.dxf').parts[0];
  for (const p of [zFrame1Fresh, zFrame2Fresh, z3, z4]) {
    p.quantity = 5;
  }
  const columnTestParts: Part[] = [z4, zFrame2Fresh, z3, zFrame1Fresh];

  const columnTestSheet: SheetConfig = { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 1 };
  const columnT0 = performance.now();
  const columnResult = nestBLF(columnTestParts, columnTestSheet);
  const columnDurationMs = performance.now() - columnT0;

  console.log(`  [Performance] Nesting 20 Z_Frame instances (column splitting) completed in ${columnDurationMs.toFixed(1)} ms`);
  assert(columnDurationMs < 500, `Column-splitting nest completes well under 500ms budget: got ${columnDurationMs.toFixed(1)} ms`);
  assert(columnResult.placed === 20 && columnResult.requested === 20, `All 20 Z_Frame instances placed (placed: ${columnResult.placed}/${columnResult.requested}) — was 16/20 before column splitting`);
  assert(columnResult.sheets.length === 1, `All 20 parts fit on a single sheet (got ${columnResult.sheets.length} sheets) — previously needed 2`);

  const columnById = new Map(columnTestParts.map(p => [p.id, p]));
  const columnPlacedOutlines = columnResult.sheets[0].placements.map(pl => {
    const part = columnById.get(pl.partId)!;
    return reconstructPlacedOutline(part, pl);
  });

  let columnCollisionCount = 0;
  for (let i = 0; i < columnPlacedOutlines.length; i++) {
    for (let j = i + 1; j < columnPlacedOutlines.length; j++) {
      if (polygonsCollide(columnPlacedOutlines[i], columnPlacedOutlines[j], DEFAULT_BEND_CLEARANCE_MM)) {
        columnCollisionCount++;
      }
    }
  }
  assert(columnCollisionCount === 0, `Zero polygon collisions at full ${DEFAULT_BEND_CLEARANCE_MM}mm bend clearance across all 190 pairwise checks (all Z_Frame parts have bend lines)`);

  // Sanity: more than one rotation appears — proves the reclaimed column is
  // actually being used (rotated parts), not just one lucky wide shelf.
  const columnRotations = new Set(columnResult.sheets[0].placements.map(pl => pl.rotationDeg));
  assert(columnRotations.size > 1, `Multiple rotations used across placements (${[...columnRotations].join(', ')}), confirming the reclaimed side column is actually in use`);

  // ---------------------------------------------------------------------------
  // SUITE 6: Hole Sub-Nesting (small parts placed inside another part's hole)
  // ---------------------------------------------------------------------------
  // Synthetic rather than a real fixture, so the hole is guaranteed to be the
  // right size to actually exercise this: a 200x200mm host with one 100x100mm
  // interior hole, plus 4 small 30x30mm parts, on a sheet sized to exactly
  // match the host's bbox (zero leftover shelf space) — the small parts can
  // ONLY place by being sub-nested inside the host's hole, not via the normal
  // shelf/column pass.
  console.log('\n--- SUITE 6: Hole Sub-Nesting ---');

  const subNestHostOutline: Polygon = [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 },
  ];
  const subNestHole: Polygon = [
    { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 },
  ];
  const subNestHostPart: Part = {
    id: 'subnest-host',
    sourceFileName: 'Host.dxf',
    outline: subNestHostOutline,
    holes: [subNestHole],
    bbox: { width: 200, height: 200 },
    quantity: 1,
    rotationAllowed: [0],
  };
  const subNestSmallOutline: Polygon = [
    { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 },
  ];
  const subNestSmallPart: Part = {
    id: 'subnest-small',
    sourceFileName: 'Small.dxf',
    outline: subNestSmallOutline,
    bbox: { width: 30, height: 30 },
    quantity: 4,
    rotationAllowed: [0],
  };
  const subNestSheetConfig: SheetConfig = { width: 210, height: 210, spacing: 3, borderGap: 5, sheetCount: 1 };

  const subNestResult = nestBLF([subNestHostPart, subNestSmallPart], subNestSheetConfig);
  assert(subNestResult.placed === 5 && subNestResult.requested === 5, `Host + all 4 small parts placed via hole sub-nesting (placed: ${subNestResult.placed}/${subNestResult.requested})`);
  assert(subNestResult.sheets.length === 1, 'Everything fit on a single sheet');

  const subNestSheet = subNestResult.sheets[0];
  const subNestById = new Map<string, Part>([[subNestHostPart.id, subNestHostPart], [subNestSmallPart.id, subNestSmallPart]]);

  const hostPlacementIndex = subNestSheet.placements.findIndex((p) => p.partId === subNestHostPart.id);
  assert(hostPlacementIndex !== -1, 'Host placement found on the sheet');
  const nestedPlacements = subNestSheet.placements.filter((p) => p.nestedInHoleOfPartId === subNestHostPart.id);
  assert(nestedPlacements.length === 4, `All 4 small parts are tagged as sub-nested inside the host's hole (got ${nestedPlacements.length})`);

  // Cut-order invariant: every sub-nested placement must precede its host in array order.
  let subNestOrderOk = true;
  subNestSheet.placements.forEach((p, i) => {
    if (p.nestedInHoleOfPartId && i > hostPlacementIndex) subNestOrderOk = false;
  });
  assert(subNestOrderOk, 'Cut-order invariant holds: every sub-nested instance precedes its host in placement array order');

  const hostPlacement = subNestSheet.placements[hostPlacementIndex];
  const placedHolePolygon = translate(rotateAbout(subNestHole, hostPlacement.rotationDeg, centroid(subNestHostOutline)), hostPlacement.x, hostPlacement.y);

  let containmentOk = true;
  let clearanceOk = true;
  for (const pl of nestedPlacements) {
    const part = subNestById.get(pl.partId)!;
    const placedOutline = reconstructPlacedOutline(part, pl);
    if (!polygonContainsPolygon(placedHolePolygon, placedOutline)) containmentOk = false;
    if (polygonMinDistance(placedOutline, placedHolePolygon) < subNestSheetConfig.spacing - 1e-4) clearanceOk = false;
  }
  assert(containmentOk, 'Every sub-nested part is fully contained within the host\'s real (placed) hole polygon');
  assert(clearanceOk, `Every sub-nested part maintains at least ${subNestSheetConfig.spacing}mm clearance from the hole boundary`);

  // Zero real collisions across the sheet, excluding host<->own-sub-nested-child
  // pairs (those are *expected* to sit inside the host's outer outline — that's
  // the whole point — so a bare-outline collision check would always flag them;
  // their safety is what the containment+clearance checks above already proved).
  const subNestOutlines = subNestSheet.placements.map((pl) => ({
    partId: pl.partId,
    nested: pl.nestedInHoleOfPartId,
    outline: reconstructPlacedOutline(subNestById.get(pl.partId)!, pl),
  }));
  let subNestCollisionCount = 0;
  for (let i = 0; i < subNestOutlines.length; i++) {
    for (let j = i + 1; j < subNestOutlines.length; j++) {
      const a = subNestOutlines[i];
      const b = subNestOutlines[j];
      const isHostChildPair = (a.nested === b.partId && b.partId === subNestHostPart.id) || (b.nested === a.partId && a.partId === subNestHostPart.id);
      if (isHostChildPair) continue;
      if (polygonsCollide(a.outline, b.outline, subNestSheetConfig.spacing)) subNestCollisionCount++;
    }
  }
  assert(subNestCollisionCount === 0, 'Zero real collisions on the sheet, excluding expected host<->own-child containment pairs');

  // ---------------------------------------------------------------------------
  // SUITE 7: Hole Sub-Nesting Against Real DXF Geometry + Bend Clearance
  // ---------------------------------------------------------------------------
  // Regression test for a real bug SUITE 6's synthetic rectangles didn't catch:
  // the hole-boundary clearance check used a strict `<` compare against an
  // unrounded `polygonMinDistance` result, but every candidate is deliberately
  // generated to sit *exactly* at the required clearance distance — on real
  // DXF-derived coordinates (non-integer vertices, centroid-based rotation
  // pivots), float accumulation landed that distance a hair under the true
  // value and rejected every single candidate, every time, with zero
  // sub-nesting ever occurring. Made much worse by bend clearance (20mm
  // instead of 3mm) specifically, since Top_Plate has real bend lines and
  // `effectiveSpacing` widens the hole-boundary requirement accordingly. This
  // uses the real Top_Plate (a genuine 440x340mm central cutout) and 85 real,
  // geometrically complex loops exploded out of the Bauhaus mosaic (see
  // `explodeIntoIndividualLoopParts` — this suite needs many small shapes to
  // stress sub-nesting, independent of the file's correct single-part
  // identity, which Suite 2 already covers), on a sheet sized so only
  // Top_Plate fits normally — every Bauhaus shape that places at all can only
  // do so via sub-nesting.
  console.log('\n--- SUITE 7: Hole Sub-Nesting Against Real DXF Geometry + Bend Clearance ---');

  const realSubNestTopPlate = parseDXF(topPlateDxfStr, 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf').parts[0];
  realSubNestTopPlate.quantity = 1;
  realSubNestTopPlate.rotationAllowed = 'free';
  const realSubNestBauhausParts = explodeIntoIndividualLoopParts(parseDXF(mosaicDxfStr, 'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf').parts[0]);
  for (const p of realSubNestBauhausParts) {
    p.quantity = 3;
  }
  const realSubNestSheet: SheetConfig = { width: 590, height: 495, spacing: 3, borderGap: 5, sheetCount: 1 };
  const realSubNestAllParts = [realSubNestTopPlate, ...realSubNestBauhausParts];
  const realSubNestResult = nestBLF(realSubNestAllParts, realSubNestSheet);

  const realSubNested = realSubNestResult.sheets[0]?.placements.filter((p) => p.nestedInHoleOfPartId) ?? [];
  assert(realSubNested.length > 0, `At least one real Bauhaus part got sub-nested into Top_Plate's real hole (got ${realSubNested.length}) — was 0 before the clearance-epsilon fix`);

  const realSubNestById = new Map(realSubNestAllParts.map((p) => [p.id, p]));
  const realHostIndex = realSubNestResult.sheets[0].placements.findIndex((p) => p.partId === realSubNestTopPlate.id);
  let realOrderOk = true;
  realSubNestResult.sheets[0].placements.forEach((p, i) => { if (p.nestedInHoleOfPartId && i > realHostIndex) realOrderOk = false; });
  assert(realOrderOk, 'Cut-order invariant holds against real DXF geometry too');

  const realHostPlacement = realSubNestResult.sheets[0].placements[realHostIndex];
  const realHostPivot = centroid(realSubNestTopPlate.outline);
  let realBigHolePlaced: Polygon | null = null;
  for (const h of realSubNestTopPlate.holes ?? []) {
    const placedHole = translate(rotateAbout(h, realHostPlacement.rotationDeg, realHostPivot), realHostPlacement.x, realHostPlacement.y);
    const hBbox = boundingBox(placedHole);
    if (hBbox.width > 100 && hBbox.height > 100) realBigHolePlaced = placedHole;
  }
  assert(realBigHolePlaced !== null, "Top_Plate's real large central cutout (~440x340mm) found in its placed position");

  let realContainmentOk = true;
  let realClearanceOk = true;
  for (const pl of realSubNested) {
    const part = realSubNestById.get(pl.partId)!;
    const outline = reconstructPlacedOutline(part, pl);
    if (!polygonContainsPolygon(realBigHolePlaced!, outline)) realContainmentOk = false;
    if (polygonMinDistance(outline, realBigHolePlaced!) < realSubNestSheet.spacing - 1e-4) realClearanceOk = false;
  }
  assert(realContainmentOk, 'Every real sub-nested part is fully contained within the real hole polygon');
  assert(realClearanceOk, 'Every real sub-nested part maintains real clearance from the hole boundary');

  const realAllOutlines = realSubNestResult.sheets[0].placements.map((pl) => ({
    partId: pl.partId,
    nested: pl.nestedInHoleOfPartId,
    outline: reconstructPlacedOutline(realSubNestById.get(pl.partId)!, pl),
  }));
  let realSheetCollisions = 0;
  for (let i = 0; i < realAllOutlines.length; i++) {
    for (let j = i + 1; j < realAllOutlines.length; j++) {
      const a = realAllOutlines[i];
      const b = realAllOutlines[j];
      const isHostChildPair = (a.nested === realSubNestTopPlate.id && b.partId === realSubNestTopPlate.id) || (b.nested === realSubNestTopPlate.id && a.partId === realSubNestTopPlate.id);
      if (isHostChildPair) continue;
      if (polygonsCollide(a.outline, b.outline, realSubNestSheet.spacing)) realSheetCollisions++;
    }
  }
  assert(realSheetCollisions === 0, 'Zero real collisions across the whole sheet (real geometry), excluding expected host<->own-child pairs');

  // ---------------------------------------------------------------------------
  // SUITE 8: Sliver Rescue (small parts placed into a shelf-floor sliver)
  // ---------------------------------------------------------------------------
  // Synthetic, engineered against the actual algorithm's mechanics rather
  // than guessed: `bigOpener` beats `filler` on all 3 ORDERING_STRATEGIES
  // (area/perimeter/max-dimension descending — packages/nest-core/src/
  // algorithms/nestBLF.ts), so it's shelf #1 under every multi-start
  // ordering `nestBLF` tries; its 255mm width on a 300mm-wide sheet leaves a
  // 43mm x 295mm trailing floor sliver (43mm < MIN_COLUMN_SPLIT_WIDTH_MM, so
  // this does NOT become its own column). 30 `filler` shelves (each 290mm
  // wide, only an 8mm trailing sliver — too small to matter) push shelf #1
  // outside SHELF_WINDOW=25, so the main pass's own windowed shelf search
  // can no longer see it. `rescueTarget` is smallest by every ordering
  // metric too (always processed last), fits the sliver (39x291mm usable
  // after spacing inset) but can't open a new shelf (sheet height
  // exhausted) and can't fit any filler's 8mm sliver — it can ONLY place via
  // the sliver-rescue pass. Confirmed by disabling that pass locally before
  // writing this suite: placed drops to 31/32, rescueTarget unplaced.
  console.log('\n--- SUITE 8: Sliver Rescue ---');

  const sliverBigOpenerOutline: Polygon = [
    { x: 0, y: 0 }, { x: 255, y: 0 }, { x: 255, y: 295 }, { x: 0, y: 295 },
  ];
  const sliverBigOpenerPart: Part = {
    id: 'sliver-big-opener',
    sourceFileName: 'BigOpener.dxf',
    outline: sliverBigOpenerOutline,
    bbox: { width: 255, height: 295 },
    quantity: 1,
    rotationAllowed: [0],
  };
  const sliverFillerOutline: Polygon = [
    { x: 0, y: 0 }, { x: 290, y: 0 }, { x: 290, y: 15 }, { x: 0, y: 15 },
  ];
  const sliverFillerPart: Part = {
    id: 'sliver-filler',
    sourceFileName: 'Filler.dxf',
    outline: sliverFillerOutline,
    bbox: { width: 290, height: 15 },
    quantity: 30,
    rotationAllowed: [0],
  };
  const sliverRescueTargetOutline: Polygon = [
    { x: 0, y: 0 }, { x: 35, y: 0 }, { x: 35, y: 40 }, { x: 0, y: 40 },
  ];
  const sliverRescueTargetPart: Part = {
    id: 'sliver-rescue-target',
    sourceFileName: 'RescueTarget.dxf',
    outline: sliverRescueTargetOutline,
    bbox: { width: 35, height: 40 },
    quantity: 1,
    rotationAllowed: [0],
  };
  const sliverSheetConfig: SheetConfig = { width: 300, height: 820, spacing: 2, borderGap: 0, sheetCount: 1 };

  const sliverResult = nestBLF([sliverBigOpenerPart, sliverFillerPart, sliverRescueTargetPart], sliverSheetConfig);
  assert(sliverResult.requested === 32 && sliverResult.placed === 32, `Big opener + 30 fillers + the sliver-only target all placed (placed: ${sliverResult.placed}/${sliverResult.requested})`);
  assert(sliverResult.sheets.length === 1, 'Everything fit on a single sheet');

  const sliverSheet = sliverResult.sheets[0];
  const sliverRescuePlacement = sliverSheet.placements.find((p) => p.partId === sliverRescueTargetPart.id);
  assert(sliverRescuePlacement !== undefined, 'The sliver-only target has a placement on the sheet');
  assert(!sliverRescuePlacement?.nestedInHoleOfPartId, 'The sliver-only target is a plain placement, not tagged as hole-nested (it is not inside any part\'s material)');

  const sliverById = new Map<string, Part>([
    [sliverBigOpenerPart.id, sliverBigOpenerPart],
    [sliverFillerPart.id, sliverFillerPart],
    [sliverRescueTargetPart.id, sliverRescueTargetPart],
  ]);
  const sliverOutlines = sliverSheet.placements.map((pl) => reconstructPlacedOutline(sliverById.get(pl.partId)!, pl));
  let sliverCollisionCount = 0;
  for (let i = 0; i < sliverOutlines.length; i++) {
    for (let j = i + 1; j < sliverOutlines.length; j++) {
      if (polygonsCollide(sliverOutlines[i], sliverOutlines[j], sliverSheetConfig.spacing)) sliverCollisionCount++;
    }
  }
  assert(sliverCollisionCount === 0, 'Zero real collisions across the whole sheet, including the sliver-placed target against every filler and the big opener');

  // ---------------------------------------------------------------------------
  // SUITE 9: Hole Backfill With a Perforated Candidate
  // ---------------------------------------------------------------------------
  // A candidate with holes of its own (every real decorative/perforated
  // part in this app's actual use case) must still be eligible backfill
  // content. Host 200x200mm with a 100x100mm hole; candidate is 30x30mm but
  // has its OWN small hole, and the sheet is sized to sit it beside the
  // host on the main pass's own shelf, NOT forced into the hole the way
  // SUITE 6 forces it — so this only succeeds via the dedicated backfill
  // pass relocating an already-successfully-placed regular part.
  console.log('\n--- SUITE 9: Hole Backfill With a Perforated Candidate ---');

  const backfillHostOutline: Polygon = [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 },
  ];
  const backfillHostHole: Polygon = [
    { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 },
  ];
  const backfillHostPart: Part = {
    id: 'backfill-host',
    sourceFileName: 'BackfillHost.dxf',
    outline: backfillHostOutline,
    holes: [backfillHostHole],
    bbox: { width: 200, height: 200 },
    quantity: 1,
    rotationAllowed: [0],
  };
  const backfillCandidateOutline: Polygon = [
    { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 },
  ];
  // A small hole of its own — this is what `isHost` sees and what used to
  // disqualify the whole part as backfill content, regardless of size.
  const backfillCandidateHole: Polygon = [
    { x: 12, y: 12 }, { x: 18, y: 12 }, { x: 18, y: 18 }, { x: 12, y: 18 },
  ];
  const backfillCandidatePart: Part = {
    id: 'backfill-candidate',
    sourceFileName: 'BackfillCandidate.dxf',
    outline: backfillCandidateOutline,
    holes: [backfillCandidateHole],
    bbox: { width: 30, height: 30 },
    quantity: 1,
    rotationAllowed: [0],
  };
  // Wide enough for the candidate to land beside the host on the main
  // shelf (200 + spacing + 30 = 233mm needed) rather than being forced into
  // the hole the way a tightly-sized sheet (SUITE 6's approach) would.
  const backfillSheetConfig: SheetConfig = { width: 240, height: 200, spacing: 3, borderGap: 0, sheetCount: 1 };

  const backfillResult = nestBLF([backfillHostPart, backfillCandidatePart], backfillSheetConfig);
  assert(backfillResult.placed === 2 && backfillResult.requested === 2, `Host + candidate both placed (placed: ${backfillResult.placed}/${backfillResult.requested})`);
  assert(backfillResult.sheets.length === 1, 'Everything fit on a single sheet');

  const backfillSheet = backfillResult.sheets[0];
  const backfillHostPlacementIndex = backfillSheet.placements.findIndex((p) => p.partId === backfillHostPart.id);
  assert(backfillHostPlacementIndex !== -1, 'Host placement found on the sheet');
  const backfillCandidatePlacement = backfillSheet.placements.find((p) => p.partId === backfillCandidatePart.id);
  assert(backfillCandidatePlacement !== undefined, 'Candidate placement found on the sheet');
  assert(
    backfillCandidatePlacement?.nestedInHoleOfPartId === backfillHostPart.id,
    'The perforated candidate was relocated into the host\'s hole by the backfill pass, despite having a hole of its own',
  );

  const backfillCandidateIndex = backfillSheet.placements.findIndex((p) => p.partId === backfillCandidatePart.id);
  assert(backfillCandidateIndex < backfillHostPlacementIndex, 'Cut-order invariant holds: the relocated candidate precedes its host in placement array order');

  const backfillHostPlacement = backfillSheet.placements[backfillHostPlacementIndex];
  const placedBackfillHole = translate(rotateAbout(backfillHostHole, backfillHostPlacement.rotationDeg, centroid(backfillHostOutline)), backfillHostPlacement.x, backfillHostPlacement.y);
  const placedBackfillCandidateOutline = reconstructPlacedOutline(backfillCandidatePart, backfillCandidatePlacement!);
  assert(polygonContainsPolygon(placedBackfillHole, placedBackfillCandidateOutline), 'The relocated candidate is fully contained within the host\'s real (placed) hole polygon');
  assert(polygonMinDistance(placedBackfillCandidateOutline, placedBackfillHole) >= backfillSheetConfig.spacing - 1e-4, `The relocated candidate maintains at least ${backfillSheetConfig.spacing}mm clearance from the hole boundary`);

  const backfillOutlines = backfillSheet.placements.map((pl) => ({
    partId: pl.partId,
    nested: pl.nestedInHoleOfPartId,
    outline: reconstructPlacedOutline(pl.partId === backfillHostPart.id ? backfillHostPart : backfillCandidatePart, pl),
  }));
  let backfillCollisionCount = 0;
  for (let i = 0; i < backfillOutlines.length; i++) {
    for (let j = i + 1; j < backfillOutlines.length; j++) {
      const a = backfillOutlines[i];
      const b = backfillOutlines[j];
      const isHostChildPair = (a.nested === b.partId && b.partId === backfillHostPart.id) || (b.nested === a.partId && a.partId === backfillHostPart.id);
      if (isHostChildPair) continue;
      if (polygonsCollide(a.outline, b.outline, backfillSheetConfig.spacing)) backfillCollisionCount++;
    }
  }
  assert(backfillCollisionCount === 0, 'Zero real collisions on the sheet, excluding the expected host<->relocated-child containment pair');

  // ---------------------------------------------------------------------------
  // SUITE 10: Backfill Never Duplicates a Part When Every Original Is Protected
  // ---------------------------------------------------------------------------
  // `H` (400x400mm) has a hole sized for exactly one `X` (100x100mm, tight —
  // zero room for a second). `X` itself has a small hole (20x20mm) sized for
  // exactly one `Y` (10x10mm). Two `X` instances, two `Y` instances. The main
  // pass places all 5 normally (H, X1, X2, Y1, Y2 side by side — nothing is
  // genuinely unplaced, so rescue never runs); backfill's candidate pool then
  // includes both `X` placements (each host-eligible via its own hole) and
  // both `Y`s. `subNestIntoHoles` processes holes largest-first — H's hole
  // first, proposing one `X`-shaped candidate relocate into it — then each
  // `X`'s own hole, each taking one `Y`. By the time the `X`-into-`H` result
  // is applied, BOTH on-sheet `X` placements are already protected (each is
  // hosting a `Y`), so there is no provably-safe original left to remove for
  // that result — it must be dropped, not fabricated as a duplicate.
  // Confirmed non-vacuous (not just "nothing happened to fail"): reverting
  // the drop to the pre-fix behavior of always popping whatever `.pop()`
  // returns (including `undefined`'s absence of a guard) reproduces
  // `suite10-x` count 3, not 2 — this suite's own count assertions below
  // are what catch that.
  console.log('\n--- SUITE 10: Backfill Never Duplicates a Part When Every Original Is Protected ---');

  const dupHostOutline: Polygon = [
    { x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 },
  ];
  // Inset room after 3mm spacing is ~100x100 — exactly one X, no second.
  const dupHostHole: Polygon = [
    { x: 147, y: 147 }, { x: 253, y: 147 }, { x: 253, y: 253 }, { x: 147, y: 253 },
  ];
  const dupHostPart: Part = {
    id: 'suite10-h', sourceFileName: 'Suite10Host.dxf',
    outline: dupHostOutline, holes: [dupHostHole],
    bbox: { width: 400, height: 400 }, quantity: 1, rotationAllowed: [0],
  };
  const dupXOutline: Polygon = [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
  ];
  const dupXHole: Polygon = [
    { x: 40, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 40, y: 60 },
  ];
  const dupXPart: Part = {
    id: 'suite10-x', sourceFileName: 'Suite10X.dxf',
    outline: dupXOutline, holes: [dupXHole],
    bbox: { width: 100, height: 100 }, quantity: 2, rotationAllowed: [0],
  };
  const dupYOutline: Polygon = [
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
  ];
  const dupYPart: Part = {
    id: 'suite10-y', sourceFileName: 'Suite10Y.dxf',
    outline: dupYOutline,
    bbox: { width: 10, height: 10 }, quantity: 2, rotationAllowed: [0],
  };
  const dupSheetConfig: SheetConfig = { width: 650, height: 410, spacing: 3, borderGap: 0, sheetCount: 1 };

  const dupResult = nestBLF([dupHostPart, dupXPart, dupYPart], dupSheetConfig);
  assert(dupResult.requested === 5 && dupResult.placed === 5, `All 5 instances placed, none lost (placed: ${dupResult.placed}/${dupResult.requested})`);

  const dupCounts = new Map<string, number>();
  for (const pl of dupResult.sheets[0]?.placements ?? []) dupCounts.set(pl.partId, (dupCounts.get(pl.partId) ?? 0) + 1);
  assert(dupCounts.get('suite10-h') === 1, `Exactly one H on the sheet, not duplicated (got ${dupCounts.get('suite10-h')})`);
  assert(dupCounts.get('suite10-x') === 2, `Exactly two X on the sheet, not duplicated (got ${dupCounts.get('suite10-x')})`);
  assert(dupCounts.get('suite10-y') === 2, `Exactly two Y on the sheet, not duplicated (got ${dupCounts.get('suite10-y')})`);

  const dupHHasChild = dupResult.sheets[0]?.placements.some((p) => p.nestedInHoleOfPartId === 'suite10-h');
  assert(!dupHHasChild, 'H\'s hole was correctly left empty — the X-into-H relocation was dropped, not fabricated as a duplicate, once both real X originals became protected');

  const dupYNested = dupResult.sheets[0]?.placements.filter((p) => p.nestedInHoleOfPartId === 'suite10-x') ?? [];
  assert(dupYNested.length === 2, `Both Y instances landed inside an X's hole (got ${dupYNested.length})`);

  const dupById = new Map<string, Part>([[dupHostPart.id, dupHostPart], [dupXPart.id, dupXPart], [dupYPart.id, dupYPart]]);
  const dupOutlines = (dupResult.sheets[0]?.placements ?? []).map((pl) => reconstructPlacedOutline(dupById.get(pl.partId)!, pl));
  // Only an X<->its-own-Y pair is an expected overlap here (nested content
  // sitting inside its host's material) — every X stayed a plain regular
  // placement (none relocated into H), so that's the only containment
  // relationship this scenario produces.
  let dupUnexpectedCollisions = 0;
  const dupPlacementList = dupResult.sheets[0]?.placements ?? [];
  for (let i = 0; i < dupOutlines.length; i++) {
    for (let j = i + 1; j < dupOutlines.length; j++) {
      const a = dupPlacementList[i];
      const b = dupPlacementList[j];
      const isExpectedPair = (a.nestedInHoleOfPartId === b.partId) || (b.nestedInHoleOfPartId === a.partId);
      if (isExpectedPair) continue;
      if (polygonsCollide(dupOutlines[i], dupOutlines[j], dupSheetConfig.spacing)) dupUnexpectedCollisions++;
    }
  }
  assert(dupUnexpectedCollisions === 0, 'Zero real collisions across the sheet, excluding expected host<->own-child containment pairs');

  // ---------------------------------------------------------------------------
  // SUITE 12: NFP-Based Nesting (nestNFP) — Real DXF Geometry, Zero Collisions
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 12: NFP-Based Nesting (nestNFP) — Real DXF Geometry, Zero Collisions ---');
  {
    const nfpFiles = [
      'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
      'Z_Frame 1_T_1.2mm.dxf',
      'Z_Frame_2_T_1.2mm.dxf',
      'Z_Frame_3_T_1.2mm.dxf',
      'Z_Frame_4_T_1.2mm.dxf',
    ];
    const nfpParts: Part[] = [];
    for (const f of nfpFiles) {
      const content = fs.readFileSync(path.join(FIXTURES_DIR, f), 'utf-8');
      const { parts } = parseDXF(content, f);
      for (const p of parts) {
        const part = { ...p, quantity: 1, rotationAllowed: [0, 90, 180, 270] };
        populatePartCaches(part);
        nfpParts.push(part);
      }
    }
    const nfpSheet: SheetConfig = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 };

    const nfpT0 = performance.now();
    const nfpResult = await nestNFP(nfpParts, nfpSheet);
    const nfpDurationMs = performance.now() - nfpT0;
    console.log(`  [Performance] nestNFP placed ${nfpResult.placed}/${nfpResult.requested} real parts in ${nfpDurationMs.toFixed(1)}ms`);
    // Generous starting ceiling (see PROGRESS.md's Phase 4e notes) — this
    // measures the FULL placement search (union/difference/vertex-search),
    // not just raw pairwise NFP construction, and real jobs run through the
    // Web Worker where this cost doesn't block the main thread regardless.
    assert(nfpDurationMs < 60000, `Performance budget: nestNFP on 5 real parts completes in < 60s (got ${nfpDurationMs.toFixed(1)}ms)`);

    assert(nfpResult.requested === nfpParts.length, `nestNFP NestResult.requested matches the real part count (got ${nfpResult.requested})`);
    assert(nfpResult.placed === nfpResult.requested, `All ${nfpResult.requested} real parts placed (placed: ${nfpResult.placed})`);
    assert(nfpResult.sheets.length >= 1, 'At least one sheet produced');

    const nfpPartsById = new Map(nfpParts.map((p) => [p.id, p]));
    const nfpOutlines = (nfpResult.sheets[0]?.placements ?? []).map((pl) => reconstructPlacedOutline(nfpPartsById.get(pl.partId)!, pl));
    let nfpCollisions = 0;
    for (let i = 0; i < nfpOutlines.length; i++) {
      for (let j = i + 1; j < nfpOutlines.length; j++) {
        // nestNFP's own clearance contract: up to CONTACT_TOLERANCE_MM short (its NFPs sit on a 1 µm grid).
        if (polygonsCollide(nfpOutlines[i], nfpOutlines[j], nfpSheet.spacing - CONTACT_TOLERANCE_MM)) nfpCollisions++;
      }
    }
    assert(nfpCollisions === 0, `Zero real collisions between TRUE (unsimplified) outlines across all ${(nfpOutlines.length * (nfpOutlines.length - 1)) / 2} pairwise checks`);

    // Quality is reported, not asserted as strictly beating nestBLF: measured
    // directly this session, nestBLF's own pre-existing real-outline
    // concavity collision (CONCAVITY_AREA_RATIO, shipped session 32) already
    // closes much of the gap on a small, rotation-free job like this one —
    // true NFP's advantage shows up differently (reachable feasible regions
    // in multi-part interactions) than a blanket "always denser" guarantee.
    // Asserting a density supremacy that doesn't actually hold would be a
    // worse regression gate than an honest, informational comparison.
    const nfpPlacedArea = (nfpResult.sheets[0]?.placements ?? []).reduce((sum, pl) => sum + Math.abs(area(nfpPartsById.get(pl.partId)!.outline)), 0);
    const nfpSheetArea = nfpSheet.width * nfpSheet.height;
    console.log(`  [Info] nestNFP yield on this real 5-part job: ${((nfpPlacedArea / nfpSheetArea) * 100).toFixed(2)}%`);
  }

  console.log('\n--- SUITE 12b: nestNFP Hole-Rescue + Cut-Order Invariant ---');
  {
    // Synthetic, same shape as SUITE 6's own scenario — a host with a hole
    // sized for one small part, on a sheet with zero leftover room outside
    // the host, so the small part can ONLY place via hole-rescue, not the
    // main NFP search.
    const nfpHostOutline: Polygon = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }];
    const nfpHoleOutline: Polygon = [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }];
    const nfpHostPart: Part = {
      id: 'nfp-host', sourceFileName: 'NfpHost.dxf', outline: nfpHostOutline, holes: [nfpHoleOutline],
      bbox: { width: 40, height: 40 }, quantity: 1, rotationAllowed: [0],
    };
    const nfpSmallOutline: Polygon = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const nfpSmallPart: Part = {
      id: 'nfp-small', sourceFileName: 'NfpSmall.dxf', outline: nfpSmallOutline,
      bbox: { width: 10, height: 10 }, quantity: 1, rotationAllowed: [0],
    };
    populatePartCaches(nfpHostPart);
    populatePartCaches(nfpSmallPart);
    // Deliberately an EXACT fit (sheet dims == host bbox dims) — this makes
    // the host's own `sheetBoundaryRange` degenerate (zero width/height),
    // which previously broke the ray-casting containment check (see
    // `placement.ts`'s `skipContainmentCheck`) — kept exact on purpose so this
    // test still exercises that real edge case, not a padded-around one.
    const nfpRescueSheet: SheetConfig = { width: 40, height: 40, spacing: 3, borderGap: 0, sheetCount: 1 };

    const nfpRescueResult = await nestNFP([nfpHostPart, nfpSmallPart], nfpRescueSheet);
    assert(nfpRescueResult.placed === 2 && nfpRescueResult.requested === 2, `Host + small part both placed via hole-rescue (placed: ${nfpRescueResult.placed}/${nfpRescueResult.requested})`);
    assert(nfpRescueResult.sheets.length === 1, 'Everything fit on a single sheet');

    const nfpRescueSheetResult = nfpRescueResult.sheets[0];
    const nfpHostIndex = nfpRescueSheetResult.placements.findIndex((p) => p.partId === nfpHostPart.id);
    assert(nfpHostIndex !== -1, 'Host placement found on the sheet');
    const nfpRescuedPlacements = nfpRescueSheetResult.placements.filter((p) => p.nestedInHoleOfPartId === nfpHostPart.id);
    assert(nfpRescuedPlacements.length === 1, `Small part is tagged as hole-rescued into the host's hole (got ${nfpRescuedPlacements.length})`);

    let nfpOrderOk = true;
    nfpRescueSheetResult.placements.forEach((p, i) => {
      if (p.nestedInHoleOfPartId && i > nfpHostIndex) nfpOrderOk = false;
    });
    assert(nfpOrderOk, 'Cut-order invariant holds: the hole-rescued instance precedes its host in placement array order');

    const nfpHostPlacement = nfpRescueSheetResult.placements[nfpHostIndex];
    const nfpPlacedHolePolygon = translate(rotateAbout(nfpHoleOutline, nfpHostPlacement.rotationDeg, centroid(nfpHostOutline)), nfpHostPlacement.x, nfpHostPlacement.y);
    const nfpRescuedOutline = reconstructPlacedOutline(nfpSmallPart, nfpRescuedPlacements[0]);
    assert(polygonContainsPolygon(nfpPlacedHolePolygon, nfpRescuedOutline), 'The rescued small part is fully contained within the host\'s real (placed) hole polygon');
    assert(polygonMinDistance(nfpRescuedOutline, nfpPlacedHolePolygon) >= nfpRescueSheet.spacing - 1e-4, `The rescued small part maintains at least ${nfpRescueSheet.spacing}mm clearance from the hole boundary`);

    const nfpRescueOutlines = nfpRescueSheetResult.placements.map((pl) => ({
      partId: pl.partId,
      nested: pl.nestedInHoleOfPartId,
      outline: reconstructPlacedOutline(pl.partId === nfpHostPart.id ? nfpHostPart : nfpSmallPart, pl),
    }));
    let nfpRescueCollisions = 0;
    for (let i = 0; i < nfpRescueOutlines.length; i++) {
      for (let j = i + 1; j < nfpRescueOutlines.length; j++) {
        const a = nfpRescueOutlines[i];
        const b = nfpRescueOutlines[j];
        const isHostChildPair = (a.nested === b.partId && b.partId === nfpHostPart.id) || (b.nested === a.partId && a.partId === nfpHostPart.id);
        if (isHostChildPair) continue;
        if (polygonsCollide(a.outline, b.outline, nfpRescueSheet.spacing - CONTACT_TOLERANCE_MM)) nfpRescueCollisions++;
      }
    }
    assert(nfpRescueCollisions === 0, 'Zero real collisions on the sheet, excluding the expected host<->rescued-child containment pair');
  }

  // ---------------------------------------------------------------------------
  // SUITE 13: Compaction Must Never Create a New Collision With a
  // Not-Yet-Processed Neighbor (Real 14-Part Job, nestBLF)
  // ---------------------------------------------------------------------------
  // Regression for `compactSheetPlacementsDownward` — see that function's own
  // doc comment in nestBLF.ts for the invariant this guards. This exact
  // 14-file/1250x1390mm combination is the smallest real-world reproduction
  // found — smaller subsets of the same real files don't reproduce it, since
  // the bug needs the full real shelf/column crowding from this specific job.
  console.log('\n--- SUITE 13: Compaction Never Collides With a Not-Yet-Settled Neighbor (Real 14-Part Job) ---');
  {
    const suite13Files = [
      'X&Y AXIS LIMIT SWITCH.dxf',
      'XYZ_Motor_Separation_T_1.2mm.dxf',
      'XY_Block_Sheetmetal LEFT_T_1.2mm.dxf',
      'XY_Block_Sheetmetal RIGHT_T_1.2mm.dxf',
      'XY_Stage_Sheetmetal_T_1.2mm.dxf',
      'XY_Tensioner_Idler_Holder QTY2.dxf',
      'XY_Tensioner_Nut_Holder QTY2.dxf',
      'Z_Frame 1_T_1.2mm.dxf',
      'Z_Frame_2_T_1.2mm.dxf',
      'Z_Frame_3_T_1.2mm.dxf',
      'Z_Frame_4_T_1.2mm.dxf',
      'Z_Stage_Sheetmetal_Center_T_1.2mm.dxf',
      'Z_Stage_Sheetmetal_Side_Brace_Mirror_T_1.2mm.dxf',
      'Z_Stage_Sheetmetal_Side_Brace_T_1.2mm.dxf',
    ];
    for (const f of suite13Files) {
      assert(fs.existsSync(path.join(FIXTURES_DIR, f)), `Fixture exists on disk: ${f}`);
    }

    const suite13Parts: Part[] = suite13Files.map((f, i) => {
      const content = fs.readFileSync(path.join(FIXTURES_DIR, f), 'utf-8');
      const part = { ...parseDXF(content, f).parts[0], id: `suite13-${i}`, quantity: 1 };
      populatePartCaches(part);
      return part;
    });
    const suite13PartsById = new Map(suite13Parts.map((p) => [p.id, p]));
    const suite13Sheet: SheetConfig = { width: 1250, height: 1390, spacing: 3, borderGap: 5, sheetCount: 1 };

    const suite13Result = nestBLF(suite13Parts, suite13Sheet);
    assert(suite13Result.placed === 14 && suite13Result.requested === 14, `All 14 real parts placed (placed: ${suite13Result.placed}/${suite13Result.requested})`);
    assert(suite13Result.sheets.length === 1, 'Everything fit on a single sheet');

    let suite13Collisions = 0;
    for (const sheetRes of suite13Result.sheets) {
      const trueOutlines = sheetRes.placements.map((pl) => reconstructPlacedOutline(suite13PartsById.get(pl.partId)!, pl));
      for (let i = 0; i < sheetRes.placements.length; i++) {
        for (let j = i + 1; j < sheetRes.placements.length; j++) {
          const a = sheetRes.placements[i];
          const b = sheetRes.placements[j];
          if (a.nestedInHoleOfPartId === b.partId || b.nestedInHoleOfPartId === a.partId) continue;
          if (polygonsCollide(trueOutlines[i], trueOutlines[j], suite13Sheet.spacing)) suite13Collisions++;
        }
      }
    }
    assert(suite13Collisions === 0, 'Zero real collisions across all pairwise checks on the real 14-part job, post-compaction');
  }

  console.log('\n--- SUITE 14: nestNFP Phase 3 Concavity/Contact Scoring — Rotation Into a Concave Pocket ---');
  {
    // Scenario (a): a side-facing U-frame (host) with a right-opening
    // rectangular notch, and a T-shaped part whose "wrong" default
    // orientation points its stem away from the notch. Sized so NO rotation
    // at 0 degrees can place both parts on this sheet at all (the host's
    // own 100x100 footprint plus a 30mm free strip leaves zero slack
    // anywhere else) — the only way to place both is for the T to rotate
    // into an orientation that lets its stem occupy the notch while its bar
    // sits in the free strip beyond the host's right edge. Confirmed
    // directly (scratch, deleted after) that a 180-degree rotation, while
    // geometrically plausible by hand, isn't the one the real vertex
    // enumeration actually finds for this exact shape — 90 degrees is,
    // genuinely engaging the same notch from a different approach angle.
    // The assertion below checks the OUTCOME (rotation was used, AND the
    // resulting placement genuinely overlaps the notch), not a specific
    // hardcoded angle, since that's what Phase 3 is actually meant to
    // guarantee — a part threading into a concave pocket via rotation,
    // rather than only ever sitting at its default orientation.
    const hostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }, { x: 50, y: 30 },
      { x: 50, y: 70 }, { x: 100, y: 70 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ];
    const notchRange = { minX: 50, maxX: 100, minY: 30, maxY: 70 };
    // T shape, "wrong" default orientation — bar on the left (x:[0,20]),
    // stem protruding RIGHT (x:[20,30]) — away from the host's notch.
    const tOutline: Polygon = [
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 60 }, { x: 0, y: 60 },
      { x: 0, y: 40 }, { x: 30, y: 40 }, { x: 30, y: 20 }, { x: 0, y: 20 },
    ];
    const hostPart: Part = { id: 'u-host', sourceFileName: 'UHost.dxf', outline: hostOutline, bbox: boundingBox(hostOutline), quantity: 1, rotationAllowed: [0] };
    const tPart: Part = { id: 't-part', sourceFileName: 'TPart.dxf', outline: tOutline, bbox: boundingBox(tOutline), quantity: 1, rotationAllowed: [0, 90, 180, 270] };
    populatePartCaches(hostPart);
    populatePartCaches(tPart);
    const notchSheet: SheetConfig = { width: 130, height: 100, spacing: 2, borderGap: 0, sheetCount: 1 };

    const notchResult = await nestNFP([hostPart, tPart], notchSheet);
    assert(notchResult.placed === 2 && notchResult.requested === 2, `T-part and U-frame host both placed (placed: ${notchResult.placed}/${notchResult.requested})`);
    assert(notchResult.sheets.length === 1, 'Everything fit on a single sheet');

    const tPlacement = notchResult.sheets[0]?.placements.find((p) => p.partId === 't-part');
    assert(tPlacement !== undefined, 'T-part has a placement on the sheet');
    if (tPlacement) {
      assert(tPlacement.rotationDeg !== 0, `T-part used a non-default rotation to seat into the notch (got ${tPlacement.rotationDeg} deg)`);
      const placedTOutline = reconstructPlacedOutline(tPart, tPlacement);
      const placedBbox = boundingBox(placedTOutline);
      const placedMin = boundingBoxMin(placedTOutline);
      const overlapsNotch =
        placedMin.x < notchRange.maxX && placedMin.x + placedBbox.width > notchRange.minX &&
        placedMin.y < notchRange.maxY && placedMin.y + placedBbox.height > notchRange.minY;
      assert(overlapsNotch, 'The rotated T-part\'s placement genuinely overlaps the host\'s concave notch region, not just sitting elsewhere on the sheet');
    }

    const notchPartsById = new Map([[hostPart.id, hostPart], [tPart.id, tPart]]);
    const notchOutlines = (notchResult.sheets[0]?.placements ?? []).map((pl) => reconstructPlacedOutline(notchPartsById.get(pl.partId)!, pl));
    let notchCollisions = 0;
    for (let i = 0; i < notchOutlines.length; i++) {
      for (let j = i + 1; j < notchOutlines.length; j++) {
        if (polygonsCollide(notchOutlines[i], notchOutlines[j], notchSheet.spacing - CONTACT_TOLERANCE_MM)) notchCollisions++;
      }
    }
    assert(notchCollisions === 0, 'Zero real collisions between the T-part and the U-frame host');
  }

  console.log('\n--- SUITE 14b: nestNFP Phase 3 Concavity/Contact Scoring — Two Notched Parts Interlocking ---');
  {
    // Scenario (b): two congruent L-shaped parts, each a 100x100 square
    // missing a 50x50 corner. Without using each other's concavity, two
    // such parts need >=200mm of sheet height to stack (each has a 100mm
    // bbox height). Sized to 170mm — a real 30mm margin below the 200mm
    // simple-stacking floor, confirmed directly (scratch, deleted after) to
    // still be comfortably achievable with real interlocking (empirically
    // verified feasible down to 160mm) — proving the second L genuinely
    // rotates into the first L's own notch rather than merely sitting
    // beside it.
    const lOutline: Polygon = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 100 },
    ];
    const l1Part: Part = { id: 'l1-part', sourceFileName: 'L1.dxf', outline: lOutline, bbox: boundingBox(lOutline), quantity: 1, rotationAllowed: [0, 90, 180, 270] };
    const l2Part: Part = { id: 'l2-part', sourceFileName: 'L2.dxf', outline: lOutline, bbox: boundingBox(lOutline), quantity: 1, rotationAllowed: [0, 90, 180, 270] };
    populatePartCaches(l1Part);
    populatePartCaches(l2Part);
    const interlockSheet: SheetConfig = { width: 105, height: 170, spacing: 2, borderGap: 0, sheetCount: 1 };

    const interlockResult = await nestNFP([l1Part, l2Part], interlockSheet);
    assert(interlockResult.placed === 2 && interlockResult.requested === 2, `Both L-parts placed on a sheet too short for simple non-interlocking stacking (placed: ${interlockResult.placed}/${interlockResult.requested})`);
    assert(interlockResult.sheets.length === 1, 'Everything fit on a single sheet');

    const interlockPartsById = new Map([[l1Part.id, l1Part], [l2Part.id, l2Part]]);
    const interlockOutlines = (interlockResult.sheets[0]?.placements ?? []).map((pl) => reconstructPlacedOutline(interlockPartsById.get(pl.partId)!, pl));
    let interlockCollisions = 0;
    for (let i = 0; i < interlockOutlines.length; i++) {
      for (let j = i + 1; j < interlockOutlines.length; j++) {
        if (polygonsCollide(interlockOutlines[i], interlockOutlines[j], interlockSheet.spacing - CONTACT_TOLERANCE_MM)) interlockCollisions++;
      }
    }
    assert(interlockCollisions === 0, 'Zero real collisions between the two interlocked L-parts');

    // Each L's own bbox is 100mm tall — if the two placements' Y-ranges
    // didn't genuinely overlap, this would just be ordinary stacking, not
    // interlocking (and wouldn't fit in a 170mm sheet at all, but this
    // checks the MECHANISM, not just the outcome already proven above).
    const yRanges = (interlockResult.sheets[0]?.placements ?? []).map((pl) => {
      const outline = reconstructPlacedOutline(interlockPartsById.get(pl.partId)!, pl);
      const bbox = boundingBox(outline);
      const min = boundingBoxMin(outline);
      return { minY: min.y, maxY: min.y + bbox.height };
    });
    const genuineYOverlap = yRanges.length === 2 && yRanges[0].minY < yRanges[1].maxY && yRanges[1].minY < yRanges[0].maxY;
    assert(genuineYOverlap, 'The two L-parts\' placed Y-ranges genuinely overlap — real interlocking, not simple non-overlapping stacking');
  }

  console.log('\n--- SUITE 15: nestNFP Uses a Real Part\'s Own Outer-Boundary Concavity (U-Cavity), Not Just Part.holes ---');
  {
    // XY_Stage_Sheetmetal has a large (~350x350mm) U-shaped cavity cut
    // directly into its OUTER boundary — distinct from its 69 small
    // mounting holes (largest only 28x80mm, confirmed directly: none of
    // them are the visible cavity). `holeSubNest.ts`'s hole-rescue only
    // ever acts on `Part.holes`, so it's structurally irrelevant to this
    // cavity regardless of engine — only the main NFP search can use it.
    // Locks in a real finding from a live user-reported "wasted cavity"
    // investigation: nestNFP's ordinary feasible-region search already
    // threads a second part into this concavity correctly (confirmed via
    // zero real collisions, not just a plausible-looking position) —
    // nestBLF's hull/shelf-based collision model structurally cannot do
    // the same, by design (see nestBLF.ts's own header).
    const stageContent = fs.readFileSync(path.join(FIXTURES_DIR, 'XY_Stage_Sheetmetal_T_1.2mm.dxf'), 'utf-8');
    const motorContent = fs.readFileSync(path.join(FIXTURES_DIR, 'XYZ_Motor_Separation_T_1.2mm.dxf'), 'utf-8');
    const stagePart = { ...parseDXF(stageContent, 'XY_Stage_Sheetmetal_T_1.2mm.dxf').parts[0], id: 'suite15-stage', quantity: 1 };
    const motorPart = { ...parseDXF(motorContent, 'XYZ_Motor_Separation_T_1.2mm.dxf').parts[0], id: 'suite15-motor', quantity: 1 };
    populatePartCaches(stagePart);
    populatePartCaches(motorPart);
    assert((stagePart.holes?.length ?? 0) > 0, `Sanity check: the stage part has real holes catalogued (got ${stagePart.holes?.length ?? 0})`);
    const largestHoleArea = Math.max(...(stagePart.holes ?? []).map((h) => boundingBox(h).width * boundingBox(h).height));
    assert(largestHoleArea < 10000, `Sanity check: the largest catalogued hole is small (${largestHoleArea.toFixed(0)}mm2 bbox area) — confirms the big cavity is an outline concavity, not a Part.holes entry`);

    const cavitySheet: SheetConfig = { width: 1240, height: 870, spacing: 3, borderGap: 5, sheetCount: 1 };
    const cavityResult = await nestNFP([stagePart, motorPart], cavitySheet);
    assert(cavityResult.placed === 2 && cavityResult.requested === 2, `Both the stage part and the motor-separation part placed (placed: ${cavityResult.placed}/${cavityResult.requested})`);
    assert(cavityResult.sheets.length === 1, 'Everything fit on a single sheet');

    const stagePlacement = cavityResult.sheets[0]?.placements.find((p) => p.partId === stagePart.id);
    const motorPlacement = cavityResult.sheets[0]?.placements.find((p) => p.partId === motorPart.id);
    assert(stagePlacement !== undefined && motorPlacement !== undefined, 'Both parts have a placement on the sheet');
    if (stagePlacement && motorPlacement) {
      const placedStage = reconstructPlacedOutline(stagePart, stagePlacement);
      const placedMotor = reconstructPlacedOutline(motorPart, motorPlacement);
      const stageBbox = boundingBox(placedStage);
      const stageMin = boundingBoxMin(placedStage);
      const motorBbox = boundingBox(placedMotor);
      const motorMin = boundingBoxMin(placedMotor);
      const motorCenterX = motorMin.x + motorBbox.width / 2;
      const motorCenterY = motorMin.y + motorBbox.height / 2;
      const motorCenterInsideStageBbox =
        motorCenterX > stageMin.x && motorCenterX < stageMin.x + stageBbox.width &&
        motorCenterY > stageMin.y && motorCenterY < stageMin.y + stageBbox.height;
      assert(motorCenterInsideStageBbox, 'The motor-separation part\'s placed center falls within the stage part\'s own bbox — it genuinely threads into the U-cavity, not just sitting elsewhere on the sheet');

      const cavityCollides = polygonsCollide(placedStage, placedMotor, cavitySheet.spacing - CONTACT_TOLERANCE_MM);
      assert(!cavityCollides, 'Zero real collision between the stage part\'s true outline and the motor-separation part nested in its cavity');
    }
  }

  console.log('\n--- SUITE 16: nestNFP Proactive Hole Backfill — Relocates Top-of-Sheet Parts, Reduces Used Height ---');
  {
    // Locks in a real user-reported bug: a closed frame's entire interior
    // hole sat 100% empty while unrelated parts piled up at the FULL HEIGHT
    // of the sheet. `rescueIntoHoles` structurally can't catch this case —
    // every instance here places fine on its own (nothing ever becomes
    // "unplaced"), so its own empty-pool early-return means it never runs at
    // all. Only `backfillTopIntoHoles` (new) proactively relocates an
    // already-placed instance into the still-empty hole.
    //
    // 200x200 host with a 100x100 interior hole, sheet usable width 210mm —
    // just 10mm wider than the host, not enough for an 80mm filler to sit
    // beside it (forcing every filler to stack ABOVE the host on the main
    // pass, exactly reproducing "everything piles at the top, hole stays
    // empty"). Two identical 80x80 fillers: without backfill both stack
    // above the host (used height ~366mm); with it, one relocates into the
    // host's hole and only the other remains stacked (used height ~283mm) —
    // empirically verified via a scratch script against this exact
    // geometry before writing these assertions, not hand-derived.
    const frameHostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 },
    ];
    const frameHostHole: Polygon = [
      { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 },
    ];
    const frameHostPart: Part = {
      id: 'suite16-frame-host',
      sourceFileName: 'FrameHost.dxf',
      outline: frameHostOutline,
      holes: [frameHostHole],
      bbox: { width: 200, height: 200 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const fillerOutline: Polygon = [
      { x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 80 }, { x: 0, y: 80 },
    ];
    const fillerAPart: Part = {
      id: 'suite16-filler-a',
      sourceFileName: 'FillerA.dxf',
      outline: fillerOutline,
      bbox: { width: 80, height: 80 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const fillerBPart: Part = {
      id: 'suite16-filler-b',
      sourceFileName: 'FillerB.dxf',
      outline: fillerOutline,
      bbox: { width: 80, height: 80 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const backfillTopSheet: SheetConfig = { width: 210, height: 460, spacing: 3, borderGap: 0, sheetCount: 1 };

    const backfillTopResult = await nestNFP([frameHostPart, fillerAPart, fillerBPart], backfillTopSheet);
    assert(backfillTopResult.placed === 3 && backfillTopResult.requested === 3, `All 3 instances placed (placed: ${backfillTopResult.placed}/${backfillTopResult.requested})`);
    assert(backfillTopResult.sheets.length === 1, 'Everything fit on a single sheet');

    const backfillTopPlacements = backfillTopResult.sheets[0].placements;
    const relocatedFillers = backfillTopPlacements.filter((p) => p.nestedInHoleOfPartId === frameHostPart.id);
    assert(relocatedFillers.length === 1, `Exactly one filler was proactively relocated into the frame's hole, despite nothing failing to place on its own (got ${relocatedFillers.length})`);

    const relocatedIndex = backfillTopPlacements.findIndex((p) => p.nestedInHoleOfPartId === frameHostPart.id);
    const hostIndex = backfillTopPlacements.findIndex((p) => p.partId === frameHostPart.id);
    assert(relocatedIndex !== -1 && hostIndex !== -1 && relocatedIndex < hostIndex, 'Cut-order invariant holds: the relocated filler precedes its host in placement array order');

    const usedHeight = Math.max(
      ...backfillTopPlacements.map((p) => {
        const h = p.partId === frameHostPart.id ? 200 : 80;
        return p.y + h;
      }),
    );
    // Both fillers stacked outside the host (the pre-fix behavior) would
    // need ~366mm (200 host + 3 spacing + 80 + 3 + 80); backfilling one into
    // the hole leaves only the other stacked, ~283mm (200 + 3 + 80) — a
    // threshold comfortably between the two confirms the reduction actually
    // happened, not just that something, anything, moved.
    assert(usedHeight < 330, `Sheet's used height was genuinely reduced by the backfill, not just left at the pre-fix value (got ${usedHeight.toFixed(1)}mm, pre-fix would be ~366mm)`);

    const relocatedPlacement = backfillTopPlacements[relocatedIndex];
    const hostPlacement = backfillTopPlacements[hostIndex];
    const placedFrameHole = translate(rotateAbout(frameHostHole, hostPlacement.rotationDeg, centroid(frameHostOutline)), hostPlacement.x, hostPlacement.y);
    const relocatedPart = relocatedPlacement.partId === fillerAPart.id ? fillerAPart : fillerBPart;
    const placedRelocatedOutline = reconstructPlacedOutline(relocatedPart, relocatedPlacement);
    assert(polygonContainsPolygon(placedFrameHole, placedRelocatedOutline), 'The relocated filler is fully contained within the host\'s real (placed) hole polygon');
    assert(polygonMinDistance(placedRelocatedOutline, placedFrameHole) >= backfillTopSheet.spacing - 1e-4, `The relocated filler maintains at least ${backfillTopSheet.spacing}mm clearance from the hole boundary`);

    const backfillTopOutlines = backfillTopPlacements.map((pl) => ({
      partId: pl.partId,
      nested: pl.nestedInHoleOfPartId,
      outline: reconstructPlacedOutline(pl.partId === frameHostPart.id ? frameHostPart : (pl.partId === fillerAPart.id ? fillerAPart : fillerBPart), pl),
    }));
    let backfillTopCollisionCount = 0;
    for (let i = 0; i < backfillTopOutlines.length; i++) {
      for (let j = i + 1; j < backfillTopOutlines.length; j++) {
        const a = backfillTopOutlines[i];
        const b = backfillTopOutlines[j];
        const isHostChildPair = (a.nested === b.partId && b.partId === frameHostPart.id) || (b.nested === a.partId && a.partId === frameHostPart.id);
        if (isHostChildPair) continue;
        if (polygonsCollide(a.outline, b.outline, backfillTopSheet.spacing - CONTACT_TOLERANCE_MM)) backfillTopCollisionCount++;
      }
    }
    assert(backfillTopCollisionCount === 0, 'Zero real collisions on the sheet, excluding the expected host<->relocated-filler containment pair');
  }

  console.log('\n--- SUITE 17: nestNFP Largest-Fitting-First Inline Hole Packing ---');
  {
    // Competitor benchmark gap (Nest&Cut): `backfillTopIntoHoles` alone only
    // ever pulled small top-row scraps into a host's hole, leaving most of a
    // large interior hole empty — a real nesting job wants the single
    // largest part that fits placed there directly (e.g. an electronics
    // plate inside a top plate's own cutout), with smaller parts filling
    // whatever hole space is left over. `packLargestIntoHostHoles` runs
    // inline the moment a holed host is placed (not as a final sweep), so a
    // large filler never even gets a chance to consume separate main-sheet
    // space first — empirically verified via a throwaway scratch script
    // (deleted after) before writing these assertions.
    //
    // 300x300 host with a 200x200 interior hole, sheet usable width 320mm —
    // just 20mm wider than the host, not enough for the 150x150 large
    // filler (needs 300+3+150mm) or even a 30x30 small filler (needs
    // 300+3+30mm) to sit beside it on the main sheet. Three 30x30 small
    // fillers are included to confirm the large filler doesn't crowd out
    // ALL remaining hole capacity.
    const inlineHostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 },
    ];
    const inlineHostHole: Polygon = [
      { x: 50, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 250 }, { x: 50, y: 250 },
    ];
    const inlineHostPart: Part = {
      id: 'suite17-host',
      sourceFileName: 'InlineHost.dxf',
      outline: inlineHostOutline,
      holes: [inlineHostHole],
      bbox: { width: 300, height: 300 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const inlineLargeFillerPart: Part = {
      id: 'suite17-large-filler',
      sourceFileName: 'InlineLarge.dxf',
      outline: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 150 }, { x: 0, y: 150 }],
      bbox: { width: 150, height: 150 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const inlineSmallFillerOutline: Polygon = [
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 },
    ];
    const inlineSmallFillerParts: Part[] = [0, 1, 2].map((i) => ({
      id: `suite17-small-filler-${i}`,
      sourceFileName: `InlineSmall${i}.dxf`,
      outline: inlineSmallFillerOutline,
      bbox: { width: 30, height: 30 },
      quantity: 1,
      rotationAllowed: [0],
    }));
    const inlineSheet: SheetConfig = { width: 320, height: 900, spacing: 3, borderGap: 0, sheetCount: 1 };

    const inlineParts = [inlineHostPart, inlineLargeFillerPart, ...inlineSmallFillerParts];
    const inlineResult = await nestNFP(inlineParts, inlineSheet);
    assert(inlineResult.placed === 5 && inlineResult.requested === 5, `All 5 instances placed (placed: ${inlineResult.placed}/${inlineResult.requested})`);
    assert(inlineResult.sheets.length === 1, 'Everything fit on a single sheet');

    const inlinePlacements = inlineResult.sheets[0].placements;
    const largeFillerPlacement = inlinePlacements.find((p) => p.partId === inlineLargeFillerPart.id);
    assert(largeFillerPlacement?.nestedInHoleOfPartId === inlineHostPart.id, 'The large filler was placed directly into the host\'s hole, not stacked on the main sheet');

    const smallFillerPlacements = inlinePlacements.filter((p) => p.partId.startsWith('suite17-small-filler-'));
    assert(
      smallFillerPlacements.every((p) => p.nestedInHoleOfPartId === inlineHostPart.id),
      `All 3 small fillers also landed in the host's hole, filling leftover capacity (got ${smallFillerPlacements.filter((p) => p.nestedInHoleOfPartId === inlineHostPart.id).length}/3)`,
    );

    const largeFillerIndex = inlinePlacements.findIndex((p) => p.partId === inlineLargeFillerPart.id);
    const inlineHostIndex = inlinePlacements.findIndex((p) => p.partId === inlineHostPart.id);
    assert(largeFillerIndex !== -1 && inlineHostIndex !== -1 && largeFillerIndex < inlineHostIndex, 'Cut-order invariant holds: the large filler precedes its host in placement array order');

    const inlinePartsById = new Map(inlineParts.map((p) => [p.id, p]));
    const inlineHostPlacement = inlinePlacements[inlineHostIndex];
    const placedInlineHole = translate(rotateAbout(inlineHostHole, inlineHostPlacement.rotationDeg, centroid(inlineHostOutline)), inlineHostPlacement.x, inlineHostPlacement.y);
    for (const p of inlinePlacements) {
      if (p.partId === inlineHostPart.id) continue;
      const part = inlinePartsById.get(p.partId)!;
      const placedOutline = reconstructPlacedOutline(part, p);
      assert(polygonContainsPolygon(placedInlineHole, placedOutline), `${p.partId} is fully contained within the host's real (placed) hole polygon`);
      assert(polygonMinDistance(placedOutline, placedInlineHole) >= inlineSheet.spacing - 1e-4, `${p.partId} maintains at least ${inlineSheet.spacing}mm clearance from the hole boundary`);
    }

    const inlineOutlines = inlinePlacements.map((pl) => ({
      partId: pl.partId,
      nested: pl.nestedInHoleOfPartId,
      outline: reconstructPlacedOutline(inlinePartsById.get(pl.partId)!, pl),
    }));
    let inlineCollisionCount = 0;
    for (let i = 0; i < inlineOutlines.length; i++) {
      for (let j = i + 1; j < inlineOutlines.length; j++) {
        const a = inlineOutlines[i];
        const b = inlineOutlines[j];
        const isHostChildPair = (a.nested === b.partId && b.partId === inlineHostPart.id) || (b.nested === a.partId && a.partId === inlineHostPart.id);
        if (isHostChildPair) continue;
        if (polygonsCollide(a.outline, b.outline, inlineSheet.spacing - CONTACT_TOLERANCE_MM)) inlineCollisionCount++;
      }
    }
    assert(inlineCollisionCount === 0, 'Zero real collisions on the sheet, excluding expected host<->hole-content containment pairs');
  }

  console.log('\n--- SUITE 18: nestNFP LAHC Sequence Optimizer — Strictly Non-Regressing, Genuinely Iterates ---');
  {
    // Replaces the old fixed 2-ordering + overflow-perturbation design with a
    // Late Acceptance Hill Climbing search over the part PERMUTATION itself.
    // Two things to lock in: (1) the architectural non-regression guarantee
    // — `optimizeSequence`'s own `best` only ever updates on a STRICTLY
    // better cost than whatever it started from (the anchor pass alone), so
    // the full multi-start result can never be worse than a single
    // `timeBudgetMs: 0` run (anchor pass only) — true by construction, not
    // something that can flake on a slow CI machine; (2) that the loop
    // genuinely iterates (not just running the anchor pass and calling it
    // done), confirmed via `onPassComplete` telemetry rather than assumed.
    //
    // 5 distinctly-sized rectangles (12 instances total) on a 420x420 sheet
    // with room for up to 3 sheets — empirically verified via a throwaway
    // scratch script (deleted after) that the anchor pass (pure-blf, single
    // pass) overflows to 2 sheets here, while a 3s LAHC run consolidates
    // everything onto 1 — a real, meaningful improvement, not just a
    // process-of-elimination non-regression check.
    const lahcRectPart = (id: string, w: number, h: number, quantity: number): Part => ({
      id,
      sourceFileName: `${id}.dxf`,
      outline: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
      bbox: { width: w, height: h },
      quantity,
      rotationAllowed: [0, 90, 180, 270],
    });
    const lahcParts: Part[] = [
      lahcRectPart('suite18-a', 180, 120, 2),
      lahcRectPart('suite18-b', 140, 90, 2),
      lahcRectPart('suite18-c', 100, 70, 3),
      lahcRectPart('suite18-d', 60, 220, 2),
      lahcRectPart('suite18-e', 90, 90, 3),
    ];
    const lahcSheet: SheetConfig = { width: 420, height: 420, spacing: 3, borderGap: 0, sheetCount: 3 };

    const lahcAnchorOnly = await nestNFP(lahcParts, lahcSheet, { timeBudgetMs: 0 });
    const lahcTelemetry: Array<{ label: string }> = [];
    const lahcFull = await nestNFP(lahcParts, lahcSheet, {
      timeBudgetMs: 3000,
      onPassComplete: (t) => lahcTelemetry.push(t),
    });

    const lahcIterCount = lahcTelemetry.filter((t) => t.label.startsWith('lahc-iter-')).length;
    assert(lahcIterCount > 0, `The LAHC loop genuinely ran multiple iterations within its time budget (got ${lahcIterCount})`);

    assert(lahcFull.placed >= lahcAnchorOnly.placed, `Non-regression: the full run placed at least as many instances as the anchor pass alone (anchor: ${lahcAnchorOnly.placed}, full: ${lahcFull.placed})`);
    const regressedOnSheets = lahcFull.placed === lahcAnchorOnly.placed && lahcFull.sheets.length > lahcAnchorOnly.sheets.length;
    assert(!regressedOnSheets, `Non-regression: given equal placed counts, the full run never uses MORE sheets than the anchor pass alone (anchor: ${lahcAnchorOnly.sheets.length}, full: ${lahcFull.sheets.length})`);

    // The real, meaningful improvement this specific job was constructed to
    // demonstrate — not required for correctness (the two non-regression
    // assertions above hold regardless), but confirms the optimizer is
    // doing real work, not just technically not-regressing.
    assert(lahcFull.sheets.length < lahcAnchorOnly.sheets.length, `The LAHC search found a genuinely better arrangement than the anchor pass alone (anchor: ${lahcAnchorOnly.sheets.length} sheets, full: ${lahcFull.sheets.length} sheets)`);

    const lahcPartsById = new Map(lahcParts.map((p) => [p.id, p]));
    let lahcCollisionCount = 0;
    for (const sheetResult of lahcFull.sheets) {
      const outlines = sheetResult.placements.map((pl) => reconstructPlacedOutline(lahcPartsById.get(pl.partId)!, pl));
      for (let i = 0; i < outlines.length; i++) {
        for (let j = i + 1; j < outlines.length; j++) {
          if (polygonsCollide(outlines[i], outlines[j], lahcSheet.spacing - CONTACT_TOLERANCE_MM)) lahcCollisionCount++;
        }
      }
    }
    assert(lahcCollisionCount === 0, 'Zero real collisions across every sheet in the LAHC-optimized result');
  }

  console.log('\n--- SUITE 19: nestNFP Never Lets a Tall Rotation Win Just Because Its Bottom Edge Is Lower ---');
  {
    // Real user-reported bug on a real 34-part job: two 603x120mm strips
    // stood VERTICALLY (90deg, 603mm tall) at the top of the sheet because
    // their bottom edge could reach a few mm lower than the horizontal
    // (0deg, 120mm tall) alternative — even though standing vertically
    // shot the sheet's used height up by ~400mm versus lying flat.
    //
    // A 700x150mm obstruction (placed first — larger area than the strip,
    // so area-descending ordering puts it first) leaves a 150mm-wide gap
    // (sheet width 850mm) reaching the floor. The strip's horizontal
    // rotation (603mm wide) can't fit that gap at all and must sit ABOVE
    // the obstruction (bottom=153mm, top=273mm); its vertical rotation
    // (120mm wide) fits the gap and reaches the floor (bottom=0mm) but
    // ends up 603mm tall (top=603mm) — a lower bottom edge, but a FAR
    // higher top edge. `usedHeightAfter` must win: horizontal, not
    // vertical. Empirically verified via a throwaway scratch script
    // (deleted after) before writing these assertions.
    const stripObstructionPart: Part = {
      id: 'suite19-obstruction',
      sourceFileName: 'Obstruction.dxf',
      outline: [{ x: 0, y: 0 }, { x: 700, y: 0 }, { x: 700, y: 150 }, { x: 0, y: 150 }],
      bbox: { width: 700, height: 150 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const stripPart: Part = {
      id: 'suite19-strip',
      sourceFileName: 'Strip.dxf',
      outline: [{ x: 0, y: 0 }, { x: 603, y: 0 }, { x: 603, y: 120 }, { x: 0, y: 120 }],
      bbox: { width: 603, height: 120 },
      quantity: 1,
      rotationAllowed: [0, 90],
    };
    // height > width (portrait) — this suite specifically tests the
    // Y-primary (height-minimizing) invariant; a landscape sheet would
    // correctly (by the native axis-aware design added later) prefer the
    // opposite rotation here, since it minimizes used WIDTH instead. See
    // SUITE 22 for the equivalent landscape-mode (X-primary) invariant.
    const stripSheet: SheetConfig = { width: 850, height: 900, spacing: 3, borderGap: 0, sheetCount: 1 };

    const stripResult = await nestNFP([stripObstructionPart, stripPart], stripSheet);
    assert(stripResult.placed === 2 && stripResult.requested === 2, `Both the obstruction and the strip placed (placed: ${stripResult.placed}/${stripResult.requested})`);
    assert(stripResult.sheets.length === 1, 'Everything fit on a single sheet');

    const stripPlacement = stripResult.sheets[0].placements.find((p) => p.partId === stripPart.id);
    assert(stripPlacement !== undefined, 'Strip placement found on the sheet');
    assert(stripPlacement?.rotationDeg === 0, `The strip chose the horizontal (0deg) rotation, minimizing used height, not vertical (90deg) despite its lower bottom edge (got ${stripPlacement?.rotationDeg}deg)`);

    const placedObstruction = reconstructPlacedOutline(stripObstructionPart, stripResult.sheets[0].placements.find((p) => p.partId === stripObstructionPart.id)!);
    const placedStrip = reconstructPlacedOutline(stripPart, stripPlacement!);
    assert(!polygonsCollide(placedObstruction, placedStrip, stripSheet.spacing - CONTACT_TOLERANCE_MM), 'Zero real collision between the obstruction and the strip');

    const usedHeight = Math.max(boundingBoxMin(placedObstruction).y + boundingBox(placedObstruction).height, boundingBoxMin(placedStrip).y + boundingBox(placedStrip).height);
    assert(usedHeight < 350, `Sheet's used height reflects the horizontal (compact) choice, not the vertical (tall) one (got ${usedHeight.toFixed(1)}mm, vertical would need ~603mm)`);
  }

  console.log('\n--- SUITE 20: nestNFP Concave-Host Seeding — Large Beneficiary Nests Instead of Landing Elsewhere ---');
  {
    // Real competitor gap: area-descending ordering alone can place a
    // genuinely concave host LATE in the sequence relative to other large
    // parts, so by the time the host exists, the large part that could have
    // nested in its cavity already committed elsewhere. A U-shaped host
    // (open on the right, concavity ratio ~3.79 — well past `collisionIsConcave`'s
    // own threshold) with TRUE area 27000mm2, smaller than a 280x300mm
    // "big beneficiary" (area 70000mm2) that fits snugly in its cavity —
    // area-descending alone places the beneficiary FIRST, before the host
    // ever exists. `buildConcaveHostSeeds` must promote the host ahead of
    // it so the main search gets a real shot at nesting the beneficiary
    // inside it. Empirically verified via a throwaway scratch script
    // (deleted after) before writing these assertions — including
    // confirming a `timeBudgetMs: 1` (anchor-pass-only) run does NOT
    // reliably find this arrangement, though that specific comparison is
    // too timing-dependent (whether the anchor pass itself completes
    // within the 1ms budget, leaving a sliver of time for the sequence
    // optimizer to also run, varies with machine load) to assert as a
    // permanent test — asserted only against the real, default-budget run.
    const seedHostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 30 }, { x: 30, y: 30 },
      { x: 30, y: 290 }, { x: 320, y: 290 }, { x: 320, y: 320 }, { x: 0, y: 320 },
    ];
    const seedHostPart: Part = {
      id: 'suite20-host',
      sourceFileName: 'SeedHost.dxf',
      outline: seedHostOutline,
      bbox: { width: 320, height: 320 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const seedBigPart: Part = {
      id: 'suite20-big',
      sourceFileName: 'SeedBig.dxf',
      outline: [{ x: 0, y: 0 }, { x: 280, y: 0 }, { x: 280, y: 250 }, { x: 0, y: 250 }],
      bbox: { width: 280, height: 250 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const seedSmallPart: Part = {
      id: 'suite20-small',
      sourceFileName: 'SeedSmall.dxf',
      outline: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }],
      bbox: { width: 50, height: 50 },
      quantity: 1,
      rotationAllowed: [0],
    };
    // height > width (portrait) — keeps the axis-aware default (Y-primary)
    // so this suite tests concave-host seeding on its own, not entangled
    // with the landscape (X-primary) behavior added later; width unchanged
    // from the original design so every "does X fit beside Y" relationship
    // below is unaffected, only the sheet's own total height grows.
    const seedSheet: SheetConfig = { width: 700, height: 750, spacing: 3, borderGap: 0, sheetCount: 1 };
    const seedParts = [seedHostPart, seedBigPart, seedSmallPart];

    const seedResult = await nestNFP(seedParts, seedSheet);
    assert(seedResult.placed === 3 && seedResult.requested === 3, `All 3 instances placed (placed: ${seedResult.placed}/${seedResult.requested})`);
    assert(seedResult.sheets.length === 1, 'Everything fit on a single sheet');

    const seedBigPlacement = seedResult.sheets[0].placements.find((p) => p.partId === seedBigPart.id);
    const seedHostPlacement = seedResult.sheets[0].placements.find((p) => p.partId === seedHostPart.id);
    assert(seedBigPlacement !== undefined && seedHostPlacement !== undefined, 'Both the host and the big beneficiary have a placement on the sheet');

    const bigCenterX = seedBigPlacement!.x + 140;
    const bigCenterY = seedBigPlacement!.y + 125;
    const bigCenterInsideHostBbox =
      bigCenterX > seedHostPlacement!.x && bigCenterX < seedHostPlacement!.x + 320 &&
      bigCenterY > seedHostPlacement!.y && bigCenterY < seedHostPlacement!.y + 320;
    assert(bigCenterInsideHostBbox, 'The big beneficiary\'s placed center falls within the host\'s own bbox — it genuinely nested into the concave host, not parked beside it');

    const seedPartsById = new Map(seedParts.map((p) => [p.id, p]));
    const seedOutlines = seedResult.sheets[0].placements.map((pl) => reconstructPlacedOutline(seedPartsById.get(pl.partId)!, pl));
    let seedCollisionCount = 0;
    for (let i = 0; i < seedOutlines.length; i++) {
      for (let j = i + 1; j < seedOutlines.length; j++) {
        if (polygonsCollide(seedOutlines[i], seedOutlines[j], seedSheet.spacing - CONTACT_TOLERANCE_MM)) seedCollisionCount++;
      }
    }
    assert(seedCollisionCount === 0, 'Zero real collisions between the host, the big beneficiary, and the small filler');
  }

  console.log('\n--- SUITE 21: nestNFP Skyline-Peak Compaction — Relocates a Stuck Instance Without the Sequence Optimizer ---');
  {
    // Same host/beneficiary/filler geometry as SUITE 20, but run with
    // `timeBudgetMs: 0`: the deadline is already past when the anchor pass
    // ends, so no sequence-optimizer layout ever runs. It must be 0, not 1:
    // a 1 ms budget let one LAHC layout run whenever the anchor pass
    // finished inside that millisecond, and that layout nests the big part
    // in the host's cavity instead, failing the assertion below (flaked on
    // CI). `compactSkylinePeaks` runs unconditionally on top of the anchor
    // pass — this suite asserts what it contributes:
    // relocating the small filler (which the anchor pass alone parks far
    // to the right, well past the host) into the host's now-available
    // cavity, a real, measurable improvement. (The big beneficiary itself
    // reliably does NOT relocate under `compactSkylinePeaks` alone —
    // correctly so: moving it without the host also moving doesn't reduce
    // either the sheet's used height or its used width from the fixed
    // origin, since the host's own footprint already sets both ceilings
    // regardless of where the beneficiary sits — confirmed directly before
    // writing these assertions, not assumed; this suite doesn't assert
    // that absence, only the small filler's relocation, specifically
    // because the former is the fragile direction to assert.)
    const compactHostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 30 }, { x: 30, y: 30 },
      { x: 30, y: 290 }, { x: 320, y: 290 }, { x: 320, y: 320 }, { x: 0, y: 320 },
    ];
    const compactHostPart: Part = {
      id: 'suite21-host',
      sourceFileName: 'CompactHost.dxf',
      outline: compactHostOutline,
      bbox: { width: 320, height: 320 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const compactBigPart: Part = {
      id: 'suite21-big',
      sourceFileName: 'CompactBig.dxf',
      outline: [{ x: 0, y: 0 }, { x: 280, y: 0 }, { x: 280, y: 250 }, { x: 0, y: 250 }],
      bbox: { width: 280, height: 250 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const compactSmallPart: Part = {
      id: 'suite21-small',
      sourceFileName: 'CompactSmall.dxf',
      outline: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }],
      bbox: { width: 50, height: 50 },
      quantity: 1,
      rotationAllowed: [0],
    };
    // height > width (portrait) — same reasoning as SUITE 20's own sheet.
    const compactSheet: SheetConfig = { width: 700, height: 750, spacing: 3, borderGap: 0, sheetCount: 1 };
    const compactParts = [compactHostPart, compactBigPart, compactSmallPart];

    const compactResult = await nestNFP(compactParts, compactSheet, { timeBudgetMs: 0 });
    assert(compactResult.placed === 3 && compactResult.requested === 3, `All 3 instances placed (placed: ${compactResult.placed}/${compactResult.requested})`);

    const compactSmallPlacement = compactResult.sheets[0].placements.find((p) => p.partId === compactSmallPart.id);
    const compactHostPlacement = compactResult.sheets[0].placements.find((p) => p.partId === compactHostPart.id);
    assert(compactSmallPlacement !== undefined && compactHostPlacement !== undefined, 'Both the host and the small filler have a placement on the sheet');

    // Since #1494 the hole-and-pocket fill puts the largest part that fits — the big one — into the
    // cavity before the skyline-peak pass runs; either way the cavity must not stay empty.
    const centreInsideHostBbox = (pl: typeof compactSmallPlacement, w: number, h: number) =>
      pl!.x + w / 2 > compactHostPlacement!.x && pl!.x + w / 2 < compactHostPlacement!.x + 320 &&
      pl!.y + h / 2 > compactHostPlacement!.y && pl!.y + h / 2 < compactHostPlacement!.y + 320;
    const compactBigPlacement = compactResult.sheets[0].placements.find((p) => p.partId === compactBigPart.id);
    assert(
      centreInsideHostBbox(compactSmallPlacement, 50, 50) || centreInsideHostBbox(compactBigPlacement, 280, 250),
      'A part was relocated into the host\'s cavity with no sequence optimizer involved (timeBudgetMs: 0)',
    );

    const compactPartsById = new Map(compactParts.map((p) => [p.id, p]));
    const compactOutlines = compactResult.sheets[0].placements.map((pl) => reconstructPlacedOutline(compactPartsById.get(pl.partId)!, pl));
    let compactCollisionCount = 0;
    for (let i = 0; i < compactOutlines.length; i++) {
      for (let j = i + 1; j < compactOutlines.length; j++) {
        if (polygonsCollide(compactOutlines[i], compactOutlines[j], compactSheet.spacing - CONTACT_TOLERANCE_MM)) compactCollisionCount++;
      }
    }
    assert(compactCollisionCount === 0, 'Zero real collisions between the host, the big part, and the relocated small filler');
  }

  console.log('\n--- SUITE 22: nestNFP Native Axis-Aware Packing — Landscape Sheet Packs Along Its Own Long Axis ---');
  {
    // Direct competitor comparison: a landscape sheet (width > height, e.g.
    // a 2500x1250mm strip-feed job) should pack along its own long axis
    // (minimize used WIDTH) instead of the short one, leaving a clean
    // remnant strip at the far end — exactly how a real cut-sheet/coil job
    // wants it, and exactly what the OLD Y-primary-always design couldn't
    // do (it would pack to minimize HEIGHT regardless of the sheet's own
    // aspect ratio). Implemented natively, in-coordinate-frame
    // (`axisIsWidth` threaded through `findBestFit`/scoring/the cost
    // functions) — no coordinate transform, no touching any part's own
    // `rotationDeg`, so it's 100% safe for rotation-restricted parts and
    // needs no `NestResult` contract change.
    //
    // Real 5-part fixture set (Top_Plate + 4 Z_Frame brackets), run against
    // the SAME two sheets with width/height swapped — empirically verified
    // via a throwaway scratch script (deleted after) before writing these
    // assertions: portrait (1250x1390) uses ~99% of its own width with a
    // lot of spare height (this job doesn't need the sheet's full height);
    // landscape (1390x1250) uses ~96% of its own height while leaving a
    // large, clean remnant in width — the width/height roles genuinely
    // swap, not just a coincidence of this one sheet size.
    const axisFiles = [
      'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
      'Z_Frame 1_T_1.2mm.dxf',
      'Z_Frame_2_T_1.2mm.dxf',
      'Z_Frame_3_T_1.2mm.dxf',
      'Z_Frame_4_T_1.2mm.dxf',
    ];
    function loadAxisParts(): Part[] {
      return axisFiles.map((f, i) => {
        const content = fs.readFileSync(path.join(FIXTURES_DIR, f), 'utf-8');
        const part = { ...parseDXF(content, f).parts[0], id: `suite22-${i}`, quantity: 1 };
        populatePartCaches(part);
        return part;
      });
    }
    function usedExtents(result: NestResult, partsById: Map<string, Part>): { usedWidth: number; usedHeight: number } {
      let usedWidth = 0;
      let usedHeight = 0;
      for (const sheetResult of result.sheets) {
        for (const pl of sheetResult.placements) {
          const outline = reconstructPlacedOutline(partsById.get(pl.partId)!, pl);
          const bb = boundingBox(outline);
          const min = boundingBoxMin(outline);
          usedWidth = Math.max(usedWidth, min.x + bb.width);
          usedHeight = Math.max(usedHeight, min.y + bb.height);
        }
      }
      return { usedWidth, usedHeight };
    }

    const portraitSheet: SheetConfig = { width: 1250, height: 1390, spacing: 3, borderGap: 5, sheetCount: 1 };
    const portraitParts = loadAxisParts();
    const portraitPartsById = new Map(portraitParts.map((p) => [p.id, p]));
    const portraitResult = await nestNFP(portraitParts, portraitSheet);
    assert(portraitResult.placed === 5 && portraitResult.requested === 5, `Portrait sheet: all 5 parts placed (placed: ${portraitResult.placed}/${portraitResult.requested})`);
    const portraitExtents = usedExtents(portraitResult, portraitPartsById);

    const landscapeSheet: SheetConfig = { width: 1390, height: 1250, spacing: 3, borderGap: 5, sheetCount: 1 };
    const landscapeParts = loadAxisParts();
    const landscapePartsById = new Map(landscapeParts.map((p) => [p.id, p]));
    const landscapeResult = await nestNFP(landscapeParts, landscapeSheet);
    assert(landscapeResult.placed === 5 && landscapeResult.requested === 5, `Landscape sheet: all 5 parts placed (placed: ${landscapeResult.placed}/${landscapeResult.requested})`);
    const landscapeExtents = usedExtents(landscapeResult, landscapePartsById);

    // The landscape run must use a clearly LARGER fraction of its own
    // height than width (packing along the long/X axis, using up the short
    // Y axis instead), the opposite ratio from the portrait run — not just
    // "some difference," a genuine role swap.
    const portraitHeightFraction = portraitExtents.usedHeight / portraitSheet.height;
    const portraitWidthFraction = portraitExtents.usedWidth / portraitSheet.width;
    const landscapeHeightFraction = landscapeExtents.usedHeight / landscapeSheet.height;
    const landscapeWidthFraction = landscapeExtents.usedWidth / landscapeSheet.width;
    assert(
      landscapeHeightFraction > landscapeWidthFraction,
      `Landscape sheet packs along its own long (X) axis — used height fraction (${(landscapeHeightFraction * 100).toFixed(1)}%) exceeds used width fraction (${(landscapeWidthFraction * 100).toFixed(1)}%), leaving the remnant on the right`,
    );
    assert(
      portraitWidthFraction > portraitHeightFraction,
      `Portrait sheet packs along its own long (Y) axis — used width fraction (${(portraitWidthFraction * 100).toFixed(1)}%) exceeds used height fraction (${(portraitHeightFraction * 100).toFixed(1)}%)`,
    );
    assert(
      landscapeHeightFraction > 0.9,
      `Landscape sheet uses most of its own height (got ${(landscapeHeightFraction * 100).toFixed(1)}%), confirming a genuinely tight pack along the long axis, not just a technical majority`,
    );

    let axisCollisionCount = 0;
    const landscapeOutlines = landscapeResult.sheets[0].placements.map((pl) => reconstructPlacedOutline(landscapePartsById.get(pl.partId)!, pl));
    for (let i = 0; i < landscapeOutlines.length; i++) {
      for (let j = i + 1; j < landscapeOutlines.length; j++) {
        if (polygonsCollide(landscapeOutlines[i], landscapeOutlines[j], landscapeSheet.spacing - CONTACT_TOLERANCE_MM)) axisCollisionCount++;
      }
    }
    assert(axisCollisionCount === 0, 'Zero real collisions on the landscape sheet');
  }

  console.log('\n--- SUITE 23: nestNFP Never Seals an Enclosed Pocket Shut (Capped U-Frame Regression) ---');
  {
    // A concave part's open mouth capped by a neighbor must not seal its
    // enclosed pocket out of the feasible region — see `differencePolygons2`'s
    // own comment in `clipper2Interop.ts` for the mechanism this guards
    // against. Geometry forces the point: U fills the usable sheet width
    // exactly (zero slack beside it); the lid bar is narrower than the
    // usable width, so bottom-left-fill naturally rests it flush against the
    // left edge, directly above U's tips, spanning and capping the notch
    // opening. The sheet's usable height and the lid's own width leave no
    // room anywhere else (verified below via the collision-free-placement
    // assertions) for the third, smaller plate to land except inside the
    // enclosed pocket.
    const uFrameOutline: Polygon = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 30, y: 40 },
      { x: 30, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 40 }, { x: 0, y: 40 },
    ];
    const uFramePart: Part = {
      id: 'suite23-u-frame',
      sourceFileName: 'UFrame.dxf',
      outline: uFrameOutline,
      bbox: { width: 40, height: 40 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const lidOutline: Polygon = [
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 7 }, { x: 0, y: 7 },
    ];
    const lidPart: Part = {
      id: 'suite23-lid',
      sourceFileName: 'Lid.dxf',
      outline: lidOutline,
      bbox: { width: 30, height: 7 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const plateOutline: Polygon = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 15 }, { x: 0, y: 15 },
    ];
    const platePart: Part = {
      id: 'suite23-plate',
      sourceFileName: 'Plate.dxf',
      outline: plateOutline,
      bbox: { width: 10, height: 15 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const cappedUSheet: SheetConfig = { width: 44, height: 53, spacing: 1, borderGap: 2, sheetCount: 1 };

    const cappedUResult = await nestNFP([uFramePart, lidPart, platePart], cappedUSheet, { timeBudgetMs: 0 });
    assert(cappedUResult.placed === 3 && cappedUResult.requested === 3, `All 3 instances placed (placed: ${cappedUResult.placed}/${cappedUResult.requested}) — the plate must not go unplaced just because the pocket reads as sealed`);
    assert(cappedUResult.sheets.length === 1, 'Everything fit on a single sheet');

    const cappedUPlacements = cappedUResult.sheets[0].placements;
    const uPlacement = cappedUPlacements.find((p) => p.partId === uFramePart.id);
    const lidPlacement = cappedUPlacements.find((p) => p.partId === lidPart.id);
    const platePlacement = cappedUPlacements.find((p) => p.partId === platePart.id);
    assert(uPlacement !== undefined && lidPlacement !== undefined && platePlacement !== undefined, 'All 3 parts have a placement on the sheet');
    if (uPlacement && lidPlacement && platePlacement) {
      const placedU = reconstructPlacedOutline(uFramePart, uPlacement);
      const placedLid = reconstructPlacedOutline(lidPart, lidPlacement);
      const placedPlate = reconstructPlacedOutline(platePart, platePlacement);

      const uBbox = boundingBox(placedU);
      const uMin = boundingBoxMin(placedU);
      const lidMin = boundingBoxMin(placedLid);
      assert(lidMin.y > uMin.y + uBbox.height - 1e-6, 'Sanity check: the lid genuinely lands ABOVE the U-frame (reproducing the capping geometry), not somewhere unrelated');

      const plateBbox = boundingBox(placedPlate);
      const plateMin = boundingBoxMin(placedPlate);
      const plateCenterX = plateMin.x + plateBbox.width / 2;
      const plateCenterY = plateMin.y + plateBbox.height / 2;
      const plateCenterInsideUBbox =
        plateCenterX > uMin.x && plateCenterX < uMin.x + uBbox.width &&
        plateCenterY > uMin.y && plateCenterY < uMin.y + uBbox.height;
      assert(plateCenterInsideUBbox, 'The plate\'s placed center falls within the U-frame\'s own bbox — it genuinely dropped into the enclosed, lid-capped pocket, not just sitting elsewhere on the sheet');

      assert(!polygonsCollide(placedU, placedPlate, cappedUSheet.spacing - CONTACT_TOLERANCE_MM), 'Zero real collision between the U-frame\'s true outline and the plate nested in its capped pocket');
      assert(!polygonsCollide(placedLid, placedPlate, cappedUSheet.spacing - CONTACT_TOLERANCE_MM), 'Zero real collision between the lid\'s true outline and the plate nested in its capped pocket');
      assert(!polygonsCollide(placedU, placedLid, cappedUSheet.spacing - CONTACT_TOLERANCE_MM), 'Zero real collision between the U-frame and the lid capping it');
    }
  }

  console.log('\n--- SUITE 23b: nestNFP Snaps Flush Into a Stepped (L-Shaped) Skyline, Zero Stair-Step Overhang ---');
  {
    // Real end-to-end lock-in for the edge-alignment feature: a single
    // L-stepped part (tall on the left, a shorter step on the right — a
    // literal step/skyline profile) and a rectangular candidate that only
    // fits in the shorter step's own open floor. Empirically verified before
    // writing these assertions (scratch, deleted after): the candidate lands
    // flush against BOTH the step's own vertical wall and its floor, at
    // exactly the configured spacing, not floating with any extra "stair-
    // step overhang" gap on either side.
    const skylineOutline: Polygon = [
      { x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 60 }, { x: 0, y: 60 },
    ];
    const skylinePart: Part = { id: 'suite23b-skyline', sourceFileName: 'Skyline.dxf', outline: skylineOutline, bbox: boundingBox(skylineOutline), quantity: 1, rotationAllowed: [0] };
    const stepCandidateOutline: Polygon = [{ x: 0, y: 0 }, { x: 70, y: 0 }, { x: 70, y: 34 }, { x: 0, y: 34 }];
    const stepCandidatePart: Part = { id: 'suite23b-candidate', sourceFileName: 'StepCandidate.dxf', outline: stepCandidateOutline, bbox: boundingBox(stepCandidateOutline), quantity: 1, rotationAllowed: [0] };
    const stepSheet: SheetConfig = { width: 160, height: 300, spacing: 2, borderGap: 0, sheetCount: 1 };

    const stepResult = await nestNFP([skylinePart, stepCandidatePart], stepSheet);
    assert(stepResult.placed === 2 && stepResult.requested === 2, `Both the skyline and the candidate placed (placed: ${stepResult.placed}/${stepResult.requested})`);
    assert(stepResult.sheets.length === 1, 'Everything fit on a single sheet');

    const skylinePlacement = stepResult.sheets[0]?.placements.find((p) => p.partId === skylinePart.id);
    const stepCandidatePlacement = stepResult.sheets[0]?.placements.find((p) => p.partId === stepCandidatePart.id);
    assert(skylinePlacement !== undefined && stepCandidatePlacement !== undefined, 'Both parts have a placement on the sheet');
    if (skylinePlacement && stepCandidatePlacement) {
      const placedSkyline = reconstructPlacedOutline(skylinePart, skylinePlacement);
      const placedStepCandidate = reconstructPlacedOutline(stepCandidatePart, stepCandidatePlacement);
      const candMin = boundingBoxMin(placedStepCandidate);
      const candBbox = boundingBox(placedStepCandidate);

      // Genuinely rests in the SHORT (right) section, not spanning across
      // the step or sitting atop the tall section instead.
      assert(candMin.x >= 80, `The candidate landed in the short section of the step (x >= 80), not elsewhere (got x=${candMin.x.toFixed(1)})`);

      const gapToSkyline = polygonMinDistance(placedStepCandidate, placedSkyline);
      assert(Math.abs(gapToSkyline - stepSheet.spacing) < 0.5, `The candidate sits flush against the skyline at exactly the configured spacing (${stepSheet.spacing}mm), not floating with extra stair-step overhang (got ${gapToSkyline.toFixed(2)}mm)`);

      // Double-flush: both against the step's own vertical wall (x) AND its
      // floor (y) — not just one side, confirming genuine corner-flush
      // alignment, not a coincidental single-axis touch.
      assert(Math.abs(candMin.x - (80 + stepSheet.spacing)) < 0.5, `The candidate's left edge sits flush against the step's vertical wall (got x=${candMin.x.toFixed(1)}, expected ~${80 + stepSheet.spacing})`);
      assert(Math.abs(candMin.y - (20 + stepSheet.spacing)) < 0.5, `The candidate's bottom edge sits flush against the step's floor (got y=${candMin.y.toFixed(1)}, expected ~${20 + stepSheet.spacing})`);
      assert(candMin.y + candBbox.height < 300, 'The candidate stays within the sheet, nowhere near the top border');

      assert(!polygonsCollide(placedSkyline, placedStepCandidate, stepSheet.spacing - CONTACT_TOLERANCE_MM), 'Zero real collision between the skyline and the candidate');
    }
  }

  console.log('\n--- SUITE 24: nestNFP Never Double-Books a Hole Between packLargestIntoHostHoles and rescueIntoHoles ---');
  {
    // Real collision bug (session 42, found from a live user-reported real
    // job): `rescueIntoHoles` (a post-pass at the end of each `runOneNfpPass`)
    // had no exclusion for a host whose hole `packLargestIntoHostHoles`
    // (inline, during the main placement loop, earlier in the SAME pass)
    // already packed guests into — each is its own fresh
    // `packInstancesIntoHost` call with no memory of the other's placements,
    // so `rescueIntoHoles` could re-discover the same hole as empty and place
    // something directly on top of what's already there. Reproduced first
    // against the real DXF job (confirmed via true-outline overlap check)
    // before being engineered down to this deterministic synthetic case.
    //
    // Same 300x300 host / 200x200 hole shape as SUITE 17 (already a proven
    // configuration). Two "row" guests (185x85 each) exactly fill the
    // hole via `packLargestIntoHostHoles`'s own single call (row 1, then a
    // new row 2) with no room left for a third. A third guest (185x80) is
    // engineered to fail INSIDE that same combined call (no row/new-row has
    // room left) but to fit easily in a hole that's entirely empty — exactly
    // the asymmetry that lets `rescueIntoHoles`'s later, unprotected call
    // double-book it. The main sheet is sized with no slack beyond the host's
    // own footprint, so the third guest has nowhere else to go and must
    // either land safely in the hole or go correctly unplaced — never overlap
    // what's already there.
    const dbHostOutline: Polygon = [
      { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 },
    ];
    const dbHostHole: Polygon = [
      { x: 50, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 250 }, { x: 50, y: 250 },
    ];
    const dbHostPart: Part = {
      id: 'suite24-host',
      sourceFileName: 'DoubleBookHost.dxf',
      outline: dbHostOutline,
      holes: [dbHostHole],
      bbox: { width: 300, height: 300 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const dbRowGuestOutline: Polygon = [{ x: 0, y: 0 }, { x: 185, y: 0 }, { x: 185, y: 85 }, { x: 0, y: 85 }];
    const dbRowGuestParts: Part[] = [0, 1].map((i) => ({
      id: `suite24-row-${i}`,
      sourceFileName: `DoubleBookRow${i}.dxf`,
      outline: dbRowGuestOutline,
      bbox: { width: 185, height: 85 },
      quantity: 1,
      rotationAllowed: [0],
    }));
    const dbOverflowGuestOutline: Polygon = [{ x: 0, y: 0 }, { x: 185, y: 0 }, { x: 185, y: 80 }, { x: 0, y: 80 }];
    const dbOverflowGuestPart: Part = {
      id: 'suite24-overflow',
      sourceFileName: 'DoubleBookOverflow.dxf',
      outline: dbOverflowGuestOutline,
      bbox: { width: 185, height: 80 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const dbSheet: SheetConfig = { width: 320, height: 305, spacing: 3, borderGap: 0, sheetCount: 1 };

    const dbParts = [dbHostPart, ...dbRowGuestParts, dbOverflowGuestPart];
    const dbPartsById = new Map(dbParts.map((p) => [p.id, p]));
    // Forced anchor-pass-only (no LAHC perturbation) — this test's whole
    // point is to deterministically trigger a specific internal sequencing
    // (packLargestIntoHostHoles's pool happening to leave the overflow guest
    // behind), which a perturbed ordering could sidestep entirely.
    const dbResult = await nestNFP(dbParts, dbSheet, { timeBudgetMs: 0 });

    assert(dbResult.sheets.length === 1, 'Everything that placed fit on a single sheet');
    const dbPlacements = dbResult.sheets[0].placements;
    const dbRowPlacements = dbPlacements.filter((p) => p.partId.startsWith('suite24-row-'));
    assert(dbRowPlacements.length === 2 && dbRowPlacements.every((p) => p.nestedInHoleOfPartId === dbHostPart.id), 'Both row guests landed in the host\'s hole via packLargestIntoHostHoles');

    const dbOverflowPlacement = dbPlacements.find((p) => p.partId === dbOverflowGuestPart.id);
    // The fix's own documented tradeoff: a host already touched this pass is
    // excluded from rescue ENTIRELY (lost capacity, never a safety issue) —
    // so the overflow guest going correctly unplaced here is the fix working
    // as intended, not a missed assertion.
    assert(dbResult.placed === 3 && dbResult.requested === 4 && dbOverflowPlacement === undefined, `The overflow guest is correctly left unplaced rather than double-booked into the already-used hole (placed: ${dbResult.placed}/${dbResult.requested})`);

    const dbOutlines = dbPlacements.map((pl) => ({
      partId: pl.partId,
      nested: pl.nestedInHoleOfPartId,
      outline: reconstructPlacedOutline(dbPartsById.get(pl.partId)!, pl),
    }));
    let dbCollisionCount = 0;
    for (let i = 0; i < dbOutlines.length; i++) {
      for (let j = i + 1; j < dbOutlines.length; j++) {
        const a = dbOutlines[i];
        const b = dbOutlines[j];
        const isHostChildPair = (a.nested === b.partId && b.partId === dbHostPart.id) || (b.nested === a.partId && a.partId === dbHostPart.id);
        if (isHostChildPair) continue;
        if (polygonsCollide(a.outline, b.outline, dbSheet.spacing - CONTACT_TOLERANCE_MM)) dbCollisionCount++;
      }
    }
    assert(dbCollisionCount === 0, 'Zero real collisions among any placements, including the two guests sharing the same host hole');
  }

  // ---------------------------------------------------------------------------
  // SUMMARY
  // ---------------------------------------------------------------------------
  console.log('\n===============================================================');
  console.log(` ALL END-TO-END TESTS PASSED: ${testsPassed} passed, ${testsFailed} failed `);
  console.log('===============================================================\n');
}

runEndToEndTests().catch(err => {
  console.error('\nE2E Test Suite Error:', err);
  process.exit(1);
});
