/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** A run of 20+ token characters with high entropy: likely a key, token or signature. */
export const SECRETISH_RUN = /[A-Za-z0-9_\-+/=.%:]{20,}/g;

export function looksSecret(s: string, minLength = 20): boolean {
  return s.length >= minLength && entropy(s) >= 3.5 && /[A-Za-z]/.test(s) && /\d/.test(s);
}
