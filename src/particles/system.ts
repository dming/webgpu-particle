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
import { createParticleCompactor } from './compact';
import { FOUNTAIN_PRESET } from './effects/presets';
import { readbackBakeSamples } from './readback';
import { createParticleRenderer } from './render';
import { createParticleSim } from './sim';
import {
  PARTICLE_COUNT,
  PARTICLE_FLOATS,
  PARTICLE_STRIDE,
  type ParticleSnapshot,
  type ParticleSystemConfig,
} from './types';
import { createFrameUniformBuffers, createPlaybackUniformBuffers } from './uniforms';

export type SimMode = 'live' | 'baked';

export type ParticleSystem = {
  mode: SimMode;
  config: ParticleSystemConfig;
  particleBuffer: GPUBuffer;
  bakeAsset: BakeAsset | null;
  playbackTimeScale: number;
  setMode: (mode: SimMode) => void;
  setEffect: (config: ParticleSystemConfig) => void;
  setPlaybackTimeScale: (scale: number) => void;
  recordBake: (options?: Partial<BakeRecordOptions>) => Promise<BakeAsset>;
  loadBake: (asset: BakeAsset) => void;
  clearBake: () => void;
  captureSnapshot: (time: number) => ParticleSnapshot;
  resize: (width: number, height: number) => void;
  frame: (encoder: GPUCommandEncoder, colorView: GPUTextureView, dt: number, time: number) => void;
  destroy: () => void;
};

/**
 * Orchestrate Live sim + compaction/indirect draw + optional bake playback.
 * Heavy GPU work lives in sim/render/compact/bakePlayback modules.
 */
export function createParticleSystem(
  gpu: GpuContext,
  initialConfig: ParticleSystemConfig = FOUNTAIN_PRESET,
): ParticleSystem {
  const { device, format, canvas } = gpu;
  let config = initialConfig;
  const maxCount = Math.max(config.count, PARTICLE_COUNT);
  let liveCount = config.count;
  let mode: SimMode = 'live';
  let bakeAsset: BakeAsset | null = null;
  let playbackTimeScale = 1;

  const particleBuffer = device.createBuffer({
    label: 'particles',
    size: maxCount * PARTICLE_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });

  /** Zero particle storage so compute respawns from a clean dead state. */
  const resetParticles = (): void => {
    const initial = new Float32Array(maxCount * PARTICLE_FLOATS);
    device.queue.writeBuffer(particleBuffer, 0, initial);
  };
  resetParticles();

  const frameUniforms = createFrameUniformBuffers(device);
  const playbackUniforms = createPlaybackUniformBuffers(device);
  const sim = createParticleSim(device, particleBuffer, frameUniforms);
  const compactor = createParticleCompactor(device, particleBuffer, maxCount);
  const renderer = createParticleRenderer(
    device,
    format,
    particleBuffer,
    frameUniforms,
    compactor.aliveIndexBuffer,
    compactor.indirectBuffer,
    canvas.width,
    canvas.height,
  );
  const bakePlayback = createBakePlayback(device, particleBuffer, frameUniforms, playbackUniforms);

  return {
    get mode(): SimMode {
      return mode;
    },
    get config(): ParticleSystemConfig {
      return config;
    },
    particleBuffer,
    get bakeAsset(): BakeAsset | null {
      return bakeAsset;
    },
    get playbackTimeScale(): number {
      return playbackTimeScale;
    },
    /** Switch Live compute update vs baked sample playback. */
    setMode: (next: SimMode): void => {
      if (next === 'baked' && !bakeAsset) {
        throw new Error('No bake loaded — record or load a bake first');
      }
      mode = next;
      if (next === 'live') {
        resetParticles();
      }
    },
    /** Swap preset, reset particles, clear bake (effect changed). */
    setEffect: (next: ParticleSystemConfig): void => {
      if (next.count > maxCount) {
        throw new Error(`Effect count ${next.count} exceeds buffer capacity ${maxCount}`);
      }
      config = next;
      liveCount = next.count;
      bakeAsset = null;
      bakePlayback.destroyGpu();
      mode = 'live';
      resetParticles();
    },
    /** Playback speed multiplier (1 = realtime vs bake clock). */
    setPlaybackTimeScale: (scale: number): void => {
      playbackTimeScale = Math.max(0.05, scale);
    },
    /**
     * Simulate with fixed dt, GPU-readback each frame, build a raw frame-grid bake.
     * Blocks the main thread during mapAsync — fine for learning-scale clips.
     */
    recordBake: async (options: Partial<BakeRecordOptions> = {}): Promise<BakeAsset> => {
      const durationSec = options.durationSec ?? 2;
      const frameRate = options.frameRate ?? 30;
      const frameCount = Math.max(2, Math.ceil(durationSec * frameRate));
      const dt = 1 / frameRate;
      const aspect = canvas.width / Math.max(1, canvas.height);

      mode = 'live';
      resetParticles();

      const samples = new Float32Array(frameCount * liveCount * BAKE_SAMPLE_FLOATS);
      for (let fi = 0; fi < frameCount; fi++) {
        const time = fi * dt;
        const encoder = device.createCommandEncoder({ label: `bake-sim-${fi}` });
        sim.encodeSimulate(encoder, config, liveCount, dt, time, aspect);
        device.queue.submit([encoder.finish()]);

        const frameSamples = await readbackBakeSamples(device, particleBuffer, liveCount);
        samples.set(frameSamples, fi * liveCount * BAKE_SAMPLE_FLOATS);
        options.onProgress?.(fi / (frameCount - 1));
      }

      const keyframeInterval = options.keyframeInterval ?? BAKE_DEFAULT_KEYFRAME_INTERVAL;
      const header: BakeHeader = {
        version: BAKE_VERSION,
        compression: BAKE_COMPRESSION_NONE,
        frameRate,
        frameCount,
        particleCount: liveCount,
        seed: config.seed,
        duration: (frameCount - 1) / frameRate,
        sampleStride: BAKE_SAMPLE_STRIDE,
        effectId: config.id,
        keyframeInterval,
        keyframeCount: frameCount,
        bounds: computeBakeBounds(samples, frameCount, liveCount),
      };

      const asset: BakeAsset = { header, samples };
      bakeAsset = asset;
      liveCount = header.particleCount;
      bakePlayback.upload(asset);
      mode = 'baked';
      options.onProgress?.(1);
      return asset;
    },
    /** Load an existing bake asset and enter baked playback. */
    loadBake: (asset: BakeAsset): void => {
      if (asset.header.particleCount > maxCount) {
        throw new Error('Bake particleCount exceeds buffer capacity');
      }
      bakeAsset = asset;
      liveCount = asset.header.particleCount;
      bakePlayback.upload(asset);
      mode = 'baked';
    },
    /** Drop bake GPU/CPU data and return to Live. */
    clearBake: (): void => {
      bakeAsset = null;
      bakePlayback.destroyGpu();
      mode = 'live';
      resetParticles();
    },
    /** Thin metadata snapshot for tooling / future bake hooks. */
    captureSnapshot: (time: number): ParticleSnapshot => ({ count: liveCount, time }),
    /** Keep depth buffer matched to the canvas drawing-buffer size. */
    resize: (width: number, height: number): void => {
      renderer.resize(width, height);
    },
    /**
     * One frame: update or sample bake → compact alive → drawIndirect billboards.
     */
    frame: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      dt: number,
      time: number,
    ): void => {
      const aspect = canvas.width / Math.max(1, canvas.height);
      if (mode === 'baked') {
        if (!bakeAsset) {
          throw new Error('Baked mode without asset');
        }
        bakePlayback.encodeSample(
          encoder,
          bakeAsset,
          config,
          liveCount,
          time,
          playbackTimeScale,
          aspect,
        );
      } else {
        sim.encodeSimulate(encoder, config, liveCount, dt, time, aspect);
      }
      compactor.encode(encoder, liveCount);
      renderer.encodeRender(encoder, colorView, config, canvas.width, canvas.height);
    },
    /** Release GPU buffers/textures owned by this system. */
    destroy: (): void => {
      bakePlayback.destroy();
      renderer.destroy();
      compactor.destroy();
      particleBuffer.destroy();
      frameUniforms.buffer.destroy();
    },
  };
}
