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
 * 9. Cut-ready DXF export (AutoCAD 2000 LWPOLYLINE, holding tabs, dashed bend lines).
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
  boundingBox,
  boundingBoxMin,
  findSheetCommonCuts,
  DEFAULT_BEND_CLEARANCE_MM,
} from '../packages/nest-core/src/index.ts';
import type { Part, SheetConfig, Placement, Polygon } from '../packages/nest-core/src/types.ts';
import { geometryCache } from '../src/stores/geometryCache.ts';
import { holesCache } from '../src/stores/holesCache.ts';
import { bendLinesCache } from '../src/stores/bendLinesCache.ts';
import { calculateJobMetrics } from '../src/utils/nestMetrics.ts';
import { fitsSheetInSomeRotation } from '../src/utils/sheetFit.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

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

/** Reconstructs the real world placed outline for collision & extents checks */
function reconstructPlacedOutline(part: Part, placement: Placement): Polygon {
  const pivot = centroid(part.outline);
  const rotated = rotateAbout(part.outline, placement.rotationDeg, pivot);
  return translate(rotated, placement.x, placement.y);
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
  const parsedPlate = parseDXF(topPlateDxfStr);

  assert(parsedPlate.parts.length === 1, 'Top Plate extracted as exactly 1 solid component (not 26 disjoint parts)');
  const topPlate = parsedPlate.parts[0];
  assert(topPlate.holes !== undefined && topPlate.holes.length === 25, 'Top Plate contains exactly 25 interior holes/cutouts (24 bolt holes + 1 large central cutout)');
  assert(topPlate.bendLines !== undefined && topPlate.bendLines.length === 4, 'Top Plate contains exactly 4 press-brake bend lines on BEND layer');

  const plateBbox = boundingBox(topPlate.outline);
  assert(Math.abs(plateBbox.width - 570.8) < 1.0 && Math.abs(plateBbox.height - 475.8) < 1.0, `Top Plate dimensions match CAD spec (~570.8 x 475.8 mm): got ${plateBbox.width.toFixed(1)} x ${plateBbox.height.toFixed(1)} mm`);

  // Parse Z-Frames
  const zFrame1DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame 1_T_1.2mm.dxf'), 'utf-8');
  const zFrame2DxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Z_Frame_2_T_1.2mm.dxf'), 'utf-8');
  const parsedZ1 = parseDXF(zFrame1DxfStr);
  const parsedZ2 = parseDXF(zFrame2DxfStr);

  assert(parsedZ1.parts.length === 1, 'Z_Frame 1 parsed as 1 component');
  assert(parsedZ2.parts.length === 1, 'Z_Frame 2 parsed as 1 component');
  const z1 = parsedZ1.parts[0];
  const z2 = parsedZ2.parts[0];
  assert(z1.bendLines !== undefined && z1.bendLines.length > 0, 'Z_Frame 1 has bend lines identified');

  // Populate Invariant 2 Caches
  geometryCache.set(topPlate.id, topPlate.outline);
  if (topPlate.holes) holesCache.set(topPlate.id, topPlate.holes);
  if (topPlate.bendLines) bendLinesCache.set(topPlate.id, topPlate.bendLines);

  geometryCache.set(z1.id, z1.outline);
  if (z1.holes) holesCache.set(z1.id, z1.holes);
  if (z1.bendLines) bendLinesCache.set(z1.id, z1.bendLines);

  geometryCache.set(z2.id, z2.outline);
  if (z2.holes) holesCache.set(z2.id, z2.holes);
  if (z2.bendLines) bendLinesCache.set(z2.id, z2.bendLines);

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
  const metrics = calculateJobMetrics(nestResult, standardSheetConfig, sheetMetalParts);
  assert(metrics !== null, 'Job metrics calculated successfully');
  assert(metrics!.overallGrossYieldPct > 0, `Gross material yield calculated: ${metrics!.overallGrossYieldPct.toFixed(2)}%`);
  assert(metrics!.overallUsableYieldPct > metrics!.overallGrossYieldPct, `Usable material yield (${metrics!.overallUsableYieldPct.toFixed(2)}%) accounts for border margin`);
  assert(metrics!.totalCutLengthM > 0, `Linear cutting length calculated: ${metrics!.totalCutLengthM.toFixed(2)} meters`);
  assert(metrics!.totalRemnantAreaMM2 > 0, `Offcut remnant area calculated: ${(metrics!.totalRemnantAreaMM2 / 1e6).toFixed(3)} m²`);

  // DXF Export with Holding Tabs & DASHED Bend Lines
  console.log('  [CAM Export] Generating and validating cut-ready DXF and SVG...');
  const cleanDxfOutput = writeDXF(nestResult, sheetMetalParts, 0);

  assert(/\$INSUNITS\s+70\s+4/.test(cleanDxfOutput), 'Exported DXF declares $INSUNITS = 4 (millimeters)');
  assert(cleanDxfOutput.includes('LWPOLYLINE'), 'Exported DXF contains cut LWPOLYLINE entities');
  assert(cleanDxfOutput.includes('BEND') && cleanDxfOutput.includes('DASHED'), 'Exported DXF contains BEND layer with DASHED linetype');

  // CRITICAL CAM VALIDATION: Round-trip re-parse the clean exported DXF
  const reParsedExport = parseDXF(cleanDxfOutput);
  assert(reParsedExport.parts.length === 6, `Round-trip CAM verification: exported DXF successfully re-parses into exactly 6 parts (got ${reParsedExport.parts.length})`);
  assert(reParsedExport.warnings.length === 0, 'Round-trip CAM verification: zero open-contour warnings or parser defects on exported DXF');

  // Holding Tabs CAM Export Verification
  const tabbedDxfOutput = writeDXF(nestResult, sheetMetalParts, 0, {
    tabConfig: { enabled: true, tabCount: 4, tabWidthMM: 3 },
  });
  const countLwPolylines = (dxf: string) => (dxf.match(/LWPOLYLINE/g) ?? []).length;
  assert(
    countLwPolylines(tabbedDxfOutput) > countLwPolylines(cleanDxfOutput),
    'Tabbed DXF contains more LWPOLYLINE segments than the clean export (each tabbed outline splits into several open polylines, proving tabs were actually applied, not just present by coincidence)',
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
  assert(svgOutput.includes('class="bend-line"') || svgOutput.includes('id="bend-lines"') || svgOutput.includes('stroke-dasharray'), 'Exported SVG contains CAM layer: bend-lines');

  // Remnant DXF Export Verification
  const sheet0Remnant = metrics!.sheets[0].remnant;
  assert(sheet0Remnant !== null && sheet0Remnant.primaryRemnant.width > 0, 'Sheet 0 produced valid primary guillotine remnant rectangle');
  const remnantDxf = writeRemnantDXF(sheet0Remnant!.primaryRemnant, standardSheetConfig, 0);
  assert(remnantDxf.includes('REMNANT_INFO') && remnantDxf.includes('SHEET_BOUNDARY'), 'Remnant DXF contains REMNANT_INFO and SHEET_BOUNDARY layers');

  // ---------------------------------------------------------------------------
  // SUITE 2: High-Density Complex Irregular Shapes (Bauhaus Mosaic - 85 Parts)
  // ---------------------------------------------------------------------------
  console.log('\n--- SUITE 2: High-Density Irregular Shapes (85 Mosaic Parts, Inches to MM) ---');

  const mosaicDxfStr = fs.readFileSync(path.join(FIXTURES_DIR, 'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf'), 'utf-8');
  const parsedMosaic = parseDXF(mosaicDxfStr);

  assert(parsedMosaic.parts.length === 85, `All 85 irregular parts parsed from Bauhaus mosaic DXF (got ${parsedMosaic.parts.length})`);

  // Clear & repopulate caches for Suite 2
  geometryCache.clear();
  holesCache.clear();
  bendLinesCache.clear();

  for (const p of parsedMosaic.parts) {
    p.quantity = 1;
    p.rotationAllowed = 'free';
    geometryCache.set(p.id, p.outline);
    const box = boundingBox(p.outline);
    assert(box.width > 0 && box.height > 0, `Part ${p.id} has positive non-zero dimensions (${box.width.toFixed(1)} x ${box.height.toFixed(1)} mm)`);
  }

  // Unit Scaling Validation: Assert parts were converted from inches to mm
  // In the raw file extents were ~3.8 x 7.46 inches; parts should be 10-180mm, NOT 0.4-7mm
  const largestMosaicPart = parsedMosaic.parts.reduce((max, p) => {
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

  const t1 = performance.now();
  const mosaicResult = nestBLF(parsedMosaic.parts, mosaicSheetConfig);
  const mosaicDurationMs = performance.now() - t1;

  console.log(`  [Performance] Nesting 85 irregular mosaic parts completed in ${mosaicDurationMs.toFixed(1)} ms`);
  assert(mosaicDurationMs < 1000, `Performance budget: 85 irregular parts with curves/splines nested in < 1s (got ${mosaicDurationMs.toFixed(1)} ms)`);
  assert(mosaicResult.placed === 85, `100% placement rate: all 85 irregular parts placed on sheet (placed: ${mosaicResult.placed}/85)`);
  assert(mosaicResult.sheets.length === 1, 'All 85 parts packed efficiently onto a single sheet');

  // Verify multi-shelf row distribution
  const yCoords = mosaicResult.sheets[0].placements.map(pl => pl.y);
  const minY = Math.min(...yCoords);
  const maxY = Math.max(...yCoords);
  assert(maxY - minY > 50, `Shelf packing successfully stacked parts across height (Y spread: ${(maxY - minY).toFixed(1)} mm), avoiding single-row collapse`);

  // Verify Zero Collisions across 85 parts (3,570 pairwise checks)
  console.log('  [Geometry Check] Checking 3,570 pairwise polygon collisions on 85 placed mosaic parts...');
  const placedMosaicOutlines = mosaicResult.sheets[0].placements.map(pl => {
    const part = parsedMosaic.parts.find(p => p.id === pl.partId)!;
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
  assert(mosaicCollisionCount === 0, 'Zero polygon collisions across all 3,570 pairwise checks on 85 irregular parts');

  // Round-trip DXF export check on 85 parts
  const mosaicDxfExport = writeDXF(mosaicResult, parsedMosaic.parts, 0);
  const reParsedMosaic = parseDXF(mosaicDxfExport);
  assert(reParsedMosaic.parts.length === 85, `Round-trip CAM verification: exported 85-part DXF cleanly re-parsed to exactly 85 parts (got ${reParsedMosaic.parts.length})`);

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
  const reParsedClc = parseDXF(clcDxf);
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
