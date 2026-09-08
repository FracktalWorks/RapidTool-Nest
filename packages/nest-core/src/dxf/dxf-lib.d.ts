/**
 * Minimal ambient types for the `dxf` npm package (v5), which ships no
 * types of its own. Only the surface parser.ts actually uses.
 */
declare module 'dxf' {
  export interface DxfPolyline {
    vertices: [number, number][];
  }

  export interface DxfHeader {
    insUnits?: number;
    measurement?: number;
  }

  export class Helper {
    constructor(contents: string);
    toPolylines(): { polylines: DxfPolyline[] };
    readonly parsed: { header?: DxfHeader };
  }
}
