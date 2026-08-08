/** CPU-generate a soft disc sprite and upload it as an RGBA8 texture. */
export function createSoftDiscTexture(device: GPUDevice, size = 64): GPUTexture {
  const data = new Uint8Array(size * size * 4);
  const mid = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - mid) / mid;
      const dy = (y - mid) / mid;
      const d = Math.hypot(dx, dy);
      // Smooth falloff; outside unit circle is transparent.
      const a = d >= 1 ? 0 : Math.pow(1 - d, 1.6);
      const i = (y * size + x) * 4;
      const v = Math.round(a * 255);
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = v;
    }
  }

  const texture = device.createTexture({
    label: 'soft-disc',
    size: { width: size, height: size },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  device.queue.writeTexture(
    { texture },
    data,
    { bytesPerRow: size * 4, rowsPerImage: size },
    { width: size, height: size },
  );

  return texture;
}

/** Linear-filter sampler for soft particle sprites. */
export function createParticleSampler(device: GPUDevice): GPUSampler {
  return device.createSampler({
    label: 'particle-sampler',
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });
}
