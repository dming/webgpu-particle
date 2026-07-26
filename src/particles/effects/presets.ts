import presetsJson from './presets.json';
import type { BlendMode, EffectId, ParticleSystemConfig } from '../types';

/** JSON file shape before deg→rad and seed parsing. */
type EffectPresetJson = {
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
  /** Cone half-angle in degrees (converted to radians at load). */
  coneAngleDeg: number;
  /** Number or hex string like "0xc0ffee". */
  seed: number | string;
  blend: BlendMode;
  drag: number;
  sizeGrow: number;
  wind: [number, number, number];
  noiseAmp: number;
  burstPeriod: number;
  colorA: [number, number, number, number];
  colorB: [number, number, number, number];
  cameraTarget: [number, number, number];
  cameraRadius: number;
  clearColor: { r: number; g: number; b: number; a: number };
};

type PresetsFile = Record<EffectId, EffectPresetJson>;

/** Parse decimal or 0x-prefixed hex seed from JSON. */
function parseSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    return seed >>> 0;
  }
  const trimmed = seed.trim();
  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    return Number.parseInt(trimmed, 16) >>> 0;
  }
  const asNum = Number(trimmed);
  if (!Number.isFinite(asNum)) {
    throw new Error(`Invalid preset seed: ${seed}`);
  }
  return asNum >>> 0;
}

/** Convert one JSON preset into runtime ParticleSystemConfig. */
function hydratePreset(raw: EffectPresetJson): ParticleSystemConfig {
  return {
    id: raw.id,
    label: raw.label,
    count: raw.count,
    gravity: raw.gravity,
    emitterPos: raw.emitterPos,
    speedMin: raw.speedMin,
    speedMax: raw.speedMax,
    lifeMin: raw.lifeMin,
    lifeMax: raw.lifeMax,
    size: raw.size,
    coneAngle: (raw.coneAngleDeg * Math.PI) / 180,
    seed: parseSeed(raw.seed),
    blend: raw.blend,
    drag: raw.drag,
    sizeGrow: raw.sizeGrow,
    wind: raw.wind,
    noiseAmp: raw.noiseAmp,
    burstPeriod: raw.burstPeriod,
    colorA: raw.colorA,
    colorB: raw.colorB,
    cameraTarget: raw.cameraTarget,
    cameraRadius: raw.cameraRadius,
    clearColor: raw.clearColor,
  };
}

/** Load and hydrate all effect presets from presets.json. */
function loadEffectPresets(file: PresetsFile): Record<EffectId, ParticleSystemConfig> {
  return {
    fountain: hydratePreset(file.fountain),
    fireworks: hydratePreset(file.fireworks),
    smoke: hydratePreset(file.smoke),
  };
}

export const EFFECT_PRESETS: Record<EffectId, ParticleSystemConfig> = loadEffectPresets(
  presetsJson as PresetsFile,
);

export const FOUNTAIN_PRESET: ParticleSystemConfig = EFFECT_PRESETS.fountain;
export const FIREWORKS_PRESET: ParticleSystemConfig = EFFECT_PRESETS.fireworks;
export const SMOKE_PRESET: ParticleSystemConfig = EFFECT_PRESETS.smoke;

/** Resolve a preset by id (defaults to fountain). */
export function getEffectPreset(id: string): ParticleSystemConfig {
  if (id === 'fountain' || id === 'fireworks' || id === 'smoke') {
    return EFFECT_PRESETS[id];
  }
  return FOUNTAIN_PRESET;
}
