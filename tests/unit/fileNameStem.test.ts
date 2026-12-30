import { describe, it, expect } from 'vitest';
import { fileNameStem } from '../../src/utils/fileNameStem';

describe('fileNameStem', () => {
  it('turns spaces into hyphens and keeps letters, digits and accents', () => {
    expect(fileNameStem('Bracket job 12')).toBe('Bracket-job-12');
    expect(fileNameStem('  Café   plates  ')).toBe('Café-plates');
  });

  it('removes characters Windows and macOS refuse in file names, and control characters', () => {
    expect(fileNameStem('A/B\\C:D*E?F"G<H>I|J')).toBe('ABCDEFGHIJ');
    expect(fileNameStem('tab\there\u0000')).toBe('tabhere');
  });

  it('leaves no leading or trailing dot or hyphen', () => {
    expect(fileNameStem('..hidden')).toBe('hidden');
    expect(fileNameStem('- job')).toBe('job');
    expect(fileNameStem('job - ')).toBe('job');
    expect(fileNameStem('job.')).toBe('job');
  });

  it('keeps at most 80 characters, never splitting an emoji', () => {
    expect(fileNameStem('x'.repeat(200))).toHaveLength(80);
    const stem = fileNameStem('x'.repeat(79) + '🔩🔩');
    expect(stem).toBe('x'.repeat(79) + '🔩');
  });

  it('removes invisible direction and zero-width characters', () => {
    expect(fileNameStem('job\u202Egpj.exe')).toBe('jobgpj.exe');
    expect(fileNameStem('a\u200Bb\uFEFFc\u2066d')).toBe('abcd');
  });

  it('gives an empty stem when nothing usable is left', () => {
    expect(fileNameStem('')).toBe('');
    expect(fileNameStem('???')).toBe('');
  });
});
