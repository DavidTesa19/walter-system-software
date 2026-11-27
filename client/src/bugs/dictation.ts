// Where dictated text goes in the bug report form (pure, no DOM).

export const DICTATED_TITLE_MAX = 80;

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

// The end of the first sentence: the next one starts with a capital letter,
// so "19. 10. 2026" is not cut.
const FIRST_SENTENCE = /^.*?[.!?…](?=\s+[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ„"(]|$)/u;

/**
 * A title from what was dictated: its first sentence, without the closing full
 * stop, at most DICTATED_TITLE_MAX characters (cut between words).
 */
export function titleFromDictation(spoken: string): string {
  const text = tidy(spoken);
  if (!text) return '';
  const sentence = (FIRST_SENTENCE.exec(text)?.[0] ?? text).replace(/[.…\s]+$/u, '');
  const title = sentence.charAt(0).toLocaleUpperCase('cs') + sentence.slice(1);
  if (title.length <= DICTATED_TITLE_MAX) return title;
  const limit = DICTATED_TITLE_MAX - 1;
  const space = title.lastIndexOf(' ', limit);
  return `${title.slice(0, space > limit / 2 ? space : limit).replace(/[\s,;:–-]+$/u, '')}…`;
}

/**
 * Puts dictated text into `current` at `caret` (null: at the end), with a
 * space on either side where one is missing. Nothing already written is
 * replaced; text that would pass `maxLength` is cut. Returns the new value
 * and where the caret belongs afterwards.
 */
export function insertDictation(current: string, spoken: string, caret: number | null, maxLength: number): { value: string; caret: number } {
  const at = caret === null ? current.length : Math.max(0, Math.min(caret, current.length));
  const text = tidy(spoken);
  if (!text) return { value: current, caret: at };
  const before = current.slice(0, at);
  const after = current.slice(at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const room = Math.max(0, maxLength - current.length - lead.length - trail.length);
  const added = text.slice(0, room);
  if (!added) return { value: current, caret: at };
  return { value: `${before}${lead}${added}${trail}${after}`, caret: before.length + lead.length + added.length };
}
