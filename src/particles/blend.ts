/** WebGPU blend state for additive spark/water glow. */
export function additiveBlend(): GPUBlendState {
  return {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  };
}

/** WebGPU blend state for premultiplied-alpha smoke. */
export function premultipliedBlend(): GPUBlendState {
  return {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
}
