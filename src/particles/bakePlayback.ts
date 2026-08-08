import sampleBakeShader from '../shaders/sampleBake.wgsl?raw';
import type { BakeAsset } from '../bake/format';
import { WORKGROUP_SIZE, type ParticleBufferRange, type ParticleSystemConfig } from './types';
import {
  writeFrameUniforms,
  writePlaybackUniforms,
  type FrameUniformBuffers,
  type PlaybackUniformBuffers,
} from './uniforms';

export type BakePlayback = {
  /** Upload dense float bake samples and rebuild the sample bind group. */
  upload: (asset: BakeAsset) => void;
  /** Drop GPU bake storage / bind group. */
  destroyGpu: () => void;
  /** Encode sample-bake compute; also refreshes camera frame uniforms for draw. */
  encodeSample: (
    encoder: GPUCommandEncoder,
    asset: BakeAsset,
    config: ParticleSystemConfig,
    liveCount: number,
    time: number,
    playbackTimeScale: number,
    aspect: number,
  ) => void;
  /** Release playback uniform buffer. */
  destroy: () => void;
};

/** Build bake→particle sample compute path (Baked mode). */
export function createBakePlayback(
  device: GPUDevice,
  particleBuffer: GPUBuffer,
  frameUniforms: FrameUniformBuffers,
  playbackUniforms: PlaybackUniformBuffers,
  particleRange?: ParticleBufferRange,
): BakePlayback {
  const module = device.createShaderModule({ label: 'sample-bake', code: sampleBakeShader });
  const pipeline = device.createComputePipeline({
    label: 'particle-sample-bake',
    layout: 'auto',
    compute: { module, entryPoint: 'cs_main' },
  });

  let bakeGpuBuffer: GPUBuffer | null = null;
  let bakeBindGroup: GPUBindGroup | null = null;
  const particleBinding: GPUBufferBinding = particleRange
    ? { buffer: particleBuffer, offset: particleRange.offset, size: particleRange.size }
    : { buffer: particleBuffer };

  /** Destroy GPU-side bake buffer used for playback sampling. */
  const destroyGpu = (): void => {
    bakeGpuBuffer?.destroy();
    bakeGpuBuffer = null;
    bakeBindGroup = null;
  };

  return {
    upload: (asset: BakeAsset): void => {
      destroyGpu();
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
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: playbackUniforms.buffer } },
          { binding: 1, resource: { buffer: bakeGpuBuffer } },
          { binding: 2, resource: particleBinding },
        ],
      });
    },
    destroyGpu,
    encodeSample: (
      encoder: GPUCommandEncoder,
      asset: BakeAsset,
      config: ParticleSystemConfig,
      liveCount: number,
      time: number,
      playbackTimeScale: number,
      aspect: number,
    ): void => {
      if (!bakeBindGroup) {
        throw new Error('Bake GPU resources missing');
      }
      const { header } = asset;
      writePlaybackUniforms(
        device,
        playbackUniforms,
        time,
        playbackTimeScale,
        header.frameRate,
        header.duration,
        header.frameCount,
        header.particleCount,
        true,
      );
      writeFrameUniforms(device, frameUniforms, config, liveCount, 0, time * playbackTimeScale, aspect);

      const pass = encoder.beginComputePass({ label: 'particle-sample-bake' });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bakeBindGroup);
      pass.dispatchWorkgroups(Math.ceil(liveCount / WORKGROUP_SIZE));
      pass.end();
    },
    destroy: (): void => {
      destroyGpu();
      playbackUniforms.buffer.destroy();
    },
  };
}
