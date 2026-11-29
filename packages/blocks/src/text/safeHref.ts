/** Allows in-app deep links only (relative paths, spec 11.4); anything else in agent text is dropped (FE-GEN-010). */
export function safeHref(url: string): string | null {
  return url.startsWith('/') && !url.startsWith('//') ? url : null;
}
