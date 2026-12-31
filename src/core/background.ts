/**
 * Work that goes on after the answer has been sent. A serverless host freezes the
 * process at that moment unless it is told to wait, which is what this does; a normal
 * server simply carries on. (Vercel's documented request context, the same one that
 * its own `waitUntil` helper reads.)
 */
export function inBackground(label: string, work: Promise<unknown>): void {
  const settled = work.catch((e) => console.error(`[${label}]`, e instanceof Error ? e.message : e));
  const context = (globalThis as Record<symbol, any>)[Symbol.for("@vercel/request-context")]?.get?.();
  context?.waitUntil?.(settled);
}
