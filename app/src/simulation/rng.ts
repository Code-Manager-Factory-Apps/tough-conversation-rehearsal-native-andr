/**
 * Deterministic 32-bit PRNG (Mulberry32) and selection helpers.
 * Pure functions only: no shared mutable state.
 */

export function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function nextRandom(seed: number, salt = 0): number {
  let t = ((seed >>> 0) + (salt >>> 0) + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function pickDeterministic<T>(
  items: readonly T[],
  seed: number,
  salt: number,
  avoid?: ReadonlySet<T>,
): T {
  if (items.length === 0) {
    throw new Error("pickDeterministic requires a non-empty array");
  }
  const candidates = avoid
    ? items.filter((item) => !avoid.has(item))
    : items;
  const pool = candidates.length > 0 ? candidates : items;
  const index = Math.floor(nextRandom(seed, salt) * pool.length) % pool.length;
  return pool[index] as T;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
