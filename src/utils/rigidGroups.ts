/**
 * Rigid groups: every part read from one nest-sheet export shares a
 * `groupId` (the file name). The file is a finished layout, so it nests as
 * ONE item — its parts never move relative to each other. `collapseRigidGroups`
 * swaps each group's members for a single proxy part (the rectangle around
 * all of them) before nesting; `expand` turns each placed proxy back into
 * its members' placements, moved and rotated together. Both nesting engines
 * and every caller stay unaware of groups (Invariant 1: same `NestResult`
 * shape either way).
 */
import { boundingBox, boundingBoxMin, centroid, rotateAbout } from '@rapidtool/nest-core';
import type { NestResult, Part, Placement } from '@rapidtool/nest-core';
import { buildReimportedNestResult } from './buildReimportedNestResult';

export type NestablePart = Part & { groupId?: string };

const PROXY_PREFIX = 'rigid-group:';

interface Group {
  proxy: Part;
  /** Members in cut order (a part sitting in another's hole comes first), with their in-group hole hosts. */
  members: { part: Part; nestedInHoleOfPartId?: string }[];
}

function commonRotations(sets: (number[] | 'free')[]): number[] | 'free' {
  const fixed = sets.filter((s): s is number[] => s !== 'free');
  if (fixed.length === 0) return 'free';
  const common = fixed[0].filter((deg) => fixed.every((s) => s.includes(deg)));
  return common.length > 0 ? common : [0];
}

export function collapseRigidGroups(parts: NestablePart[]): { nestParts: Part[]; expand: (result: NestResult) => NestResult } {
  const byGroup = new Map<string, NestablePart[]>();
  const nestParts: Part[] = [];
  for (const p of parts) {
    if (!p.groupId) {
      nestParts.push(p);
      continue;
    }
    const list = byGroup.get(p.groupId);
    if (list) list.push(p);
    else byGroup.set(p.groupId, [p]);
  }
  if (byGroup.size === 0) return { nestParts: parts, expand: (r) => r };

  const groups = new Map<string, Group>();
  for (const [groupId, members] of byGroup) {
    const all = members.flatMap((m) => m.outline);
    const { x: minX, y: minY } = boundingBoxMin(all);
    const { width, height } = boundingBox(all);
    const proxy: Part = {
      id: `${PROXY_PREFIX}${groupId}`,
      sourceFileName: groupId,
      outline: [
        { x: minX, y: minY },
        { x: minX + width, y: minY },
        { x: minX + width, y: minY + height },
        { x: minX, y: minY + height },
      ],
      bbox: { width, height },
      // Members are kept uniform by every UI setter; a hand-edited project
      // file could still diverge, so take what ALL members allow — never cut
      // more copies of a member, or rotate it further, than it asked for.
      quantity: Math.min(...members.map((m) => Math.max(0, m.quantity))),
      rotationAllowed: commonRotations(members.map((m) => m.rotationAllowed)),
    };
    const ordered = buildReimportedNestResult([members.map((m) => ({ meta: m, outline: m.outline, holes: m.holes }))]).sheets[0].placements;
    const byId = new Map(members.map((m) => [m.id, m]));
    groups.set(proxy.id, {
      proxy,
      members: ordered.map((pl) => ({ part: byId.get(pl.partId)!, nestedInHoleOfPartId: pl.nestedInHoleOfPartId })),
    });
    nestParts.push(proxy);
  }

  const expand = (result: NestResult): NestResult => {
    let requested = 0;
    for (const p of parts) if (!p.groupId) requested += Math.max(0, p.quantity);
    for (const g of groups.values()) requested += g.proxy.quantity * g.members.length;
    let placed = 0;
    const sheets = result.sheets.map((sheet) => {
      const placements: Placement[] = [];
      for (const pl of sheet.placements) {
        const group = groups.get(pl.partId);
        if (!group) {
          placements.push(pl);
          placed++;
          continue;
        }
        // Proxy point q lands at rotateAbout(q, θ, C) + (x, y). A member
        // pivots about its own centroid c, so for it to land the same way its
        // own translate is rotateAbout(c, θ, C) + (x, y) − c.
        const groupPivot = centroid(group.proxy.outline);
        for (const { part, nestedInHoleOfPartId } of group.members) {
          const c = centroid(part.outline);
          const [moved] = rotateAbout([c], pl.rotationDeg, groupPivot);
          const member: Placement = { partId: part.id, x: moved.x + pl.x - c.x, y: moved.y + pl.y - c.y, rotationDeg: pl.rotationDeg };
          const host = nestedInHoleOfPartId ?? pl.nestedInHoleOfPartId;
          placements.push(host ? { ...member, nestedInHoleOfPartId: host } : member);
          placed++;
        }
      }
      return { placements };
    });
    return { ...result, sheets, requested, placed };
  };

  return { nestParts, expand };
}
