// Browser-safe part of the voice package: language rules only, no Node or speech SDK imports.
export { normaliseTranscript, type Normalised } from './normalise.ts';
export { speakable, sentences, PHRASES, DATA_DATE } from './speakable.ts';
