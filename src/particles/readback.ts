import { BAKE_SAMPLE_FLOATS } from '../bake/format';
import { PARTICLE_FLOATS, PARTICLE_STRIDE } from './types';

/**
 * Read back `liveCount` particles and pack render samples (pos/size/color).
 * Dead particles are written as size=0 / alpha=0.
 */
export async function readbackBakeSamples(
  device: GPUDevice,
  particleBuffer: GPUBuffer,
  liveCount: number,
  byteOffset: number = 0,
): Promise<Float32Array> {
  const byteSize = liveCount * PARTICLE_STRIDE;
  const staging = device.createBuffer({
    label: 'particle-readback',
    size: byteSize,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  const encoder = device.createCommandEncoder({ label: 'particle-readback-enc' });
  encoder.copyBufferToBuffer(particleBuffer, byteOffset, staging, 0, byteSize);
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
}
