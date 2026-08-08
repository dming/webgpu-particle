import renderShader from '../shaders/render.wgsl?raw';
import { additiveBlend, premultipliedBlend } from './blend';
import { createParticleSampler, createSoftDiscTexture } from './texture';
import type { ParticleSystemConfig } from './types';
import type { FrameUniformBuffers } from './uniforms';

export type ParticleRenderer = {
  /** Keep depth attachment matched to the drawing-buffer size. */
  resize: (width: number, height: number) => void;
  /** Encode textured billboard draw via drawIndirect (compacted alive instances). */
  encodeRender: (
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    config: ParticleSystemConfig,
    canvasWidth: number,
    canvasHeight: number,
  ) => void;
  /** Release depth + sprite GPU resources. */
  destroy: () => void;
};

/** Build additive/premul billboard pipelines, soft sprite, and depth attachment. */
export function createParticleRenderer(
  device: GPUDevice,
  format: GPUTextureFormat,
  particleBuffer: GPUBuffer,
  frameUniforms: FrameUniformBuffers,
  aliveIndexBuffer: GPUBuffer,
  indirectBuffer: GPUBuffer,
  initialWidth: number,
  initialHeight: number,
): ParticleRenderer {
  const module = device.createShaderModule({ label: 'render', code: renderShader });
  const spriteTexture = createSoftDiscTexture(device, 64);
  const spriteSampler = createParticleSampler(device);
  const spriteView = spriteTexture.createView({ label: 'soft-disc-view' });

  /** Create a billboard render pipeline for the given blend mode. */
  const makePipeline = (blend: GPUBlendState, label: string): GPURenderPipeline =>
    device.createRenderPipeline({
      label,
      layout: 'auto',
      vertex: { module, entryPoint: 'vs_main' },
      fragment: {
        module,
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

  const additivePipeline = makePipeline(additiveBlend(), 'particle-render-additive');
  const premulPipeline = makePipeline(premultipliedBlend(), 'particle-render-premul');

  /** Bind uniforms + particles + soft disc + compacted alive indices. */
  const makeBindGroup = (pipeline: GPURenderPipeline, label: string): GPUBindGroup =>
    device.createBindGroup({
      label,
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUniforms.buffer } },
        { binding: 1, resource: { buffer: particleBuffer } },
        { binding: 2, resource: spriteView },
        { binding: 3, resource: spriteSampler },
        { binding: 4, resource: { buffer: aliveIndexBuffer } },
      ],
    });

  const additiveBindGroup = makeBindGroup(additivePipeline, 'particle-render-bg-additive');
  const premulBindGroup = makeBindGroup(premulPipeline, 'particle-render-bg-premul');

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

  ensureDepth(Math.max(1, initialWidth), Math.max(1, initialHeight));

  return {
    resize: (width: number, height: number): void => {
      ensureDepth(Math.max(1, width), Math.max(1, height));
    },
    encodeRender: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      config: ParticleSystemConfig,
      canvasWidth: number,
      canvasHeight: number,
    ): void => {
      ensureDepth(canvasWidth, canvasHeight);
      const usePremul = config.blend === 'premultiplied';
      const pass = encoder.beginRenderPass({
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
      pass.setPipeline(usePremul ? premulPipeline : additivePipeline);
      pass.setBindGroup(0, usePremul ? premulBindGroup : additiveBindGroup);
      pass.drawIndirect(indirectBuffer, 0);
      pass.end();
    },
    destroy: (): void => {
      spriteTexture.destroy();
      depthTexture?.destroy();
    },
  };
}
