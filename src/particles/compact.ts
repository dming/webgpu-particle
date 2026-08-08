import compactShader from '../shaders/compact.wgsl?raw';
import { WORKGROUP_SIZE, type ParticleBufferRange } from './types';

/** GPUDrawIndirectArgs byte size (4×u32). */
export const INDIRECT_ARGS_SIZE = 16;

export type ParticleCompactor = {
  aliveIndexBuffer: GPUBuffer;
  indirectBuffer: GPUBuffer;
  /** Reset counter, compact alive indices, fill drawIndirect args. */
  encode: (encoder: GPUCommandEncoder, capacity: number) => void;
  destroy: () => void;
};

/** Build alive-index compaction + indirect-args finalize compute passes. */
export function createParticleCompactor(
  device: GPUDevice,
  particleBuffer: GPUBuffer,
  maxCount: number,
  particleRange?: ParticleBufferRange,
): ParticleCompactor {
  const module = device.createShaderModule({ label: 'compact', code: compactShader });

  /**
   * Shared explicit layout for both entry points.
   * layout:'auto' per entry point omits unused bindings; binding a superset
   * then creates an invalid bind group and the compute pass becomes a no-op.
   */
  const bindGroupLayout = device.createBindGroupLayout({
    label: 'particle-compact-bgl',
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'storage' },
      },
      {
        binding: 3,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'storage' },
      },
      {
        binding: 4,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'storage' },
      },
    ],
  });

  const pipelineLayout = device.createPipelineLayout({
    label: 'particle-compact-pll',
    bindGroupLayouts: [bindGroupLayout],
  });

  const compactPipeline = device.createComputePipeline({
    label: 'particle-compact',
    layout: pipelineLayout,
    compute: { module, entryPoint: 'cs_compact' },
  });
  const finalizePipeline = device.createComputePipeline({
    label: 'particle-indirect-finalize',
    layout: pipelineLayout,
    compute: { module, entryPoint: 'cs_finalize' },
  });

  const uniformData = new Uint32Array(4);
  const uniformBuffer = device.createBuffer({
    label: 'compact-uniforms',
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const aliveIndexBuffer = device.createBuffer({
    label: 'alive-indices',
    size: maxCount * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  const counterBuffer = device.createBuffer({
    label: 'alive-counter',
    size: 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  // STORAGE-only args written by finalize; copied into the INDIRECT buffer.
  const indirectStorageBuffer = device.createBuffer({
    label: 'draw-indirect-storage',
    size: INDIRECT_ARGS_SIZE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });

  const indirectBuffer = device.createBuffer({
    label: 'draw-indirect',
    size: INDIRECT_ARGS_SIZE,
    usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
  });

  const particleBinding: GPUBufferBinding = particleRange
    ? { buffer: particleBuffer, offset: particleRange.offset, size: particleRange.size }
    : { buffer: particleBuffer };

  const bindGroup = device.createBindGroup({
    label: 'particle-compact-bg',
    layout: bindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: particleBinding },
      { binding: 2, resource: { buffer: aliveIndexBuffer } },
      { binding: 3, resource: { buffer: counterBuffer } },
      { binding: 4, resource: { buffer: indirectStorageBuffer } },
    ],
  });

  const zeroCounter = new Uint32Array([0]);

  return {
    aliveIndexBuffer,
    indirectBuffer,
    encode: (encoder: GPUCommandEncoder, capacity: number): void => {
      uniformData[0] = capacity;
      device.queue.writeBuffer(uniformBuffer, 0, uniformData);
      device.queue.writeBuffer(counterBuffer, 0, zeroCounter);

      const cpass = encoder.beginComputePass({ label: 'particle-compact' });
      cpass.setPipeline(compactPipeline);
      cpass.setBindGroup(0, bindGroup);
      cpass.dispatchWorkgroups(Math.ceil(capacity / WORKGROUP_SIZE));
      cpass.end();

      const fpass = encoder.beginComputePass({ label: 'particle-indirect-finalize' });
      fpass.setPipeline(finalizePipeline);
      fpass.setBindGroup(0, bindGroup);
      fpass.dispatchWorkgroups(1);
      fpass.end();

      encoder.copyBufferToBuffer(
        indirectStorageBuffer,
        0,
        indirectBuffer,
        0,
        INDIRECT_ARGS_SIZE,
      );
    },
    destroy: (): void => {
      uniformBuffer.destroy();
      aliveIndexBuffer.destroy();
      counterBuffer.destroy();
      indirectStorageBuffer.destroy();
      indirectBuffer.destroy();
    },
  };
}
