/** A small line diff (LCS) showing only changed lines with +/- prefixes, capped for display. */
export function lineDiff(before: string, after: string, max = 200): string {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (dp[i] as Uint32Array)[j] =
        a[i] === b[j]
          ? ((dp[i + 1] as Uint32Array)[j + 1] as number) + 1
          : Math.max(
              (dp[i + 1] as Uint32Array)[j] as number,
              (dp[i] as Uint32Array)[j + 1] as number,
            );
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while ((i < n || j < m) && out.length < max) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (
      j < m &&
      (i >= n ||
        ((dp[i] as Uint32Array)[j + 1] as number) >= ((dp[i + 1] as Uint32Array)[j] as number))
    ) {
      out.push(`+ ${b[j++]}`);
    } else {
      out.push(`- ${a[i++]}`);
    }
  }
  if (out.length >= max) out.push("… (diff truncated)");
  return out.join("\n");
}
