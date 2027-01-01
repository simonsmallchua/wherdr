// Delay before reconnect attempt n: base × 2^n, capped, then scaled by a
// random 0.5–1.5 (jitter) so the devices a restart cut do not all retry in step.
export function backoff(base: number, cap: number, n: number) {
  return Math.min(cap, base * 2 ** n) * (0.5 + Math.random())
}
