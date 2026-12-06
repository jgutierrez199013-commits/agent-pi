/**
 * Cut a memory body to `max` characters and say so. A silent slice made
 * recalled rows look complete when they were not; the marker tells the
 * reader how much is missing.
 */
export function clip(body: string, max: number): string {
  if (body.length <= max) return body;
  return `${body.slice(0, max)}… [+${body.length - max} chars cut]`;
}
