/** A number as people type it, with a point or a comma before the decimals. NaN if any of the text is something else. */
export function decimal(text: string): number {
  const t = text.trim().replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}
