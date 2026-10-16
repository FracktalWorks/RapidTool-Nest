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
export * from './algorithms/nestBLF';
export * from './remnant/remnant';
export * from './common-cut/commonCut';
export * from './common-cut/commonCutWriter';
