/**
 * Minimal ambient types for the `clipper-lib` npm package (v6), which ships
 * no types of its own. Only the surface `clipperInterop.ts` actually uses —
 * same pattern as `dxf/dxf-lib.d.ts` for the other untyped dependency in
 * this package.
 */
declare module 'clipper-lib' {
  export class IntPoint {
    constructor(x: number, y: number);
    X: number;
    Y: number;
  }

  export type Path = IntPoint[];
  export type Paths = Path[];

  interface JoinTypeEnum {
    jtSquare: number;
    jtRound: number;
    jtMiter: number;
  }

  interface EndTypeEnum {
    etOpenSquare: number;
    etOpenRound: number;
    etOpenButt: number;
    etClosedLine: number;
    etClosedPolygon: number;
  }

  export class ClipperOffset {
    constructor(miterLimit?: number, arcTolerance?: number);
    AddPath(path: Path, joinType: number, endType: number): void;
    Execute(solution: Paths, delta: number): void;
  }

  interface PolyTypeEnum {
    ptSubject: number;
    ptClip: number;
  }

  interface ClipTypeEnum {
    ctIntersection: number;
    ctUnion: number;
    ctDifference: number;
    ctXor: number;
  }

  interface PolyFillTypeEnum {
    pftEvenOdd: number;
    pftNonZero: number;
    pftPositive: number;
    pftNegative: number;
  }

  export class Clipper {
    AddPath(path: Path, polyType: number, closed: boolean): void;
    AddPaths(paths: Paths, polyType: number, closed: boolean): void;
    Execute(clipType: number, solution: Paths, subjFillType: number, clipFillType: number): boolean;
    static MinkowskiSum(pattern: Path, path: Path, pathIsClosed: boolean): Paths;
    static Area(path: Path): number;
  }

  interface ClipperLibNamespace {
    IntPoint: typeof IntPoint;
    ClipperOffset: typeof ClipperOffset;
    Clipper: typeof Clipper;
    JoinType: JoinTypeEnum;
    EndType: EndTypeEnum;
    PolyType: PolyTypeEnum;
    ClipType: ClipTypeEnum;
    PolyFillType: PolyFillTypeEnum;
  }

  const ClipperLib: ClipperLibNamespace;
  export default ClipperLib;
}
