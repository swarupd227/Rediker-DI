// Turning on-screen answers into text written for listening (spec 7.11). Short sentences, rounded
// figures said as words, no tables read aloud, the data date stated, and never more than the last
// four digits of a number that identifies a student (FE-VOICE-071).

const SCALE_WORD: Record<string, string> = { K: 'thousand', M: 'million', B: 'billion', T: 'trillion' };

export function speakable(markdown: string): string {
  let t = markdown
    // Markdown to plain words.
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#+\s*/gm, '')
    .replace(/[*_`>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\n+/g, '. ')
    .replace(/[“”]/g, '"');

  t = t
    // Masked identifiers: "…4521" and "(…4521)".
    .replace(/\(?…(\d{4})\)?/g, 'ending in $1')
    // Long digit runs that are not amounts are never read in full.
    .replace(/(?<![\d,.$#])\d{8,}(?![\d,.])/g, (m) => `ending in ${m.slice(-4)}`)
    // Compact money: $1.21B, -$1.1M, $9.7K.
    .replace(/([−-])?\$(\d+(?:\.\d+)?)([KMBT])\b/g, (_m, neg: string | undefined, n: string, s: string) => `${neg ? 'minus ' : ''}${n} ${SCALE_WORD[s]} dollars`)
    .replace(/([−-])?\$(\d[\d,]*(?:\.\d+)?)/g, (_m, neg: string | undefined, n: string) => `${neg ? 'minus ' : ''}${n.replace(/\.00$/, '')} dollars`)
    .replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')
    .replace(/(\d+)\+/g, '$1 plus')
    .replace(/#(\d+)/g, 'number $1')
    .replace(/−/g, 'minus ')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t;
}

/** Splits text into sentences, so each can be captioned while it plays (FE-A11Y-011). */
export function sentences(text: string): string[] {
  return text
    // An initial, as in "J. Ortiz", isn't the end of a sentence.
    .split(/(?<=[.!?])(?<!\b[A-Z]\.)\s+(?=[A-Z0-9"])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Fixed phrases, so the client never asks the gateway to say arbitrary text. */
export const PHRASES = {
  not_heard: 'I didn’t hear anything. Hold the microphone and try again.',
  working: 'Working on that. I’ll show the steps on screen.',
} as const;

/** Spoken data answers state the snapshot they come from (FE-VOICE-091). */
// Always true, however old the snapshot: the figures say their own date where it matters.
export const DATA_DATE = 'Based on the latest snapshot.';
