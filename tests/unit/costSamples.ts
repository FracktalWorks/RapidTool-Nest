import type { NestResultCost, SqueezeAxis } from '../../packages/nest-core/src';

const pick = <T>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];

/**
 * `count` costs of one job packed along `squeezeAxis`, a few tie bands apart:
 * each measure is one value plus a step of 0.3–1.1 bands times −2…2, with
 * float noise, exact ties and whole-number values — where a band-based
 * ranking goes wrong.
 */
export function nearBandCosts(rand: () => number, count: number, squeezeAxis: SqueezeAxis = 'height'): NestResultCost[] {
  const length = Math.round(50 + rand() * 2450);
  const offcut = Math.round(rand() * 31_000) * 100;
  const stair = Math.round(rand() * 10_000) * 100;
  const across = rand() * 1250;
  const lengthStep = pick(rand, [0.3, 0.5, 0.6, 0.9, 1, 1.1]);
  const areaStep = pick(rand, [30, 50, 60, 99, 100, 101]);
  const steps = () => Math.floor(rand() * 5) - 2;
  const noise = () => pick(rand, [0, 0, 1e-9, -1e-9, (rand() - 0.5) * 0.2]);
  return Array.from({ length: count }, () => ({
    placed: rand() < 0.9 ? 30 : 29,
    sheets: rand() < 0.9 ? 1 : 2,
    squeezeAxis,
    usedLength: length + lengthStep * steps() + noise(),
    offcutArea: offcut + areaStep * steps() + noise() * 100,
    stairArea: Math.max(0, stair + areaStep * steps() + noise() * 100),
    usedAcross: rand() < 0.5 ? across : across + (rand() - 0.5) * 2,
  }));
}

/** `count` costs at a real sheet's magnitudes, uniform over a few tie bands of each measure, one axis, equal counts. */
export function closeCosts(rand: () => number, count: number, squeezeAxis: SqueezeAxis = 'height'): NestResultCost[] {
  return Array.from({ length: count }, () => ({
    placed: 30,
    sheets: 1,
    squeezeAxis,
    usedLength: 400 + rand() * 5,
    offcutArea: 1e6 + rand() * 1000,
    stairArea: rand() * 1000,
    usedAcross: rand() * 1250,
  }));
}
