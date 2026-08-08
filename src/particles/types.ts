/** Particle GPU layout — keep in sync with shaders/update.wgsl & render.wgsl */

export const PARTICLE_FLOATS = 16; // 64 bytes
export const PARTICLE_STRIDE = PARTICLE_FLOATS * 4;
export const PARTICLE_COUNT = 8192;
export const WORKGROUP_SIZE = 64;
/** Typical minStorageBufferOffsetAlignment; keep particle ranges bindable. */
export const STORAGE_BUFFER_ALIGN = 256;

/** Byte range into a shared particle storage buffer. */
export type ParticleBufferRange = {
  offset: number;
  size: number;
};

/** Round capacity up so `count * PARTICLE_STRIDE` is STORAGE_BUFFER_ALIGN-aligned. */
export function alignParticleCapacity(count: number): number {
  const perAlign = STORAGE_BUFFER_ALIGN / PARTICLE_STRIDE;
  return Math.max(perAlign, Math.ceil(count / perAlign) * perAlign);
}

/**
 * Layout (64B):
 *  pos.xyz, life
 *  vel.xyz, size
 *  color.rgba
 *  maxLife, baseSize, pad, pad
 */
export type BlendMode = 'additive' | 'premultiplied';

export type EffectId = 'fountain' | 'fireworks' | 'smoke';

/** CPU-side effect / emitter description uploaded into FrameUniforms. */
export type ParticleSystemConfig = {
  id: EffectId;
  label: string;
  count: number;
  gravity: number;
  emitterPos: [number, number, number];
  speedMin: number;
  speedMax: number;
  lifeMin: number;
  lifeMax: number;
  size: number;
  /** Cone half-angle in radians around +Y (fountain); ignored for radial burst. */
  coneAngle: number;
  seed: number;
  blend: BlendMode;
  /** Linear drag coefficient applied each frame (smoke). */
  drag: number;
  /** Size multiplier growth over life (0 = constant, smoke > 0 grows). */
  sizeGrow: number;
  wind: [number, number, number];
  /** Procedural noise acceleration strength. */
  noiseAmp: number;
  /** Fireworks: seconds between burst emission windows. */
  burstPeriod: number;
  /** Spawn color endpoints (lerped per particle). */
  colorA: [number, number, number, number];
  colorB: [number, number, number, number];
  /** Orbit camera look target / radius tweaks. */
  cameraTarget: [number, number, number];
  cameraRadius: number;
  clearColor: { r: number; g: number; b: number; a: number };
};

export type ParticleSnapshot = {
  count: number;
  time: number;
};

/** Map effect id → shader effect_mode u32. */
export function effectModeIndex(id: EffectId): number {
  switch (id) {
    case 'fountain':
      return 0;
    case 'fireworks':
      return 1;
    case 'smoke':
      return 2;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}
