import { RAPIDTOOL_NEST_FILE_VERSION, type RapidToolNestFile, type SerializedPart, type SerializedPoint, type SerializedSheet } from './types';

/**
 * Copies across all parts. Far above any real job: past it a file is damaged
 * or hostile, and expanding it would exhaust the tab's memory. The quantity
 * controls (nestStore) keep a job under it, so every saved project reopens.
 */
export const MAX_PROJECT_INSTANCES = 100_000;

function fail(message: string): never {
  throw new Error(message);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function point(v: unknown, where: string): SerializedPoint {
  if (!isObject(v) || !isFiniteNumber(v.x) || !isFiniteNumber(v.y)) fail(`${where} has a point that isn't two numbers`);
  return { x: v.x, y: v.y };
}

function loop(v: unknown, where: string): SerializedPoint[] {
  if (!Array.isArray(v) || v.length < 3) fail(`${where} needs at least 3 points`);
  return v.map((p) => point(p, where));
}

function part(v: unknown, index: number, seen: Set<string>): SerializedPart {
  const where = `Part ${index + 1}`;
  if (!isObject(v)) fail(`${where} isn't an object`);
  // Ids key plain objects when the project is restored: one named after an
  // Object.prototype member ("__proto__", "constructor") would read the
  // prototype's value instead of the part's own.
  if (typeof v.id !== 'string' || v.id === '' || v.id in Object.prototype) fail(`${where} has no usable id`);
  if (seen.has(v.id)) fail(`${where} repeats the id of another part`);
  seen.add(v.id);
  if (typeof v.sourceFileName !== 'string') fail(`${where} has no file name`);
  if (!isObject(v.bbox) || !isFiniteNumber(v.bbox.width) || !isFiniteNumber(v.bbox.height) || v.bbox.width < 0 || v.bbox.height < 0) fail(`${where} has no valid size`);
  if (!Number.isSafeInteger(v.quantity) || (v.quantity as number) < 0) fail(`${where} has a quantity that isn't a whole number of 0 or more`);
  const rotation = v.rotationAllowed;
  if (rotation !== 'free' && !(Array.isArray(rotation) && rotation.length > 0 && rotation.every(isFiniteNumber))) fail(`${where} has no valid rotation setting`);
  if (v.groupId !== undefined && typeof v.groupId !== 'string') fail(`${where} has an invalid group`);
  // A hole of under 3 points has no area to cut: dropped, not a reason to refuse the project.
  const holes = v.holes === undefined ? undefined : Array.isArray(v.holes) ? v.holes.filter((h) => !Array.isArray(h) || h.length >= 3).map((h) => loop(h, `${where}'s hole`)) : fail(`${where}'s holes aren't a list`);
  const bendLines =
    v.bendLines === undefined
      ? undefined
      : Array.isArray(v.bendLines)
        ? v.bendLines.map((b) => {
            if (!isObject(b) || (b.direction !== undefined && b.direction !== 'up' && b.direction !== 'down')) fail(`${where} has an invalid bend line`);
            return { start: point(b.start, `${where}'s bend line`), end: point(b.end, `${where}'s bend line`), ...(b.direction ? { direction: b.direction as 'up' | 'down' } : {}) };
          })
        : fail(`${where}'s bend lines aren't a list`);
  return {
    id: v.id,
    sourceFileName: v.sourceFileName,
    outline: loop(v.outline, `${where}'s outline`),
    ...(holes ? { holes } : {}),
    ...(bendLines ? { bendLines } : {}),
    bbox: { width: v.bbox.width, height: v.bbox.height },
    quantity: v.quantity as number,
    rotationAllowed: rotation === 'free' ? 'free' : (rotation as number[]),
    ...(v.groupId !== undefined ? { groupId: v.groupId } : {}),
  };
}

function sheet(v: unknown): SerializedSheet {
  if (!isObject(v)) fail('The sheet settings are missing');
  const positive = (key: string) => {
    if (!isFiniteNumber(v[key]) || (v[key] as number) <= 0) fail(`The sheet's ${key} isn't a positive number`);
    return v[key] as number;
  };
  const nonNegative = (key: string) => {
    if (!isFiniteNumber(v[key]) || (v[key] as number) < 0) fail(`The sheet's ${key} isn't a number of 0 or more`);
    return v[key] as number;
  };
  if (!Number.isSafeInteger(v.sheetCount) || (v.sheetCount as number) < 1) fail("The sheet count isn't a whole number of 1 or more");
  if (v.stockMode !== undefined && v.stockMode !== 'sheet' && v.stockMode !== 'strip') fail('The stock type is unknown');
  if (v.stripWidth !== undefined) positive('stripWidth');
  if (v.bendClearance !== undefined) nonNegative('bendClearance');
  if (v.stripLength !== undefined && v.stripLength !== null) positive('stripLength');
  const pre = v.preTightenSize;
  if (pre !== undefined && pre !== null && !(isObject(pre) && isFiniteNumber(pre.width) && isFiniteNumber(pre.height) && pre.width > 0 && pre.height > 0)) fail('The stock size is invalid');
  return {
    width: positive('width'),
    height: positive('height'),
    spacing: nonNegative('spacing'),
    borderGap: nonNegative('borderGap'),
    sheetCount: v.sheetCount as number,
    ...(v.bendClearance !== undefined ? { bendClearance: v.bendClearance as number } : {}),
    ...(v.stockMode !== undefined ? { stockMode: v.stockMode as 'sheet' | 'strip' } : {}),
    ...(v.stripWidth !== undefined ? { stripWidth: v.stripWidth as number } : {}),
    ...(v.stripLength !== undefined ? { stripLength: v.stripLength as number | null } : {}),
    ...(pre !== undefined ? { preTightenSize: pre === null ? null : { width: (pre as { width: number }).width, height: (pre as { height: number }).height } } : {}),
  };
}

/**
 * Reads a `.rtnest` file's text into a project, or throws an `Error` whose
 * message says what's wrong. A project file can come from anyone, so every
 * field is checked and only known fields are copied: a damaged file is
 * refused before any of it is restored.
 */
export function parseProjectFile(text: string): RapidToolNestFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail("It isn't a Nest project file (not valid JSON)");
  }
  if (!isObject(data)) fail("It isn't a Nest project file");
  if (typeof data.version !== 'number') fail("It isn't a Nest project file (no format version)");
  if (data.version > RAPIDTOOL_NEST_FILE_VERSION) fail('It was saved by a newer version of Nest; reload the page to update, then open it again');
  if (data.version !== RAPIDTOOL_NEST_FILE_VERSION) fail(`Its format version ${data.version} isn't one this version of Nest reads`);
  if (!Array.isArray(data.parts)) fail('Its parts list is missing');
  const seen = new Set<string>();
  const parts = data.parts.map((p, i) => part(p, i, seen));
  const instances = parts.reduce((sum, p) => sum + p.quantity, 0);
  if (instances > MAX_PROJECT_INSTANCES) fail(`It asks for ${instances.toLocaleString('en-US')} copies in all; Nest takes up to ${MAX_PROJECT_INSTANCES.toLocaleString('en-US')}`);
  return {
    version: RAPIDTOOL_NEST_FILE_VERSION,
    savedAt: typeof data.savedAt === 'string' ? data.savedAt : '',
    projectName: typeof data.projectName === 'string' ? data.projectName : '',
    parts,
    sheet: sheet(data.sheet),
  };
}
