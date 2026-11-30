/**
 * Hebrew number agreement.
 *
 * "1 הערות" and "ב-1 עוגות" are what string concatenation produces, and they
 * sit on the most-read lines of the product. Hebrew puts the numeral AFTER a
 * singular noun ("הערה אחת") and before a plural one ("3 הערות").
 */
export function pluralHe(n: number, one: string, many: string): string {
  return n === 1 ? one : `${n} ${many}`;
}

/** Common nouns, so every screen says them the same way. */
export const HE = {
  notes: (n: number) => pluralHe(n, "הערה אחת", "הערות"),
  blockers: (n: number) => pluralHe(n, "בעיה חוסמת אחת", "בעיות חוסמות"),
  builds: (n: number) => pluralHe(n, "עוגה אחת", "עוגות"),
  parts: (n: number) => pluralHe(n, "חלק אחד", "חלקים"),
  copies: (n: number) => pluralHe(n, "עותק אחד", "עותקים"),
  holes: (n: number) => pluralHe(n, "חור אחד", "חורים"),
  cages: (n: number) => pluralHe(n, "כלוב אחד", "כלובים"),
};
