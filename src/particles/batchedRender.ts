import renderShader from '../shaders/render.wgsl?raw';
import { additiveBlend, premultipliedBlend } from './blend';
import { createParticleSampler, createSoftDiscTexture } from './texture';
import type { BlendMode, ParticleBufferRange } from './types';
import type { FrameUniformBuffers } from './uniforms';

/** One material bucket ready for a single drawIndirect. */
export type RenderBucket = {
  blend: BlendMode;
  particleRange: ParticleBufferRange;
  aliveIndexBuffer: GPUBuffer;
  indirectBuffer: GPUBuffer;
};

export type BatchedParticleRenderer = {
  /** Keep depth attachment matched to the drawing-buffer size. */
  resize: (width: number, height: number) => void;
  /** Clear once, then draw each blend bucket with its pipeline + indirect args. */
  encodeRender: (
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    clearColor: GPUColor,
    canvasWidth: number,
    canvasHeight: number,
  ) => void;
  /** How many drawIndirect calls encodeRender issues. */
  drawCount: number;
  /** Release depth + sprite GPU resources. */
  destroy: () => void;
};

/**
 * Shared billboard renderer for multi-system scenes.
 * Draw count follows blend buckets, not system count.
 */
export function createBatchedParticleRenderer(
  device: GPUDevice,
  format: GPUTextureFormat,
  particleBuffer: GPUBuffer,
  frameUniforms: FrameUniformBuffers,
  buckets: RenderBucket[],
  initialWidth: number,
  initialHeight: number,
): BatchedParticleRenderer {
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

  type PreparedBucket = RenderBucket & {
    pipeline: GPURenderPipeline;
    bindGroup: GPUBindGroup;
  };

  /** Bind scene camera uniforms + a particle subrange + compact buffers. */
  const prepareBucket = (bucket: RenderBucket): PreparedBucket => {
    const usePremul = bucket.blend === 'premultiplied';
    const pipeline = usePremul ? premulPipeline : additivePipeline;
    const bindGroup = device.createBindGroup({
      label: `particle-render-bg-${bucket.blend}`,
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUniforms.buffer } },
        {
          binding: 1,
          resource: {
            buffer: particleBuffer,
            offset: bucket.particleRange.offset,
            size: bucket.particleRange.size,
          },
        },
        { binding: 2, resource: spriteView },
        { binding: 3, resource: spriteSampler },
        { binding: 4, resource: { buffer: bucket.aliveIndexBuffer } },
      ],
    });
    return { ...bucket, pipeline, bindGroup };
  };

  const prepared = buckets.map((bucket: RenderBucket) => prepareBucket(bucket));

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
    get drawCount(): number {
      return prepared.length;
    },
    resize: (width: number, height: number): void => {
      ensureDepth(Math.max(1, width), Math.max(1, height));
    },
    encodeRender: (
      encoder: GPUCommandEncoder,
      colorView: GPUTextureView,
      clearColor: GPUColor,
      canvasWidth: number,
      canvasHeight: number,
    ): void => {
      ensureDepth(canvasWidth, canvasHeight);
      const pass = encoder.beginRenderPass({
        label: 'particle-batched-render',
        colorAttachments: [
          {
            view: colorView,
            clearValue: clearColor,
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

      for (const bucket of prepared) {
        pass.setPipeline(bucket.pipeline);
        pass.setBindGroup(0, bucket.bindGroup);
        pass.drawIndirect(bucket.indirectBuffer, 0);
      }

      pass.end();
    },
    destroy: (): void => {
      spriteTexture.destroy();
      depthTexture?.destroy();
    },
  };
}
