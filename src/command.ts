/**
 * Finds Cora's name in recognized speech and returns what was said after it.
 *
 * Turkish speech recognition may write the name as "Kora", and Turkish adds endings to names ("Kora'ya", "Kora’dan").
 * The name must stand alone or be followed by an apostrophe, so that colleagues called "Koray" aren't mistaken for her.
 */
const NAME = String.raw`(?:[ck]orr?a|jora)(?:['’]\p{L}+)?(?![\p{L}'’])`;
const GREETING = String.raw`(?:hey|hay|hei|ey)`;
const AFTER = String.raw`[\s,.:;!?…-]*`;

const ANYWHERE = new RegExp(String.raw`(?<!\p{L})(?:${GREETING}[\s,]+)?${NAME}${AFTER}`, 'iu');
const AT_START = new RegExp(String.raw`^[\s,.…-]*(?:${GREETING}[\s,]+)?${NAME}${AFTER}`, 'iu');

/** For audio the wake word model picked: it can start with the end of someone's previous sentence. */
export function findCommand(text: string): { named: boolean; command: string } {
  const match = ANYWHERE.exec(text);
  if (!match) return { named: false, command: text.trim() };
  return { named: true, command: text.slice(match.index + match[0].length).trim() };
}

/** For a request that started with the Enter key, where saying her name is optional. */
export function stripName(text: string): string {
  return text.replace(AT_START, '').trim();
}
