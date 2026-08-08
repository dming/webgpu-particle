export {
  BAKE_COMPRESSION_NONE,
  BAKE_COMPRESSION_QUANT_KEYFRAME,
  BAKE_DEFAULT_KEYFRAME_INTERVAL,
  BAKE_HEADER_SIZE,
  BAKE_MAGIC,
  BAKE_PACKED_STRIDE,
  BAKE_SAMPLE_FLOATS,
  BAKE_SAMPLE_STRIDE,
  BAKE_VERSION,
  compressionRatio,
  deserializeBake,
  estimateRawBakeBytes,
  formatByteSize,
  serializeBake,
  type BakeAsset,
  type BakeHeader,
  type BakeRecordOptions,
} from './format';

/** Trigger a browser download of a bake ArrayBuffer. */
export function downloadBakeFile(buffer: ArrayBuffer, filename: string): void {
  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
