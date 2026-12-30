/**
 * A project name made safe to start a file name with: characters Windows and
 * macOS refuse in file names, control characters and invisible direction or
 * zero-width characters removed (the name may come from someone else's
 * project file), runs of spaces turned into one hyphen, no leading or trailing
 * dot or hyphen, at most 80 characters, counted by code point so a character is never split.
 * '' when nothing is left.
 */
export function fileNameStem(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must go
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/^[-.]+/, '');
  return Array.from(cleaned).slice(0, 80).join('').replace(/[-.]+$/, '');
}
