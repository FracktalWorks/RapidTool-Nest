import type { PartMeta } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import type { FileDrawingShape } from '@/components/FileDrawing';

/** The Import step's unit is the file, as uploaded — one entry per DXF, in upload order. */
export interface ImportedFile {
  fileName: string;
  parts: PartMeta[];
}

/**
 * `uploadedFileNames` (the `dxfFileCache` keys) keeps a file that yielded no
 * parts visible — and removable — alongside the ones that did; parts whose
 * source isn't cached (a loaded project file) still list after them.
 */
export function groupPartsByFile(parts: PartMeta[], uploadedFileNames: Iterable<string> = []): ImportedFile[] {
  const byName = new Map<string, PartMeta[]>();
  for (const name of uploadedFileNames) byName.set(name, []);
  for (const part of parts) {
    const list = byName.get(part.sourceFileName);
    if (list) list.push(part);
    else byName.set(part.sourceFileName, [part]);
  }
  return [...byName].map(([fileName, fileParts]) => ({ fileName, parts: fileParts }));
}

export function fileShapes(parts: PartMeta[]): FileDrawingShape[] {
  return parts.map((p) => ({
    outline: geometryCache.get(p.id) ?? [],
    holes: holesCache.get(p.id),
    bendLines: bendLinesCache.get(p.id),
  }));
}

/** Overall extent of everything in the file, in mm. */
export function fileExtent(shapes: FileDrawingShape[]): { width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { outline } of shapes) {
    for (const p of outline) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  return Number.isFinite(minX) ? { width: maxX - minX, height: maxY - minY } : { width: 0, height: 0 };
}
