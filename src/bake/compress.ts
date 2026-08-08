/** Packed quantized sample: pos u16×3 + size u16 + rgba8 = 12 bytes. */
export const BAKE_PACKED_STRIDE = 12;

export type BakeBounds = {
  posMin: [number, number, number];
  posExtent: [number, number, number];
  sizeMax: number;
};

/** Compute world AABB + max size over a float bake grid (8 floats / sample). */
export function computeBakeBounds(
  samples: Float32Array,
  frameCount: number,
  particleCount: number,
): BakeBounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let sizeMax = 0;

  const stride = 8;
  const total = frameCount * particleCount;
  for (let i = 0; i < total; i++) {
    const o = i * stride;
    const size = samples[o + 3];
    const a = samples[o + 7];
    if (size <= 0 || a <= 0.001) {
      continue;
    }
    const x = samples[o];
    const y = samples[o + 1];
    const z = samples[o + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
    sizeMax = Math.max(sizeMax, size);
  }

  if (!Number.isFinite(minX)) {
    return {
      posMin: [0, 0, 0],
      posExtent: [1, 1, 1],
      sizeMax: 1,
    };
  }

  const extent: [number, number, number] = [
    Math.max(maxX - minX, 1e-4),
    Math.max(maxY - minY, 1e-4),
    Math.max(maxZ - minZ, 1e-4),
  ];
  return {
    posMin: [minX, minY, minZ],
    posExtent: extent,
    sizeMax: Math.max(sizeMax, 1e-4),
  };
}

/** Quantize a float in [0,1] to unorm16. */
function toUnorm16(t: number): number {
  return Math.max(0, Math.min(65535, Math.round(t * 65535)));
}

/** Quantize a float in [0,1] to unorm8. */
function toUnorm8(t: number): number {
  return Math.max(0, Math.min(255, Math.round(t * 255)));
}

/** Pack one float sample (8 floats) into 12 quantized bytes. */
export function packSample(
  samples: Float32Array,
  srcFloatOffset: number,
  out: Uint8Array,
  dstByteOffset: number,
  bounds: BakeBounds,
): void {
  const x = samples[srcFloatOffset];
  const y = samples[srcFloatOffset + 1];
  const z = samples[srcFloatOffset + 2];
  const size = samples[srcFloatOffset + 3];
  const r = samples[srcFloatOffset + 4];
  const g = samples[srcFloatOffset + 5];
  const b = samples[srcFloatOffset + 6];
  const a = samples[srcFloatOffset + 7];

  const alive = size > 0 && a > 0.001;
  const view = new DataView(out.buffer, out.byteOffset + dstByteOffset, BAKE_PACKED_STRIDE);

  if (!alive) {
    view.setUint16(0, 0, true);
    view.setUint16(2, 0, true);
    view.setUint16(4, 0, true);
    view.setUint16(6, 0, true);
    view.setUint8(8, 0);
    view.setUint8(9, 0);
    view.setUint8(10, 0);
    view.setUint8(11, 0);
    return;
  }

  view.setUint16(0, toUnorm16((x - bounds.posMin[0]) / bounds.posExtent[0]), true);
  view.setUint16(2, toUnorm16((y - bounds.posMin[1]) / bounds.posExtent[1]), true);
  view.setUint16(4, toUnorm16((z - bounds.posMin[2]) / bounds.posExtent[2]), true);
  view.setUint16(6, toUnorm16(size / bounds.sizeMax), true);
  view.setUint8(8, toUnorm8(r));
  view.setUint8(9, toUnorm8(g));
  view.setUint8(10, toUnorm8(b));
  view.setUint8(11, toUnorm8(a));
}

/** Unpack one 12-byte quantized sample into 8 floats. */
export function unpackSample(
  packed: Uint8Array,
  srcByteOffset: number,
  out: Float32Array,
  dstFloatOffset: number,
  bounds: BakeBounds,
): void {
  const view = new DataView(packed.buffer, packed.byteOffset + srcByteOffset, BAKE_PACKED_STRIDE);
  const sx = view.getUint16(0, true) / 65535;
  const sy = view.getUint16(2, true) / 65535;
  const sz = view.getUint16(4, true) / 65535;
  const ssize = view.getUint16(6, true) / 65535;
  const r = view.getUint8(8) / 255;
  const g = view.getUint8(9) / 255;
  const b = view.getUint8(10) / 255;
  const a = view.getUint8(11) / 255;

  out[dstFloatOffset] = bounds.posMin[0] + sx * bounds.posExtent[0];
  out[dstFloatOffset + 1] = bounds.posMin[1] + sy * bounds.posExtent[1];
  out[dstFloatOffset + 2] = bounds.posMin[2] + sz * bounds.posExtent[2];
  out[dstFloatOffset + 3] = ssize * bounds.sizeMax;
  out[dstFloatOffset + 4] = r;
  out[dstFloatOffset + 5] = g;
  out[dstFloatOffset + 6] = b;
  out[dstFloatOffset + 7] = a;
}

/** Build keyframe indices: 0, interval, 2*interval, …, and always the last frame. */
export function buildKeyframeIndices(frameCount: number, interval: number): number[] {
  const step = Math.max(1, interval);
  const set = new Set<number>();
  for (let f = 0; f < frameCount; f += step) {
    set.add(f);
  }
  set.add(Math.max(0, frameCount - 1));
  return [...set].sort((a, b) => a - b);
}

/** Lerp two unpacked float samples into dest. */
function lerpSample(
  a: Float32Array,
  aOff: number,
  b: Float32Array,
  bOff: number,
  t: number,
  out: Float32Array,
  outOff: number,
): void {
  for (let k = 0; k < 8; k++) {
    out[outOff + k] = a[aOff + k] * (1 - t) + b[bOff + k] * t;
  }
}

/**
 * Expand quantized keyframes back to a dense float frame grid for GPU playback.
 * Between keyframes, linearly interpolate samples (same idea as runtime lerp).
 */
export function expandQuantKeyframesToFloat(
  packed: Uint8Array,
  keyframeIndices: number[],
  frameCount: number,
  particleCount: number,
  bounds: BakeBounds,
): Float32Array {
  const keyCount = keyframeIndices.length;
  const keyFloats = new Float32Array(keyCount * particleCount * 8);

  for (let ki = 0; ki < keyCount; ki++) {
    for (let p = 0; p < particleCount; p++) {
      const src = (ki * particleCount + p) * BAKE_PACKED_STRIDE;
      const dst = (ki * particleCount + p) * 8;
      unpackSample(packed, src, keyFloats, dst, bounds);
    }
  }

  const out = new Float32Array(frameCount * particleCount * 8);
  let k = 0;
  for (let f = 0; f < frameCount; f++) {
    while (k + 1 < keyCount && keyframeIndices[k + 1] < f) {
      k += 1;
    }
    const k0 = k;
    const k1 = Math.min(k + 1, keyCount - 1);
    const f0 = keyframeIndices[k0];
    const f1 = keyframeIndices[k1];
    const t = f0 === f1 ? 0 : (f - f0) / (f1 - f0);

    for (let p = 0; p < particleCount; p++) {
      const aOff = (k0 * particleCount + p) * 8;
      const bOff = (k1 * particleCount + p) * 8;
      const oOff = (f * particleCount + p) * 8;
      if (t <= 0) {
        out.set(keyFloats.subarray(aOff, aOff + 8), oOff);
      } else if (t >= 1) {
        out.set(keyFloats.subarray(bOff, bOff + 8), oOff);
      } else {
        lerpSample(keyFloats, aOff, keyFloats, bOff, t, out, oOff);
      }
    }
  }
  return out;
}

/** Pack selected keyframes from a dense float grid into a quantized byte payload. */
export function packQuantKeyframes(
  samples: Float32Array,
  keyframeIndices: number[],
  particleCount: number,
  bounds: BakeBounds,
): Uint8Array {
  const packed = new Uint8Array(keyframeIndices.length * particleCount * BAKE_PACKED_STRIDE);
  for (let ki = 0; ki < keyframeIndices.length; ki++) {
    const frame = keyframeIndices[ki];
    for (let p = 0; p < particleCount; p++) {
      const src = (frame * particleCount + p) * 8;
      const dst = (ki * particleCount + p) * BAKE_PACKED_STRIDE;
      packSample(samples, src, packed, dst, bounds);
    }
  }
  return packed;
}

/** Raw float payload size for comparison HUD. */
export function estimateRawBakeBytes(frameCount: number, particleCount: number): number {
  return frameCount * particleCount * 32;
}

/** Compressed quant-keyframe payload size estimate (excluding header). */
export function estimateQuantKeyframePayloadBytes(
  frameCount: number,
  particleCount: number,
  interval: number,
): number {
  const keys = buildKeyframeIndices(frameCount, interval).length;
  return keys * particleCount * BAKE_PACKED_STRIDE;
}
