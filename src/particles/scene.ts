import type { GpuContext } from '../core/gpu';
import { computeBakeBounds } from '../bake/compress';
import {
  BAKE_COMPRESSION_NONE,
  BAKE_DEFAULT_KEYFRAME_INTERVAL,
  BAKE_SAMPLE_FLOATS,
  BAKE_SAMPLE_STRIDE,
  BAKE_VERSION,
  type BakeAsset,
  type BakeHeader,
  type BakeRecordOptions,
} from '../bake/format';
import { createBakePlayback } from './bakePlayback';
import { createBatchedParticleRenderer, type RenderBucket } from './batchedRender';
import { createParticleCompactor } from './compact';
import { EFFECT_PRESETS } from './effects/presets';
import { readbackBakeSamples } from './readback';
import { createParticleSim } from './sim';
import {
  PARTICLE_STRIDE,
  alignParticleCapacity,
  type BlendMode,
  type EffectId,
  type ParticleBufferRange,
  type ParticleSystemConfig,
} from './types';
import {
  createFrameUniformBuffers,
  createPlaybackUniformBuffers,
  writeFrameUniforms,
  type FrameUniformBuffers,
} from './uniforms';

export type SimMode = 'live' | 'baked';

export type SceneSystemInfo = {
  id: EffectId;
  label: string;
  blend: BlendMode;
  enabled: boolean;
  mode: SimMode;
  count: number;
  hasBake: boolean;
};

export type SceneBatchStats = {
  systemCount: number;
  enabledCount: number;
  bucketCount: number;
  drawCount: number;
  buckets: { blend: BlendMode; capacity: number; systemIds: EffectId[] }[];
};

export type ParticleScene = {
  /** Active systems metadata for HUD / UI. */
  listSystems: () => SceneSystemInfo[];
  /** Batching stats for the current packing (draw ≈ bucket count). */
  getBatchStats: () => SceneBatchStats;
  /** Enable or disable a system; disabled ranges are cleared and skipped. */
  setEnabled: (id: EffectId, enabled: boolean) => void;
  /** Toggle enabled; returns the new state. */
  toggleEnabled: (id: EffectId) => boolean;
  /** Focus system for bake / mode controls. */
  setFocus: (id: EffectId) => void;
  getFocus: () => EffectId;
  setMode: (id: EffectId, mode: SimMode) => void;
  setPlaybackTimeScale: (scale: number) => void;
  playbackTimeScale: number;
  recordBake: (id: EffectId, options?: Partial<BakeRecordOptions>) => Promise<BakeAsset>;
  resize: (width: number, height: number) => void;
  frame: (encoder: GPUCommandEncoder, colorView: GPUTextureView, dt: number, time: number) => void;
  destroy: () => void;
};

type SceneSlot = {
  id: EffectId;
  config: ParticleSystemConfig;
  enabled: boolean;
  mode: SimMode;
  capacity: number;
  liveCount: number;
  /** Particle index base into the shared buffer. */
  indexBase: number;
  range: ParticleBufferRange;
  frameUniforms: FrameUniformBuffers;
  sim: ReturnType<typeof createParticleSim>;
  bakePlayback: ReturnType<typeof createBakePlayback>;
  bakeAsset: BakeAsset | null;
};

type SceneBucket = {
  blend: BlendMode;
  indexBase: number;
  range: ParticleBufferRange;
  capacity: number;
  systemIds: EffectId[];
  compactor: ReturnType<typeof createParticleCompactor>;
};

/** Pack systems so same-blend ranges are contiguous for one compact/draw. */
function packByBlend(configs: ParticleSystemConfig[]): {
  slots: Omit<
    SceneSlot,
    'enabled' | 'mode' | 'frameUniforms' | 'sim' | 'bakePlayback' | 'bakeAsset' | 'liveCount'
  >[];
  buckets: {
    blend: BlendMode;
    indexBase: number;
    offset: number;
    capacity: number;
    systemIds: EffectId[];
  }[];
  totalParticles: number;
} {
  const additive = configs.filter((c: ParticleSystemConfig) => c.blend === 'additive');
  const premul = configs.filter((c: ParticleSystemConfig) => c.blend === 'premultiplied');
  const ordered = [...additive, ...premul];

  let cursor = 0;
  const slots = ordered.map((config: ParticleSystemConfig) => {
    const capacity = alignParticleCapacity(config.count);
    const indexBase = cursor;
    const offset = indexBase * PARTICLE_STRIDE;
    const size = capacity * PARTICLE_STRIDE;
    cursor += capacity;
    return {
      id: config.id,
      config,
      capacity,
      indexBase,
      range: { offset, size },
    };
  });

  /** Build one contiguous bucket descriptor for a blend group. */
  const makeBucket = (
    blend: BlendMode,
    group: ParticleSystemConfig[],
  ): {
    blend: BlendMode;
    indexBase: number;
    offset: number;
    capacity: number;
    systemIds: EffectId[];
  } | null => {
    if (group.length === 0) {
      return null;
    }
    const ids = new Set(group.map((c: ParticleSystemConfig) => c.id));
    const groupSlots = slots.filter((s) => ids.has(s.id));
    const first = groupSlots[0];
    const capacity = groupSlots.reduce((sum: number, s) => sum + s.capacity, 0);
    return {
      blend,
      indexBase: first.indexBase,
      offset: first.range.offset,
      capacity,
      systemIds: groupSlots.map((s) => s.id),
    };
  };

  const buckets = [makeBucket('additive', additive), makeBucket('premultiplied', premul)].filter(
    (b): b is NonNullable<typeof b> => b !== null,
  );

  return { slots, buckets, totalParticles: cursor };
}

/**
 * Multi-system scene: shared particle pool packed by blend, one drawIndirect per bucket.
 */
export function createParticleScene(
  gpu: GpuContext,
  configs: ParticleSystemConfig[] = [
    EFFECT_PRESETS.fountain,
    EFFECT_PRESETS.fireworks,
    EFFECT_PRESETS.smoke,
  ],
): ParticleScene {
  const { device, format, canvas } = gpu;
  if (configs.length === 0) {
    throw new Error('ParticleScene requires at least one system config');
  }

  const packed = packByBlend(configs);
  const particleBuffer = device.createBuffer({
    label: 'particles-shared',
    size: packed.totalParticles * PARTICLE_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });

  /** Zero one particle subrange (disabled system or full reset). */
  const clearRange = (range: ParticleBufferRange): void => {
    const floats = range.size / 4;
    device.queue.writeBuffer(particleBuffer, range.offset, new Float32Array(floats));
  };
  clearRange({ offset: 0, size: packed.totalParticles * PARTICLE_STRIDE });

  const sceneUniforms = createFrameUniformBuffers(device);
  let playbackTimeScale = 1;
  let focusId: EffectId = configs[0].id;

  const slots: SceneSlot[] = packed.slots.map((base) => {
    const frameUniforms = createFrameUniformBuffers(device);
    const playbackUniforms = createPlaybackUniformBuffers(device);
    return {
      ...base,
      enabled: true,
      mode: 'live' as SimMode,
      liveCount: base.config.count,
      frameUniforms,
      sim: createParticleSim(device, particleBuffer, frameUniforms),
      bakePlayback: createBakePlayback(device, particleBuffer, frameUniforms, playbackUniforms),
      bakeAsset: null,
    };
  });

  const slotById = new Map(slots.map((s: SceneSlot) => [s.id, s]));

  const buckets: SceneBucket[] = packed.buckets.map((b) => {
    const range: ParticleBufferRange = {
      offset: b.offset,
      size: b.capacity * PARTICLE_STRIDE,
    };
    return {
      blend: b.blend,
      indexBase: b.indexBase,
      range,
      capacity: b.capacity,
      systemIds: b.systemIds,
      compactor: createParticleCompactor(device, particleBuffer, b.capacity),
    };
  });

  const renderBuckets: RenderBucket[] = buckets.map((b: SceneBucket) => ({
    blend: b.blend,
    aliveIndexBuffer: b.compactor.aliveIndexBuffer,
    indirectBuffer: b.compactor.indirectBuffer,
  }));

  const renderer = createBatchedParticleRenderer(
    device,
    format,
    particleBuffer,
    sceneUniforms,
    renderBuckets,
    canvas.width,
    canvas.height,
  );

  /** Resolve a slot or throw. */
  const requireSlot = (id: EffectId): SceneSlot => {
    const slot = slotById.get(id);
    if (!slot) {
      throw new Error(`Unknown system id: ${id}`);
    }
    return slot;
  };

  /** Write shared camera uniforms used by all bucket draws. */
  const writeSceneCamera = (time: number, aspect: number): void => {
    const focus = requireSlot(focusId);
    const viewConfig =
      slots.find((s: SceneSlot) => s.enabled)?.config ?? focus.config;
    writeFrameUniforms(device, sceneUniforms, viewConfig, 0, 0, time, aspect);
  };

  return {
    listSystems: (): SceneSystemInfo[] =>
      slots.map((s: SceneSlot) => ({
        id: s.id,
        label: s.config.label,
        blend: s.config.blend,
        enabled: s.enabled,
        mode: s.mode,
        count: s.liveCount,
        hasBake: !!s.bakeAsset,
      })),
    getBatchStats: (): SceneBatchStats => ({
      systemCount: slots.length,
      enabledCount: slots.filter((s: SceneSlot) => s.enabled).length,
      bucketCount: buckets.length,
      drawCount: renderer.drawCount,
      buckets: buckets.map((b: SceneBucket) => ({
        blend: b.blend,
        capacity: b.capacity,
        systemIds: b.systemIds,
      })),
    }),
    setEnabled: (id: EffectId, enabled: boolean): void => {
      const slot = requireSlot(id);
      slot.enabled = enabled;
      if (!enabled) {
        clearRange(slot.range);
      }
    },
    toggleEnabled: (id: EffectId): boolean => {
      const slot = requireSlot(id);
      const next = !slot.enabled;
      slot.enabled = next;
      if (!next) {
        clearRange(slot.range);
      }
      return next;
    },
    setFocus: (id: EffectId): void => {
      requireSlot(id);
      focusId = id;
    },
    getFocus: (): EffectId => focusId,
    setMode: (id: EffectId, mode: SimMode): void => {
      const slot = requireSlot(id);
      if (mode === 'baked' && !slot.bakeAsset) {
        throw new Error(`No bake loaded for ${id}`);
      }
      slot.mode = mode;
      if (mode === 'live') {
        clearRange(slot.range);
      }
    },
    setPlaybackTimeScale: (scale: number): void => {
      playbackTimeScale = Math.max(0.05, scale);
    },
    get playbackTimeScale(): number {
      return playbackTimeScale;
    },
    recordBake: async (
      id: EffectId,
      options: Partial<BakeRecordOptions> = {},
    ): Promise<BakeAsset> => {
      const slot = requireSlot(id);
      const durationSec = options.durationSec ?? 2;
      const frameRate = options.frameRate ?? 30;
      const frameCount = Math.max(2, Math.ceil(durationSec * frameRate));
      const dt = 1 / frameRate;
      const aspect = canvas.width / Math.max(1, canvas.height);

      slot.mode = 'live';
      clearRange(slot.range);

      const samples = new Float32Array(frameCount * slot.liveCount * BAKE_SAMPLE_FLOATS);
      for (let fi = 0; fi < frameCount; fi++) {
        const time = fi * dt;
        const encoder = device.createCommandEncoder({ label: `bake-sim-${id}-${fi}` });
        slot.sim.encodeSimulate(
          encoder,
          slot.config,
          slot.liveCount,
          dt,
          time,
          aspect,
          slot.indexBase,
        );
        device.queue.submit([encoder.finish()]);

        const frameSamples = await readbackBakeSamples(
          device,
          particleBuffer,
          slot.liveCount,
          slot.range.offset,
        );
        samples.set(frameSamples, fi * slot.liveCount * BAKE_SAMPLE_FLOATS);
        options.onProgress?.(fi / (frameCount - 1));
      }

      const keyframeInterval = options.keyframeInterval ?? BAKE_DEFAULT_KEYFRAME_INTERVAL;
      const header: BakeHeader = {
        version: BAKE_VERSION,
        compression: BAKE_COMPRESSION_NONE,
        frameRate,
        frameCount,
        particleCount: slot.liveCount,
        seed: slot.config.seed,
        duration: (frameCount - 1) / frameRate,
        sampleStride: BAKE_SAMPLE_STRIDE,
        effectId: slot.config.id,
        keyframeInterval,
        keyframeCount: frameCount,
        bounds: computeBakeBounds(samples, frameCount, slot.liveCount),
      };

      const asset: BakeAsset = { header, samples };
      slot.bakeAsset = asset;
      slot.bakePlayback.upload(asset);
      slot.mode = 'baked';
      slot.enabled = true;
      options.onProgress?.(1);
      return asset;
    },
    resize: (width: number, height: number): void => {
      renderer.resize(width, height);
    },
    frame: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      dt: number,
      time: number,
    ): void => {
      const aspect = canvas.width / Math.max(1, canvas.height);

      for (const slot of slots) {
        if (!slot.enabled) {
          continue;
        }
        if (slot.mode === 'baked') {
          if (!slot.bakeAsset) {
            throw new Error(`Baked mode without asset (${slot.id})`);
          }
          slot.bakePlayback.encodeSample(
            encoder,
            slot.bakeAsset,
            slot.config,
            slot.liveCount,
            time,
            playbackTimeScale,
            aspect,
            slot.indexBase,
          );
        } else {
          slot.sim.encodeSimulate(
            encoder,
            slot.config,
            slot.liveCount,
            dt,
            time,
            aspect,
            slot.indexBase,
          );
        }
      }

      // Disabled systems stay cleared; compact still scans full blend span (dead skipped).
      for (const bucket of buckets) {
        bucket.compactor.encode(encoder, bucket.capacity, bucket.indexBase);
      }

      writeSceneCamera(time, aspect);
      const clearColor = slots.find((s: SceneSlot) => s.enabled)?.config.clearColor ?? {
        r: 0.02,
        g: 0.03,
        b: 0.05,
        a: 1,
      };
      renderer.encodeRender(encoder, colorView, clearColor, canvas.width, canvas.height);
    },
    destroy: (): void => {
      renderer.destroy();
      for (const bucket of buckets) {
        bucket.compactor.destroy();
      }
      for (const slot of slots) {
        slot.bakePlayback.destroy();
        slot.frameUniforms.buffer.destroy();
      }
      sceneUniforms.buffer.destroy();
      particleBuffer.destroy();
    },
  };
}
