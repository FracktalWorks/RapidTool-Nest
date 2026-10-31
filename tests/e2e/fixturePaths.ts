import { fileURLToPath } from 'node:url';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

export function fixturePath(fileName: string): string {
  return FIXTURES_DIR + fileName;
}

export const BAUHAUS_FIXTURE = fixturePath(
  'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
);
