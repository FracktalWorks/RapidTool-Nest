import { describe, expect, it } from 'vitest';
import { parseProjectFile } from '../../packages/storage/src/parseProjectFile';

const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const hole = [{ x: 2, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 4 }];

function project(overrides: Record<string, unknown> = {}, partOverrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    savedAt: '2026-12-16T10:00:00.000Z',
    projectName: 'Nest Project',
    sheet: { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 2, stockMode: 'sheet', stripWidth: 1250, stripLength: null },
    parts: [
      {
        id: 'bracket.dxf#0',
        sourceFileName: 'bracket.dxf',
        outline: square,
        holes: [hole],
        bendLines: [{ start: { x: 0, y: 5 }, end: { x: 10, y: 5 }, direction: 'down' }],
        bbox: { width: 10, height: 10 },
        quantity: 4,
        rotationAllowed: [0, 90, 180, 270],
        ...partOverrides,
      },
    ],
    ...overrides,
  };
}

const parse = (data: unknown) => parseProjectFile(JSON.stringify(data));

// A `.rtnest` file can come from anyone: it must restore exactly what Nest saved, and refuse anything else before it's restored.
describe('parseProjectFile', () => {
  it('reads back a saved project unchanged', () => {
    const data = project();
    expect(parse(data)).toEqual(data);
  });

  it('keeps free rotation and a rigid group', () => {
    const file = parse(project({}, { rotationAllowed: 'free', groupId: 'sheet-1' }));
    expect(file.parts[0].rotationAllowed).toBe('free');
    expect(file.parts[0].groupId).toBe('sheet-1');
  });

  it('copies only the fields a project has', () => {
    const text = JSON.stringify(project({}, { extra: '<script>' })).replace('"sheet":{', '"sheet":{"__proto__":{"polluted":true},"updateSheet":5,');
    const file = parseProjectFile(text);
    expect(Object.keys(file.sheet)).not.toContain('updateSheet');
    expect(Object.getPrototypeOf(file.sheet)).toBe(Object.prototype);
    expect((file.sheet as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(file.parts[0])).not.toContain('extra');
  });

  it.each([
    ['text that is not JSON', '{not json', /not valid JSON/],
    ['a JSON list', '[]', /isn't a Nest project file/],
    ['a newer format', JSON.stringify(project({ version: 2 })), /newer version of Nest/],
    ['no parts list', JSON.stringify(project({ parts: 'none' })), /parts list is missing/],
    ['no sheet', JSON.stringify(project({ sheet: undefined })), /sheet settings are missing/],
    ['a zero-width sheet', JSON.stringify(project({ sheet: { ...project().sheet, width: 0 } })), /width isn't a positive number/],
    ['a sheet count of 0', JSON.stringify(project({ sheet: { ...project().sheet, sheetCount: 0 } })), /sheet count/],
    ['a part id of __proto__', JSON.stringify(project({}, { id: '__proto__' })), /no usable id/],
    ['a part id of constructor', JSON.stringify(project({}, { id: 'constructor' })), /no usable id/],
    ['a point given as text', JSON.stringify(project({}, { outline: [{ x: '0', y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] })), /point that isn't two numbers/],
    ['an outline of two points', JSON.stringify(project({}, { outline: square.slice(0, 2) })), /at least 3 points/],
    ['a quantity of a billion', JSON.stringify(project({}, { quantity: 1e9 })), /1,000,000,000 copies in all/],
    ['a fractional quantity', JSON.stringify(project({}, { quantity: 1.5 })), /quantity/],
    ['an unknown bend direction', JSON.stringify(project({}, { bendLines: [{ start: { x: 0, y: 0 }, end: { x: 1, y: 0 }, direction: 'sideways' }] })), /bend line/],
    ['no rotations', JSON.stringify(project({}, { rotationAllowed: [] })), /rotation/],
  ])('refuses %s', (_, text, message) => {
    expect(() => parseProjectFile(text)).toThrow(message);
  });

  it('refuses more copies in all than Nest takes, even when no one part asks for many', () => {
    const data = project();
    data.parts = Array.from({ length: 11 }, (_, i) => ({ ...data.parts[0], id: `part-${i}`, quantity: 10_000 }));
    expect(() => parse(data)).toThrow(/110,000 copies in all; Nest takes up to 100,000/);
  });

  it('drops a hole with no area instead of refusing the project', () => {
    const file = parse(project({}, { holes: [hole, [{ x: 1, y: 1 }, { x: 2, y: 2 }]] }));
    expect(file.parts[0].holes).toEqual([hole]);
  });

  it('refuses two parts with the same id', () => {
    const data = project();
    data.parts.push({ ...data.parts[0] });
    expect(() => parse(data)).toThrow(/repeats the id/);
  });
});
