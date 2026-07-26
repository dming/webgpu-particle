/**
 * Live particle simulation entry (CPU → GPU compute).
 * Week 1 fills CPU fountain; Week 2 moves update to compute.
 */
export type ParticleSnapshot = {
  /** Byte length hint for bake capture hooks. */
  count: number;
  time: number;
};

export function createParticleSystemStub(): {
  mode: 'live';
  captureSnapshot: (time: number) => ParticleSnapshot;
} {
  return {
    mode: 'live',
    captureSnapshot: (time) => ({ count: 0, time }),
  };
}
