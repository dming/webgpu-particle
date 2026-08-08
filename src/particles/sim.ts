import updateShader from '../shaders/update.wgsl?raw';
import { WORKGROUP_SIZE, type ParticleBufferRange, type ParticleSystemConfig } from './types';
import { writeFrameUniforms, type FrameUniformBuffers } from './uniforms';

export type ParticleSim = {
  /** Encode Live compute update for the current config/count. */
  encodeSimulate: (
    encoder: GPUCommandEncoder,
    config: ParticleSystemConfig,
    liveCount: number,
    dt: number,
    time: number,
    aspect: number,
  ) => void;
};

/** Build the Live particle update compute pipeline + bind group. */
export function createParticleSim(
  device: GPUDevice,
  particleBuffer: GPUBuffer,
  frameUniforms: FrameUniformBuffers,
  particleRange?: ParticleBufferRange,
): ParticleSim {
  const module = device.createShaderModule({ label: 'update', code: updateShader });
  const pipeline = device.createComputePipeline({
    label: 'particle-update',
    layout: 'auto',
    compute: { module, entryPoint: 'cs_main' },
  });
  const particleBinding: GPUBufferBinding = particleRange
    ? { buffer: particleBuffer, offset: particleRange.offset, size: particleRange.size }
    : { buffer: particleBuffer };
  const bindGroup = device.createBindGroup({
    label: 'particle-update-bg',
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameUniforms.buffer } },
      { binding: 1, resource: particleBinding },
    ],
  });

  return {
    encodeSimulate: (
      encoder: GPUCommandEncoder,
      config: ParticleSystemConfig,
      liveCount: number,
      dt: number,
      time: number,
      aspect: number,
    ): void => {
      writeFrameUniforms(device, frameUniforms, config, liveCount, dt, time, aspect);
      const pass = encoder.beginComputePass({ label: 'particle-update' });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(liveCount / WORKGROUP_SIZE));
      pass.end();
    },
  };
}
