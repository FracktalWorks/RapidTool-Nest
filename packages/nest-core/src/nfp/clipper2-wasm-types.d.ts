/**
 * `clipper2-wasm`'s own package.json `types` field points at
 * `dist/es/clipper2z.d.ts`, which doesn't exist in the published package —
 * only `dist/clipper2z.d.ts` does (verified directly against the installed
 * package). TypeScript's module resolution for a deep subpath import
 * (`clipper2-wasm/dist/es/clipper2z.js`, the actual ES factory we load) only
 * looks for a sibling `.d.ts` with the same basename, which is also absent
 * there — so without this file, the import would resolve as implicit `any`.
 * Bridges it by borrowing the real, accurate type definitions from the path
 * that does ship a `.d.ts`.
 */
declare module 'clipper2-wasm/dist/es/clipper2z.js' {
  import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
  export type { MainModule, Path64, Paths64, Point64, FillRule, JoinType, EndType } from 'clipper2-wasm/dist/clipper2z';
  const factory: (moduleArg?: object) => Promise<MainModule>;
  export default factory;
}
