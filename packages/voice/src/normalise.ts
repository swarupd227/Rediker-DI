// Normalising spoken school language (spec 7.7). The input box shows the result, so the user sees
// what was understood before it is sent. SSNs and card numbers are removed before anything is
// stored (spec 7.9), and spoken student numbers are flagged for on-screen lookup (FE-VOICE-051),
// never acted on from voice alone.
import type { SpokenIdentifier } from '@rdi/block-schemas';

const ONES: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const DIGIT_WORDS = ['zero', 'oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const ORDINAL_QUARTER: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4 };
const UNITS = /^(dollars?|bucks|percent|days?|months?|years?|plus|k|students?|incidents?|absences?|tardies)$/i;
const ORDINAL_GRADE: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
};
const YEAR_UNIT = 'one|two|three|four|five|six|seven|eight|nine';

const isNumberWord = (w: string) => w in ONES || w in TENS || w in SCALES || w === 'hundred';

/** Parses a run of number words, such as "two point five million" or "sixty thousand". */
function parseWords(words: string[]): number | null {
  let total = 0;
  let current = 0;
  let decimals = '';
  let inDecimal = false;
  let seen = false;
  for (const w of words) {
    if (w === 'and' || w === 'a') continue;
    if (w === 'point') {
      inDecimal = true;
      continue;
    }
    if (inDecimal && w in ONES && ONES[w]! < 10) {
      decimals += String(ONES[w]);
      continue;
    }
    if (w in ONES) current += ONES[w]!;
    else if (w in TENS) current += TENS[w]!;
    else if (w === 'hundred') current = (current || 1) * 100;
    else if (w in SCALES) {
      total += (current + (decimals ? Number(`0.${decimals}`) : 0) || 1) * SCALES[w]!;
      current = 0;
      decimals = '';
      inDecimal = false;
    } else return null;
    seen = true;
  }
  if (!seen) return null;
  return total + current + (decimals ? Number(`0.${decimals}`) : 0);
}

const grouped = (n: number) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 }));

function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

export interface Normalised {
  /** The transcript with SSNs and card numbers removed. */
  text: string;
  /** What goes in the input box and, once the user agrees, to the Concierge. */
  normalised: string;
  identifiers: SpokenIdentifier[];
  redactions: string[];
}

export function normaliseTranscript(raw: string): Normalised {
  const redactions: string[] = [];
  const identifiers: SpokenIdentifier[] = [];
  let t = ` ${raw.trim()} `;

  // Spoken digit strings ("four five two one") become digits first, so they are not summed.
  const digitRun = new RegExp(`\\b(?:(?:${DIGIT_WORDS.join('|')})[\\s,-]+){2,}(?:${DIGIT_WORDS.join('|')})\\b`, 'gi');
  t = t.replace(digitRun, (m) => m.toLowerCase().split(/[\s,-]+/).map((w) => String(ONES[w] ?? '')).join(''));

  // Remove what must never be stored (spec 7.9), whether dictated or recognised as numerals.
  t = t.replace(/\b\d{3}[- ]?\d{2}[- ]?\d{4}\b(?=.{0,20}\b(social|ssn)\b)|\b(?:social security|ssn)\b[^\d]{0,20}\d{3}[- ]?\d{2}[- ]?\d{4}/gi, () => {
    redactions.push('SSN');
    return '[SSN removed]';
  });
  t = t.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => {
    redactions.push('SSN');
    return '[SSN removed]';
  });
  t = t.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length < 13 || !luhn(d)) return m;
    redactions.push('CARD');
    return '[card number removed] ';
  });
  const text = t.trim();

  // Student numbers: keep only the last four, for an on-screen lookup.
  t = t.replace(/\b(student)(?:\s+(?:number|no\.?|#|id))?\s+(?:ending(?:\s+in)?\s+)?(\d{4,12})\b/gi, (_m, kind: string, digits: string) => {
    const last4 = digits.slice(-4);
    identifiers.push({ kind: 'student', last4 });
    return `${kind.toLowerCase()} …${last4}`;
  });

  // School years said as two years ("twenty twenty-six twenty-seven", "twenty twenty six to twenty seven"), before the number words are summed.
  const yearWord = `twenty[\\s-]+(?:${YEAR_UNIT})`;
  t = t.replace(new RegExp(`\\btwenty[\\s-]+(${yearWord})(?:[\\s-]+(?:to|through|dash))?[\\s-]+(${yearWord})\\b`, 'gi'), (_m, a: string, b: string) => {
    const unit = (w: string) => ONES[w.toLowerCase().split(/[\s-]+/).at(-1)!]!;
    return `20${20 + unit(a)}-${20 + unit(b)}`;
  });
  t = t.replace(/\b(20\d{2})\s*(?:to|through|-|–)\s*(?:20)?(\d{2})\b/g, '$1-$2');

  // Grade levels: "ninth grade", "grade nine", "ninth graders", "kinder", "pre k".
  t = t
    .replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\s+grad(e|ers?)\b/gi, (_m, o: string, end: string) => `grade ${ORDINAL_GRADE[o.toLowerCase()]}${/ers?$/i.test(end) ? ' students' : ''}`)
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\s+grad(e|ers?)\b/gi, (_m, n: string, end: string) => `grade ${n}${/ers?$/i.test(end) ? ' students' : ''}`)
    .replace(/\bgrade\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi, (_m, w: string) => `grade ${ONES[w.toLowerCase()]}`)
    .replace(/\b(?:kinder|kindy|k\s+garten)\b/gi, 'kindergarten')
    .replace(/\bpre[\s-]?(?:k|kay)\b/gi, 'pre-K');

  // Homeroom codes: "homeroom nine b" → "homeroom 9B".
  t = t.replace(/\b(homeroom)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+([a-h])\b/gi, (_m, h: string, n: string, letter: string) => `${h.toLowerCase()} ${/\d/.test(n) ? n : ONES[n.toLowerCase()]}${letter.toUpperCase()}`);

  // Acronyms a recogniser splits into words or letters ("g p a", "a d a", "i e p").
  t = t
    .replace(/\bg\.?\s+p\.?\s+a\.?(?=\s|$)/gi, 'GPA')
    .replace(/\ba\.?\s+d\.?\s+a\.?(?=\s|$)/gi, 'ADA')
    .replace(/\bi\.?\s+e\.?\s+p\.?(?=\s|$)/gi, 'IEP');

  // Number words to numerals, when they are clearly a quantity.
  t = t.replace(/\b[a-z]+(?:[\s-]+[a-z]+)*\b/gi, (phrase) => {
    const words = phrase.split(/([\s-]+)/);
    let out = '';
    let i = 0;
    while (i < words.length) {
      const w = words[i]!.toLowerCase();
      // A run starts on a count; "thousand" after a numeral ("60 thousand") is handled below.
      if (!isNumberWord(w) || w === 'oh' || w in SCALES || w === 'hundred') {
        out += words[i];
        i++;
        continue;
      }
      let j = i;
      const run: string[] = [];
      while (j < words.length) {
        const x = words[j]!.toLowerCase();
        if (/^[\s-]+$/.test(x)) {
          j++;
          continue;
        }
        if (isNumberWord(x) || ((x === 'point' || x === 'and') && run.length)) {
          run.push(x);
          j++;
        } else break;
      }
      while (run.length && (run.at(-1) === 'and' || run.at(-1) === 'point')) {
        run.pop();
        j -= 2;
      }
      const next = words.slice(j).find((x) => !/^[\s-]+$/.test(x)) ?? '';
      const value = parseWords(run);
      const quantity = run.length > 1 || UNITS.test(next) || value! >= 10;
      if (value === null || !quantity) {
        out += words.slice(i, j).join('');
      } else {
        out += grouped(value);
        // Keep the separator before the next word.
        const sep = words[j - 1] && /^[\s-]+$/.test(words[j - 1]!) ? words[j - 1] : '';
        out += sep;
      }
      i = j;
    }
    return out;
  });

  t = t
    // Money: "2.5 million dollars", "$2.5 million", "60,000 dollars".
    .replace(/(\$\s?)?(\d[\d,]*(?:\.\d+)?)\s*(thousand|million|billion)\b(?:\s*(dollars?|bucks)\b)?/gi, (_m, dollar: string | undefined, n: string, scale: string, word: string | undefined) => {
      const v = Number(n.replace(/,/g, '')) * SCALES[scale.toLowerCase()]!;
      return `${dollar || word ? '$' : ''}${grouped(v)}`;
    })
    .replace(/(\d[\d,]*(?:\.\d+)?)\s*(?:dollars?|bucks)\b/gi, (_m, n: string) => `$${grouped(Number(n.replace(/,/g, '')))}`)
    .replace(/(\d+(?:\.\d+)?)\s*percent\b/gi, '$1%')
    // Quarters.
    .replace(/\b(?:q|quarter)\s*(one|two|three|four|1|2|3|4)\b/gi, (_m, q: string) => `Q${ONES[q.toLowerCase()] ?? q}`)
    .replace(/\b(first|second|third|fourth)\s+quarter\b/gi, (_m, o: string) => `Q${ORDINAL_QUARTER[o.toLowerCase()]}`)
    // Thresholds: "3 plus incidents".
    .replace(/\b(\d{1,3})\s*plus\b/gi, '$1+');

  const normalised = t.replace(/\s+/g, ' ').trim();
  return { text, normalised: normalised ? normalised[0]!.toUpperCase() + normalised.slice(1) : '', identifiers, redactions };
}
