import { makeOrbitCamera } from '../math/camera';
import { effectModeIndex, type ParticleSystemConfig } from './types';

/** FrameUniforms float count — must match update/render WGSL (240 bytes). */
export const FRAME_UNIFORM_FLOATS = 60;
export const FRAME_UNIFORM_SIZE = FRAME_UNIFORM_FLOATS * 4;

/** PlaybackUniforms float count — must match sampleBake.wgsl (32 bytes). */
export const PLAYBACK_UNIFORM_FLOATS = 8;
export const PLAYBACK_UNIFORM_SIZE = PLAYBACK_UNIFORM_FLOATS * 4;

export type FrameUniformBuffers = {
  buffer: GPUBuffer;
  data: Float32Array;
};

export type PlaybackUniformBuffers = {
  buffer: GPUBuffer;
  data: Float32Array;
};

/** Allocate the shared Live/Render frame uniform buffer. */
export function createFrameUniformBuffers(device: GPUDevice): FrameUniformBuffers {
  return {
    buffer: device.createBuffer({
      label: 'frame-uniforms',
      size: FRAME_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    data: new Float32Array(FRAME_UNIFORM_FLOATS),
  };
}

/** Allocate the bake playback clock uniform buffer. */
export function createPlaybackUniformBuffers(device: GPUDevice): PlaybackUniformBuffers {
  return {
    buffer: device.createBuffer({
      label: 'playback-uniforms',
      size: PLAYBACK_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    data: new Float32Array(PLAYBACK_UNIFORM_FLOATS),
  };
}

/**
 * Pack camera + emitter/effect params into FrameUniforms and upload.
 * Used by both Live simulate and Baked render (camera still required).
 */
export function writeFrameUniforms(
  device: GPUDevice,
  uniforms: FrameUniformBuffers,
  config: ParticleSystemConfig,
  liveCount: number,
  dt: number,
  time: number,
  aspect: number,
  indexOffset: number = 0,
): void {
  const cam = makeOrbitCamera(
    aspect,
    0.55 + time * 0.04,
    0.32,
    config.cameraRadius,
    config.cameraTarget,
  );
  const { data } = uniforms;

  data.set(cam.viewProj, 0);
  data[16] = cam.right[0];
  data[17] = cam.right[1];
  data[18] = cam.right[2];
  data[19] = 0;
  data[20] = cam.up[0];
  data[21] = cam.up[1];
  data[22] = cam.up[2];
  data[23] = 0;

  data[24] = dt;
  data[25] = time;
  const u32 = new Uint32Array(data.buffer);
  u32[26] = liveCount;
  u32[27] = config.seed;

  data[28] = config.emitterPos[0];
  data[29] = config.emitterPos[1];
  data[30] = config.emitterPos[2];
  data[31] = config.gravity;

  data[32] = config.speedMin;
  data[33] = config.speedMax;
  data[34] = config.lifeMin;
  data[35] = config.lifeMax;

  data[36] = config.size;
  data[37] = config.coneAngle;
  data[38] = config.drag;
  data[39] = config.sizeGrow;

  data[40] = config.wind[0];
  data[41] = config.wind[1];
  data[42] = config.wind[2];
  data[43] = config.noiseAmp;

  data[44] = config.colorA[0];
  data[45] = config.colorA[1];
  data[46] = config.colorA[2];
  data[47] = config.colorA[3];

  data[48] = config.colorB[0];
  data[49] = config.colorB[1];
  data[50] = config.colorB[2];
  data[51] = config.colorB[3];

  u32[52] = effectModeIndex(config.id);
  u32[53] = indexOffset >>> 0;
  u32[54] = 0;
  u32[55] = 0;

  data[56] = config.burstPeriod;
  data[57] = 0;
  data[58] = 0;
  data[59] = 0;

  device.queue.writeBuffer(uniforms.buffer, 0, data.buffer, data.byteOffset, data.byteLength);
}

/** Upload bake playback clock (scaled time, frame grid extents, loop flag). */
export function writePlaybackUniforms(
  device: GPUDevice,
  uniforms: PlaybackUniformBuffers,
  time: number,
  playbackTimeScale: number,
  frameRate: number,
  duration: number,
  frameCount: number,
  particleCount: number,
  loopEnabled: boolean,
  indexOffset: number = 0,
): void {
  const { data } = uniforms;
  data[0] = time * playbackTimeScale;
  data[1] = frameRate;
  data[2] = duration;
  data[3] = 0;
  const u32 = new Uint32Array(data.buffer);
  u32[4] = frameCount;
  u32[5] = particleCount;
  u32[6] = loopEnabled ? 1 : 0;
  u32[7] = indexOffset >>> 0;
  device.queue.writeBuffer(uniforms.buffer, 0, data.buffer, data.byteOffset, data.byteLength);
}
