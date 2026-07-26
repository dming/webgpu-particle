import updateShader from '../shaders/update.wgsl?raw';
import renderShader from '../shaders/render.wgsl?raw';
import type { GpuContext } from '../core/gpu';
import { makeOrbitCamera } from '../math/camera';
import { FOUNTAIN_PRESET } from './effects/presets';
import { createParticleSampler, createSoftDiscTexture } from './texture';
import {
  PARTICLE_COUNT,
  PARTICLE_STRIDE,
  WORKGROUP_SIZE,
  effectModeIndex,
  type ParticleSnapshot,
  type ParticleSystemConfig,
} from './types';

/** FrameUniforms byte layout — must match WGSL (240 bytes). */
const UNIFORM_FLOATS = 60;
const UNIFORM_SIZE = UNIFORM_FLOATS * 4;

export type ParticleSystem = {
  mode: 'live';
  config: ParticleSystemConfig;
  particleBuffer: GPUBuffer;
  setEffect: (config: ParticleSystemConfig) => void;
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

/** Build compute+render pipelines, soft texture, and live particle buffers. */
export function createParticleSystem(
  gpu: GpuContext,
  initialConfig: ParticleSystemConfig = FOUNTAIN_PRESET,
): ParticleSystem {
  const { device, format } = gpu;
  let config = initialConfig;
  const maxCount = Math.max(config.count, PARTICLE_COUNT);
  let liveCount = config.count;

  const particleBuffer = device.createBuffer({
    label: 'particles',
    size: maxCount * PARTICLE_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  /** Zero particle storage so compute respawns from a clean dead state. */
  const resetParticles = (): void => {
    const initial = new Float32Array(maxCount * (PARTICLE_STRIDE / 4));
    device.queue.writeBuffer(particleBuffer, 0, initial);
  };
  resetParticles();

  const uniformBuffer = device.createBuffer({
    label: 'frame-uniforms',
    size: UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uniformData = new Float32Array(UNIFORM_FLOATS);

  const spriteTexture = createSoftDiscTexture(device, 64);
  const spriteSampler = createParticleSampler(device);
  const spriteView = spriteTexture.createView({ label: 'soft-disc-view' });

  const updateModule = device.createShaderModule({ label: 'update', code: updateShader });
  const renderModule = device.createShaderModule({ label: 'render', code: renderShader });

  const computePipeline = device.createComputePipeline({
    label: 'particle-update',
    layout: 'auto',
    compute: { module: updateModule, entryPoint: 'cs_main' },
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

  ensureDepth(Math.max(1, gpu.canvas.width), Math.max(1, gpu.canvas.height));

  const system: ParticleSystem = {
    mode: 'live',
    get config(): ParticleSystemConfig {
      return config;
    },
    particleBuffer,
    /** Swap preset, reset particles, keep the same pass structure. */
    setEffect: (next: ParticleSystemConfig): void => {
      if (next.count > maxCount) {
        throw new Error(`Effect count ${next.count} exceeds buffer capacity ${maxCount}`);
      }
      config = next;
      liveCount = next.count;
      resetParticles();
    },
    /** Thin bake hook: metadata only until Part B records real frames. */
    captureSnapshot: (time: number): ParticleSnapshot => ({ count: liveCount, time }),
    /** Keep depth buffer matched to the canvas drawing-buffer size. */
    resize: (width: number, height: number): void => {
      ensureDepth(Math.max(1, width), Math.max(1, height));
    },
    /** One frame: upload uniforms, compute-update particles, then textured billboards. */
    frame: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      dt: number,
      time: number,
    ): void => {
      const aspect = gpu.canvas.width / Math.max(1, gpu.canvas.height);
      writeUniforms(dt, time, aspect);
      ensureDepth(gpu.canvas.width, gpu.canvas.height);

      const cpass = encoder.beginComputePass({ label: 'particle-update' });
      cpass.setPipeline(computePipeline);
      cpass.setBindGroup(0, computeBindGroup);
      cpass.dispatchWorkgroups(Math.ceil(liveCount / WORKGROUP_SIZE));
      cpass.end();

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
    },
    /** Release GPU buffers/textures owned by this system. */
    destroy: (): void => {
      particleBuffer.destroy();
      uniformBuffer.destroy();
      spriteTexture.destroy();
      depthTexture?.destroy();
    },
  };

  return system;
}
