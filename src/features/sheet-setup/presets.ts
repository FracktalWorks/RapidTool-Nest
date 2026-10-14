/**
 * Standard sheet presets and materials catalog for Step 3 — Sheet Setup.
 * Sourced from real sheet-metal stock standards (US/Imperial and ISO/Metric).
 */

export interface SheetSizePreset {
  id: string;
  name: string;
  width: number;
  height: number;
  standard: 'metric' | 'imperial';
  description: string;
}

export interface MaterialPreset {
  id: string;
  name: string;
  defaultSpacing: number; // recommended kerf / part gap (mm)
  defaultBorderGap: number; // recommended clamp / scrap margin (mm)
  description: string;
}

export const SHEET_SIZE_PRESETS: SheetSizePreset[] = [
  // Imperial
  {
    id: '4x8-ft',
    name: '4 × 8 ft',
    width: 1219,
    height: 2438,
    standard: 'imperial',
    description: 'US Standard 4×8 sheet (1219 × 2438 mm)',
  },
  {
    id: '4x4-ft',
    name: '4 × 4 ft',
    width: 1219,
    height: 1219,
    standard: 'imperial',
    description: 'Square half sheet (1219 × 1219 mm)',
  },
  {
    id: '5x10-ft',
    name: '5 × 10 ft',
    width: 1524,
    height: 3048,
    standard: 'imperial',
    description: 'Large industrial plate (1524 × 3048 mm)',
  },

  // Metric
  {
    id: '1x2-m',
    name: '1000 × 2000 mm',
    width: 1000,
    height: 2000,
    standard: 'metric',
    description: 'Standard Metric Small (1 × 2 m)',
  },
  {
    id: '1.25x2.5-m',
    name: '1250 × 2500 mm',
    width: 1250,
    height: 2500,
    standard: 'metric',
    description: 'Standard Metric Medium (1.25 × 2.5 m)',
  },
  {
    id: '1.5x3-m',
    name: '1500 × 3000 mm',
    width: 1500,
    height: 3000,
    standard: 'metric',
    description: 'Large Laser Bed (1.5 × 3 m)',
  },
  {
    id: '1x1-m',
    name: '1000 × 1000 mm',
    width: 1000,
    height: 1000,
    standard: 'metric',
    description: 'Metric 1m² Sheet (1000 × 1000 mm)',
  },
  {
    id: '600x1200-mm',
    name: '600 × 1200 mm',
    width: 600,
    height: 1200,
    standard: 'metric',
    description: 'Compact Router / Laser Bed (600 × 1200 mm)',
  },
];

export const MATERIAL_PRESETS: MaterialPreset[] = [
  {
    id: 'mild-steel',
    name: 'Mild Steel (CR4 / HR)',
    defaultSpacing: 3,
    defaultBorderGap: 5,
    description: 'Standard laser/plasma sheet metal',
  },
  {
    id: 'stainless-steel',
    name: 'Stainless Steel (304 / 316)',
    defaultSpacing: 2.5,
    defaultBorderGap: 5,
    description: 'High-precision nitrogen cut',
  },
  {
    id: 'aluminum',
    name: 'Aluminum (5052 / 6061)',
    defaultSpacing: 3,
    defaultBorderGap: 5,
    description: 'Lightweight sheet / plate',
  },
  {
    id: 'plywood',
    name: 'Plywood / MDF / Wood',
    defaultSpacing: 4,
    defaultBorderGap: 8,
    description: 'Router / CO2 laser cutting',
  },
  {
    id: 'acrylic',
    name: 'Acrylic / Plastic',
    defaultSpacing: 2,
    defaultBorderGap: 5,
    description: 'Laser beam cut with smooth edge',
  },
];
