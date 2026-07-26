/**
 * Bake / playback hooks for Part B.
 * Live and baked paths should share the same render entry.
 */
export type BakeHeaderStub = {
  version: 1;
  duration: number;
  frameRate: number;
  particleCapacity: number;
};

/** Placeholder bake module until Part B recording/playback lands. */
export function createBakeStub(): {
  enabled: boolean;
  header: BakeHeaderStub;
} {
  return {
    enabled: false,
    header: {
      version: 1,
      duration: 0,
      frameRate: 60,
      particleCapacity: 0,
    },
  };
}
