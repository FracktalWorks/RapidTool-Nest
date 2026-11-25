/**
 * Minimal ambient types for the `dxf` npm package (v5), which ships no
 * types of its own. Only the surface parser.ts actually uses.
 */
declare module 'dxf' {
  export interface DxfLayer {
    name?: string;
    lineTypeName?: string;
    colorNumber?: number;
  }

  export interface DxfPolyline {
    vertices: [number, number][];
    /** The resolved layer *table* entry (BYLAYER properties) — not present when the source entity's layer is missing from the file's own LAYER table. */
    layer?: DxfLayer;
  }

  export interface DxfHeader {
    insUnits?: number;
    measurement?: number;
  }

  export class Helper {
    constructor(contents: string);
    toPolylines(): { polylines: DxfPolyline[] };
    readonly parsed: { header?: DxfHeader };
    /** The same entity list `toPolylines()` maps 1:1, in order — each entity still carries its own raw layer NAME even when the file's LAYER table never declared it. */
    readonly denormalised: { layer?: string }[];
  }
}
