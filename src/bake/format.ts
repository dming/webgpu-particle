import type { EffectId } from '../particles/types';
import {
  BAKE_PACKED_STRIDE,
  buildKeyframeIndices,
  computeBakeBounds,
  estimateRawBakeBytes,
  expandQuantKeyframesToFloat,
  packQuantKeyframes,
  type BakeBounds,
} from './compress';

/** File magic ASCII: WXPBAKE\0 */
export const BAKE_MAGIC = new Uint8Array([0x57, 0x58, 0x50, 0x42, 0x41, 0x4b, 0x45, 0x00]);
/** Current writer version (quantized keyframes). */
export const BAKE_VERSION = 2;
export const BAKE_VERSION_RAW_V1 = 1;
export const BAKE_COMPRESSION_NONE = 0;
/** Quantize channels + drop non-key frames on disk. */
export const BAKE_COMPRESSION_QUANT_KEYFRAME = 1;
/** Bytes per baked float sample in GPU memory: pos3 + size + color4. */
export const BAKE_SAMPLE_FLOATS = 8;
export const BAKE_SAMPLE_STRIDE = BAKE_SAMPLE_FLOATS * 4;
/** v1 header size (raw float payload). */
export const BAKE_HEADER_SIZE_V1 = 64;
/** v2 header size (includes AABB + keyframe meta). */
export const BAKE_HEADER_SIZE = 128;
/** Default: keep every 4th frame (+ last) on disk. */
export const BAKE_DEFAULT_KEYFRAME_INTERVAL = 4;

export type BakeHeader = {
  version: number;
  compression: number;
  frameRate: number;
  frameCount: number;
  particleCount: number;
  seed: number;
  duration: number;
  sampleStride: number;
  effectId: EffectId;
  keyframeInterval: number;
  keyframeCount: number;
  bounds: BakeBounds;
};

export type BakeAsset = {
  header: BakeHeader;
  /** Dense float grid for GPU playback: [frame][particle][8 floats]. */
  samples: Float32Array;
};

export type BakeRecordOptions = {
  durationSec: number;
  frameRate: number;
  /** Optional progress 0..1 for HUD. */
  onProgress?: (t: number) => void;
  /** Keyframe spacing used when serializing compressed files. */
  keyframeInterval?: number;
};

/** Write an ASCII effect id into a 16-byte padded field. */
function encodeEffectId(id: EffectId, out: Uint8Array, offset: number): void {
  const bytes = new TextEncoder().encode(id);
  out.fill(0, offset, offset + 16);
  out.set(bytes.subarray(0, Math.min(16, bytes.length)), offset);
}

/** Read a NUL-padded ASCII effect id from the header. */
function decodeEffectId(bytes: Uint8Array, offset: number): EffectId {
  let end = offset;
  while (end < offset + 16 && bytes[end] !== 0) {
    end += 1;
  }
  const id = new TextDecoder().decode(bytes.subarray(offset, end));
  if (id === 'fountain' || id === 'fireworks' || id === 'smoke') {
    return id;
  }
  throw new Error(`Unknown bake effect id: ${id}`);
}

/** Unit bounds used for raw/uncompressed assets. */
function identityBounds(): BakeBounds {
  return {
    posMin: [0, 0, 0],
    posExtent: [1, 1, 1],
    sizeMax: 1,
  };
}

/** Serialize a bake asset: v2 quantized keyframes (default) for smaller files. */
export function serializeBake(
  asset: BakeAsset,
  options: { keyframeInterval?: number } = {},
): ArrayBuffer {
  const { header, samples } = asset;
  const expected = header.frameCount * header.particleCount * BAKE_SAMPLE_FLOATS;
  if (samples.length !== expected) {
    throw new Error(`Bake sample length ${samples.length} != expected ${expected}`);
  }

  const interval = Math.max(1, options.keyframeInterval ?? header.keyframeInterval ?? BAKE_DEFAULT_KEYFRAME_INTERVAL);
  const bounds = computeBakeBounds(samples, header.frameCount, header.particleCount);
  const keyIndices = buildKeyframeIndices(header.frameCount, interval);
  const packed = packQuantKeyframes(samples, keyIndices, header.particleCount, bounds);

  const buffer = new ArrayBuffer(BAKE_HEADER_SIZE + packed.byteLength);
  const bytes = new Uint8Array(buffer);
  bytes.set(BAKE_MAGIC, 0);

  const view = new DataView(buffer);
  view.setUint32(8, BAKE_VERSION, true);
  view.setUint32(12, BAKE_COMPRESSION_QUANT_KEYFRAME, true);
  view.setFloat32(16, header.frameRate, true);
  view.setUint32(20, header.frameCount, true);
  view.setUint32(24, header.particleCount, true);
  view.setUint32(28, header.seed, true);
  view.setFloat32(32, header.duration, true);
  view.setUint32(36, BAKE_PACKED_STRIDE, true);
  encodeEffectId(header.effectId, bytes, 40);
  view.setUint32(56, interval, true);
  view.setUint32(60, keyIndices.length, true);
  view.setFloat32(64, bounds.posMin[0], true);
  view.setFloat32(68, bounds.posMin[1], true);
  view.setFloat32(72, bounds.posMin[2], true);
  view.setFloat32(76, bounds.posExtent[0], true);
  view.setFloat32(80, bounds.posExtent[1], true);
  view.setFloat32(84, bounds.posExtent[2], true);
  view.setFloat32(88, bounds.sizeMax, true);

  bytes.set(packed, BAKE_HEADER_SIZE);
  return buffer;
}

/** Deserialize v1 raw float or v2 quantized-keyframe bake files into GPU float grids. */
export function deserializeBake(buffer: ArrayBuffer): BakeAsset {
  if (buffer.byteLength < BAKE_HEADER_SIZE_V1) {
    throw new Error('Bake file too small');
  }
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < BAKE_MAGIC.length; i++) {
    if (bytes[i] !== BAKE_MAGIC[i]) {
      throw new Error('Invalid bake magic');
    }
  }

  const view = new DataView(buffer);
  const version = view.getUint32(8, true);
  const compression = view.getUint32(12, true);
  const frameRate = view.getFloat32(16, true);
  const frameCount = view.getUint32(20, true);
  const particleCount = view.getUint32(24, true);
  const seed = view.getUint32(28, true);
  const duration = view.getFloat32(32, true);
  const sampleStride = view.getUint32(36, true);
  const effectId = decodeEffectId(bytes, 40);

  if (version === BAKE_VERSION_RAW_V1) {
    if (compression !== BAKE_COMPRESSION_NONE) {
      throw new Error(`Unsupported v1 compression ${compression}`);
    }
    if (sampleStride !== BAKE_SAMPLE_STRIDE) {
      throw new Error(`Unexpected v1 sample stride ${sampleStride}`);
    }
    const expectedBytes = frameCount * particleCount * BAKE_SAMPLE_STRIDE;
    if (buffer.byteLength < BAKE_HEADER_SIZE_V1 + expectedBytes) {
      throw new Error('Bake payload truncated');
    }
    const samples = new Float32Array(
      buffer.slice(BAKE_HEADER_SIZE_V1, BAKE_HEADER_SIZE_V1 + expectedBytes),
    );
    return {
      header: {
        version,
        compression,
        frameRate,
        frameCount,
        particleCount,
        seed,
        duration,
        sampleStride: BAKE_SAMPLE_STRIDE,
        effectId,
        keyframeInterval: 1,
        keyframeCount: frameCount,
        bounds: identityBounds(),
      },
      samples,
    };
  }

  if (version !== BAKE_VERSION) {
    throw new Error(`Unsupported bake version ${version}`);
  }
  if (buffer.byteLength < BAKE_HEADER_SIZE) {
    throw new Error('Bake v2 header truncated');
  }

  const keyframeInterval = view.getUint32(56, true);
  const keyframeCount = view.getUint32(60, true);
  const bounds: BakeBounds = {
    posMin: [view.getFloat32(64, true), view.getFloat32(68, true), view.getFloat32(72, true)],
    posExtent: [view.getFloat32(76, true), view.getFloat32(80, true), view.getFloat32(84, true)],
    sizeMax: view.getFloat32(88, true),
  };

  if (compression === BAKE_COMPRESSION_NONE) {
    if (sampleStride !== BAKE_SAMPLE_STRIDE) {
      throw new Error(`Unexpected raw sample stride ${sampleStride}`);
    }
    const expectedBytes = frameCount * particleCount * BAKE_SAMPLE_STRIDE;
    if (buffer.byteLength < BAKE_HEADER_SIZE + expectedBytes) {
      throw new Error('Bake payload truncated');
    }
    const samples = new Float32Array(
      buffer.slice(BAKE_HEADER_SIZE, BAKE_HEADER_SIZE + expectedBytes),
    );
    return {
      header: {
        version,
        compression,
        frameRate,
        frameCount,
        particleCount,
        seed,
        duration,
        sampleStride: BAKE_SAMPLE_STRIDE,
        effectId,
        keyframeInterval: 1,
        keyframeCount: frameCount,
        bounds,
      },
      samples,
    };
  }

  if (compression !== BAKE_COMPRESSION_QUANT_KEYFRAME) {
    throw new Error(`Unsupported bake compression ${compression}`);
  }
  if (sampleStride !== BAKE_PACKED_STRIDE) {
    throw new Error(`Unexpected packed stride ${sampleStride}`);
  }

  const keyIndices = buildKeyframeIndices(frameCount, keyframeInterval);
  if (keyIndices.length !== keyframeCount) {
    throw new Error(`Keyframe count mismatch ${keyframeCount} vs ${keyIndices.length}`);
  }

  const payloadBytes = keyframeCount * particleCount * BAKE_PACKED_STRIDE;
  if (buffer.byteLength < BAKE_HEADER_SIZE + payloadBytes) {
    throw new Error('Bake quantized payload truncated');
  }
  const packed = new Uint8Array(buffer, BAKE_HEADER_SIZE, payloadBytes);
  const samples = expandQuantKeyframesToFloat(
    packed,
    keyIndices,
    frameCount,
    particleCount,
    bounds,
  );

  return {
    header: {
      version,
      compression,
      frameRate,
      frameCount,
      particleCount,
      seed,
      duration,
      sampleStride: BAKE_SAMPLE_STRIDE,
      effectId,
      keyframeInterval,
      keyframeCount,
      bounds,
    },
    samples,
  };
}

/** Human-readable byte size for HUD. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Ratio helper: compressed / raw. */
export function compressionRatio(rawBytes: number, compressedBytes: number): number {
  if (compressedBytes <= 0) {
    return 0;
  }
  return rawBytes / compressedBytes;
}

export { estimateRawBakeBytes, BAKE_PACKED_STRIDE };
