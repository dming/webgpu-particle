import updateShader from '../shaders/update.wgsl?raw';
import renderShader from '../shaders/render.wgsl?raw';
import sampleBakeShader from '../shaders/sampleBake.wgsl?raw';
import type { GpuContext } from '../core/gpu';
import { makeOrbitCamera } from '../math/camera';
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
import { computeBakeBounds } from '../bake/compress';
import { FOUNTAIN_PRESET } from './effects/presets';
import { createParticleSampler, createSoftDiscTexture } from './texture';
import {
  PARTICLE_COUNT,
  PARTICLE_FLOATS,
  PARTICLE_STRIDE,
  WORKGROUP_SIZE,
  effectModeIndex,
  type ParticleSnapshot,
  type ParticleSystemConfig,
} from './types';

/** FrameUniforms byte layout — must match WGSL (240 bytes). */
const UNIFORM_FLOATS = 60;
const UNIFORM_SIZE = UNIFORM_FLOATS * 4;
const PLAYBACK_UNIFORM_FLOATS = 8;
const PLAYBACK_UNIFORM_SIZE = PLAYBACK_UNIFORM_FLOATS * 4;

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

/** WebGPU blend state for additive spark/water glow. */
function additiveBlend(): GPUBlendState {
  return {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  };
}

/** WebGPU blend state for premultiplied-alpha smoke. */
function premultipliedBlend(): GPUBlendState {
  return {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
}

/** Build compute+render pipelines, soft texture, and live/baked particle paths. */
export function createParticleSystem(
  gpu: GpuContext,
  initialConfig: ParticleSystemConfig = FOUNTAIN_PRESET,
): ParticleSystem {
  const { device, format } = gpu;
  let config = initialConfig;
  const maxCount = Math.max(config.count, PARTICLE_COUNT);
  let liveCount = config.count;
  let mode: SimMode = 'live';
  let bakeAsset: BakeAsset | null = null;
  let playbackTimeScale = 1;
  let bakeGpuBuffer: GPUBuffer | null = null;
  let bakeBindGroup: GPUBindGroup | null = null;

  const particleBuffer = device.createBuffer({
    label: 'particles',
    size: maxCount * PARTICLE_STRIDE,
    usage:
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });

  /** Zero particle storage so compute respawns from a clean dead state. */
  const resetParticles = (): void => {
    const initial = new Float32Array(maxCount * PARTICLE_FLOATS);
    device.queue.writeBuffer(particleBuffer, 0, initial);
  };
  resetParticles();

  const uniformBuffer = device.createBuffer({
    label: 'frame-uniforms',
    size: UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uniformData = new Float32Array(UNIFORM_FLOATS);

  const playbackUniformBuffer = device.createBuffer({
    label: 'playback-uniforms',
    size: PLAYBACK_UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const playbackUniformData = new Float32Array(PLAYBACK_UNIFORM_FLOATS);

  const spriteTexture = createSoftDiscTexture(device, 64);
  const spriteSampler = createParticleSampler(device);
  const spriteView = spriteTexture.createView({ label: 'soft-disc-view' });

  const updateModule = device.createShaderModule({ label: 'update', code: updateShader });
  const renderModule = device.createShaderModule({ label: 'render', code: renderShader });
  const sampleModule = device.createShaderModule({ label: 'sample-bake', code: sampleBakeShader });

  const computePipeline = device.createComputePipeline({
    label: 'particle-update',
    layout: 'auto',
    compute: { module: updateModule, entryPoint: 'cs_main' },
  });

  const samplePipeline = device.createComputePipeline({
    label: 'particle-sample-bake',
    layout: 'auto',
    compute: { module: sampleModule, entryPoint: 'cs_main' },
  });

  /** Create a billboard render pipeline for the given blend mode. */
  const makeRenderPipeline = (blend: GPUBlendState, label: string): GPURenderPipeline =>
    device.createRenderPipeline({
      label,
      layout: 'auto',
      vertex: { module: renderModule, entryPoint: 'vs_main' },
      fragment: {
        module: renderModule,
        entryPoint: 'fs_main',
        targets: [{ format, blend }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: false,
        depthCompare: 'less',
      },
    });

  const additivePipeline = makeRenderPipeline(additiveBlend(), 'particle-render-additive');
  const premulPipeline = makeRenderPipeline(premultipliedBlend(), 'particle-render-premul');

  const computeBindGroup = device.createBindGroup({
    label: 'particle-update-bg',
    layout: computePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: { buffer: particleBuffer } },
    ],
  });

  /** Bind uniforms + particles + soft disc for a render pipeline. */
  const makeRenderBindGroup = (pipeline: GPURenderPipeline, label: string): GPUBindGroup =>
    device.createBindGroup({
      label,
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: particleBuffer } },
        { binding: 2, resource: spriteView },
        { binding: 3, resource: spriteSampler },
      ],
    });

  const additiveBindGroup = makeRenderBindGroup(additivePipeline, 'particle-render-bg-additive');
  const premulBindGroup = makeRenderBindGroup(premulPipeline, 'particle-render-bg-premul');

  let depthTexture: GPUTexture | null = null;
  let depthView: GPUTextureView | null = null;
  let canvasW = 0;
  let canvasH = 0;

  /** Recreate the depth attachment when the drawing-buffer size changes. */
  const ensureDepth = (width: number, height: number): void => {
    if (depthTexture && canvasW === width && canvasH === height) {
      return;
    }
    depthTexture?.destroy();
    depthTexture = device.createTexture({
      label: 'depth',
      size: { width, height },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    depthView = depthTexture.createView();
    canvasW = width;
    canvasH = height;
  };

  /** Pack camera + effect params into FrameUniforms (240B) and upload. */
  const writeUniforms = (dt: number, time: number, aspect: number): void => {
    const cam = makeOrbitCamera(
      aspect,
      0.55 + time * 0.04,
      0.32,
      config.cameraRadius,
      config.cameraTarget,
    );

    uniformData.set(cam.viewProj, 0);
    uniformData[16] = cam.right[0];
    uniformData[17] = cam.right[1];
    uniformData[18] = cam.right[2];
    uniformData[19] = 0;
    uniformData[20] = cam.up[0];
    uniformData[21] = cam.up[1];
    uniformData[22] = cam.up[2];
    uniformData[23] = 0;

    uniformData[24] = dt;
    uniformData[25] = time;
    const u32 = new Uint32Array(uniformData.buffer);
    u32[26] = liveCount;
    u32[27] = config.seed;

    uniformData[28] = config.emitterPos[0];
    uniformData[29] = config.emitterPos[1];
    uniformData[30] = config.emitterPos[2];
    uniformData[31] = config.gravity;

    uniformData[32] = config.speedMin;
    uniformData[33] = config.speedMax;
    uniformData[34] = config.lifeMin;
    uniformData[35] = config.lifeMax;

    uniformData[36] = config.size;
    uniformData[37] = config.coneAngle;
    uniformData[38] = config.drag;
    uniformData[39] = config.sizeGrow;

    uniformData[40] = config.wind[0];
    uniformData[41] = config.wind[1];
    uniformData[42] = config.wind[2];
    uniformData[43] = config.noiseAmp;

    uniformData[44] = config.colorA[0];
    uniformData[45] = config.colorA[1];
    uniformData[46] = config.colorA[2];
    uniformData[47] = config.colorA[3];

    uniformData[48] = config.colorB[0];
    uniformData[49] = config.colorB[1];
    uniformData[50] = config.colorB[2];
    uniformData[51] = config.colorB[3];

    u32[52] = effectModeIndex(config.id);
    u32[53] = 0;
    u32[54] = 0;
    u32[55] = 0;

    uniformData[56] = config.burstPeriod;
    uniformData[57] = 0;
    uniformData[58] = 0;
    uniformData[59] = 0;

    device.queue.writeBuffer(
      uniformBuffer,
      0,
      uniformData.buffer,
      uniformData.byteOffset,
      uniformData.byteLength,
    );
  };

  /** Upload playback clock + bake grid extents for the sample compute pass. */
  const writePlaybackUniforms = (time: number, asset: BakeAsset): void => {
    const { header } = asset;
    playbackUniformData[0] = time * playbackTimeScale;
    playbackUniformData[1] = header.frameRate;
    playbackUniformData[2] = header.duration;
    playbackUniformData[3] = 0;
    const u32 = new Uint32Array(playbackUniformData.buffer);
    u32[4] = header.frameCount;
    u32[5] = header.particleCount;
    u32[6] = 1; // loop
    u32[7] = 0;
    device.queue.writeBuffer(
      playbackUniformBuffer,
      0,
      playbackUniformData.buffer,
      playbackUniformData.byteOffset,
      playbackUniformData.byteLength,
    );
  };

  /** Destroy GPU-side bake buffer used for playback sampling. */
  const destroyBakeGpu = (): void => {
    bakeGpuBuffer?.destroy();
    bakeGpuBuffer = null;
    bakeBindGroup = null;
  };

  /** Upload a bake asset to GPU storage and rebuild the sample bind group. */
  const uploadBakeGpu = (asset: BakeAsset): void => {
    destroyBakeGpu();
    bakeGpuBuffer = device.createBuffer({
      label: 'bake-frames',
      size: asset.samples.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(
      bakeGpuBuffer,
      0,
      asset.samples.buffer,
      asset.samples.byteOffset,
      asset.samples.byteLength,
    );
    bakeBindGroup = device.createBindGroup({
      label: 'particle-sample-bake-bg',
      layout: samplePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: playbackUniformBuffer } },
        { binding: 1, resource: { buffer: bakeGpuBuffer } },
        { binding: 2, resource: { buffer: particleBuffer } },
      ],
    });
  };

  /** Encode one Live simulate pass (no present). */
  const encodeSimulate = (
    encoder: GPUCommandEncoder,
    dt: number,
    time: number,
    aspect: number,
  ): void => {
    writeUniforms(dt, time, aspect);
    const cpass = encoder.beginComputePass({ label: 'particle-update' });
    cpass.setPipeline(computePipeline);
    cpass.setBindGroup(0, computeBindGroup);
    cpass.dispatchWorkgroups(Math.ceil(liveCount / WORKGROUP_SIZE));
    cpass.end();
  };

  /** Encode textured billboard draw for the current particle buffer. */
  const encodeRender = (encoder: GPUCommandEncoder, colorView: GPUTextureView): void => {
    ensureDepth(gpu.canvas.width, gpu.canvas.height);
    const usePremul = config.blend === 'premultiplied';
    const rpass = encoder.beginRenderPass({
      label: 'particle-render',
      colorAttachments: [
        {
          view: colorView,
          clearValue: config.clearColor,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView!,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    rpass.setPipeline(usePremul ? premulPipeline : additivePipeline);
    rpass.setBindGroup(0, usePremul ? premulBindGroup : additiveBindGroup);
    rpass.draw(6, liveCount);
    rpass.end();
  };

  /** Encode bake sample compute that refreshes the particle buffer. */
  const encodeSampleBake = (encoder: GPUCommandEncoder, time: number, asset: BakeAsset): void => {
    if (!bakeBindGroup) {
      throw new Error('Bake GPU resources missing');
    }
    writePlaybackUniforms(time, asset);
    // Camera uniforms still needed by the shared render shader.
    const aspect = gpu.canvas.width / Math.max(1, gpu.canvas.height);
    writeUniforms(0, time * playbackTimeScale, aspect);

    const cpass = encoder.beginComputePass({ label: 'particle-sample-bake' });
    cpass.setPipeline(samplePipeline);
    cpass.setBindGroup(0, bakeBindGroup);
    cpass.dispatchWorkgroups(Math.ceil(liveCount / WORKGROUP_SIZE));
    cpass.end();
  };

  /**
   * Read back liveCount particles and pack render samples (pos/size/color).
   * Dead particles are written as size=0 / alpha=0.
   */
  const readbackSamples = async (): Promise<Float32Array> => {
    const byteSize = liveCount * PARTICLE_STRIDE;
    const staging = device.createBuffer({
      label: 'particle-readback',
      size: byteSize,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const encoder = device.createCommandEncoder({ label: 'particle-readback-enc' });
    encoder.copyBufferToBuffer(particleBuffer, 0, staging, 0, byteSize);
    device.queue.submit([encoder.finish()]);

    await staging.mapAsync(GPUMapMode.READ);
    const raw = new Float32Array(staging.getMappedRange().slice(0));
    staging.unmap();
    staging.destroy();

    const out = new Float32Array(liveCount * BAKE_SAMPLE_FLOATS);
    for (let i = 0; i < liveCount; i++) {
      const src = i * PARTICLE_FLOATS;
      const dst = i * BAKE_SAMPLE_FLOATS;
      const life = raw[src + 3];
      const size = raw[src + 7];
      const alive = life > 0;
      out[dst] = raw[src];
      out[dst + 1] = raw[src + 1];
      out[dst + 2] = raw[src + 2];
      out[dst + 3] = alive ? size : 0;
      out[dst + 4] = alive ? raw[src + 8] : 0;
      out[dst + 5] = alive ? raw[src + 9] : 0;
      out[dst + 6] = alive ? raw[src + 10] : 0;
      out[dst + 7] = alive ? raw[src + 11] : 0;
    }
    return out;
  };

  ensureDepth(Math.max(1, gpu.canvas.width), Math.max(1, gpu.canvas.height));

  const system: ParticleSystem = {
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
      destroyBakeGpu();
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
      const aspect = gpu.canvas.width / Math.max(1, gpu.canvas.height);

      mode = 'live';
      resetParticles();

      const samples = new Float32Array(frameCount * liveCount * BAKE_SAMPLE_FLOATS);

      for (let fi = 0; fi < frameCount; fi++) {
        const time = fi * dt;
        const encoder = device.createCommandEncoder({ label: `bake-sim-${fi}` });
        encodeSimulate(encoder, dt, time, aspect);
        device.queue.submit([encoder.finish()]);

        const frameSamples = await readbackSamples();
        samples.set(frameSamples, fi * liveCount * BAKE_SAMPLE_FLOATS);
        options.onProgress?.(fi / (frameCount - 1));
      }

      const keyframeInterval = options.keyframeInterval ?? BAKE_DEFAULT_KEYFRAME_INTERVAL;
      const header: BakeHeader = {
        version: BAKE_VERSION,
        // In-memory grid stays float; disk compression applied in serializeBake.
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
      uploadBakeGpu(asset);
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
      uploadBakeGpu(asset);
      mode = 'baked';
    },
    /** Drop bake GPU/CPU data and return to Live. */
    clearBake: (): void => {
      bakeAsset = null;
      destroyBakeGpu();
      mode = 'live';
      resetParticles();
    },
    /** Thin metadata snapshot for future bake tooling. */
    captureSnapshot: (time: number): ParticleSnapshot => ({ count: liveCount, time }),
    /** Keep depth buffer matched to the canvas drawing-buffer size. */
    resize: (width: number, height: number): void => {
      ensureDepth(Math.max(1, width), Math.max(1, height));
    },
    /** One frame: Live update or bake sample, then shared billboard draw. */
    frame: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      dt: number,
      time: number,
    ): void => {
      const aspect = gpu.canvas.width / Math.max(1, gpu.canvas.height);
      if (mode === 'baked') {
        if (!bakeAsset) {
          throw new Error('Baked mode without asset');
        }
        encodeSampleBake(encoder, time, bakeAsset);
      } else {
        encodeSimulate(encoder, dt, time, aspect);
      }
      encodeRender(encoder, colorView);
    },
    /** Release GPU buffers/textures owned by this system. */
    destroy: (): void => {
      destroyBakeGpu();
      particleBuffer.destroy();
      uniformBuffer.destroy();
      playbackUniformBuffer.destroy();
      spriteTexture.destroy();
      depthTexture?.destroy();
    },
  };

  return system;
}
