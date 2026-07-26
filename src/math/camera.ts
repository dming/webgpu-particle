/** Placeholder for look-at / orbit camera used by particle billboards later. */
export type Vec3 = [number, number, number];

export function identity4(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
