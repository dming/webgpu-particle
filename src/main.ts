import { initGpu, resizeCanvasToDisplaySize } from './core/gpu';
import { startFrameLoop, type FrameStats } from './core/frameLoop';
import { createParticleSystem } from './particles/system';
import { EFFECT_PRESETS, getEffectPreset } from './particles/effects/presets';
import type { EffectId } from './particles/types';
import {
  downloadBakeFile,
  estimateRawBakeBytes,
  formatByteSize,
  serializeBake,
  compressionRatio,
} from './bake';

const canvasEl = document.querySelector<HTMLCanvasElement>('#gpu-canvas');
const hudEl = document.querySelector<HTMLDivElement>('#hud');
const controlsEl = document.querySelector<HTMLDivElement>('#controls');

if (!canvasEl || !hudEl || !controlsEl) {
  throw new Error('Missing #gpu-canvas, #hud, or #controls');
}

const canvas = canvasEl;
const hud = hudEl;
const controls = controlsEl;

let bakeProgress: number | null = null;
let baking = false;
let lastBakeBytes = 0;
let lastBakeRawBytes = 0;
const SPEED_STEPS = [0.5, 1, 2];
let speedIndex = 1;

/** Write multiline status text into the on-screen HUD. */
function setHud(text: string): void {
  hud.textContent = text;
}

/** Highlight the active effect button in the control strip. */
function syncEffectButtons(activeId: EffectId): void {
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button[data-effect]');
  for (const btn of buttons) {
    btn.classList.toggle('active', btn.dataset.effect === activeId);
  }
}

/** Sync Live/Baked button enabled + active state from the particle system. */
function syncModeButtons(mode: 'live' | 'baked', hasBake: boolean): void {
  const liveBtn = controls.querySelector<HTMLButtonElement>('button[data-action="mode-live"]');
  const bakedBtn = controls.querySelector<HTMLButtonElement>('button[data-action="mode-baked"]');
  if (!liveBtn || !bakedBtn) {
    return;
  }
  liveBtn.classList.toggle('active', mode === 'live');
  bakedBtn.classList.toggle('active', mode === 'baked');
  bakedBtn.disabled = !hasBake;
}

/** Boot WebGPU, create the particle system, and wire Live/Bake controls. */
async function main(): Promise<void> {
  setHud('requesting WebGPU…');
  const gpu = await initGpu(canvas);
  resizeCanvasToDisplaySize(canvas);

  const particles = createParticleSystem(gpu, EFFECT_PRESETS.fountain);
  const adapterInfo = gpu.adapter.info;
  syncModeButtons(particles.mode, false);

  /** Apply a named effect preset without rebuilding the pass graph. */
  const applyEffect = (id: EffectId): void => {
    if (baking) {
      return;
    }
    particles.setEffect(getEffectPreset(id));
    syncEffectButtons(id);
    lastBakeBytes = 0;
    lastBakeRawBytes = 0;
    syncModeButtons(particles.mode, false);
  };

  /** Record a short fixed-dt clip of the current effect and enter Baked mode. */
  const runBake = async (): Promise<void> => {
    if (baking) {
      return;
    }
    baking = true;
    bakeProgress = 0;
    const bakeBtn = controls.querySelector<HTMLButtonElement>('button[data-action="bake"]');
    if (bakeBtn) {
      bakeBtn.disabled = true;
    }
    try {
      const asset = await particles.recordBake({
        durationSec: 1.5,
        frameRate: 20,
        keyframeInterval: 4,
        onProgress: (t: number) => {
          bakeProgress = t;
        },
      });
      const bytes = serializeBake(asset, { keyframeInterval: asset.header.keyframeInterval });
      lastBakeBytes = bytes.byteLength;
      lastBakeRawBytes = estimateRawBakeBytes(asset.header.frameCount, asset.header.particleCount);
      downloadBakeFile(bytes, `${asset.header.effectId}-${asset.header.frameRate}fps.wxpbake`);
      syncModeButtons(particles.mode, true);
      bakeProgress = null;
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : String(err);
      setHud(`Bake failed\n${message}`);
      bakeProgress = null;
    } finally {
      baking = false;
      if (bakeBtn) {
        bakeBtn.disabled = false;
      }
    }
  };

  /** Cycle playback speed 0.5x → 1x → 2x. */
  const cycleSpeed = (): void => {
    speedIndex = (speedIndex + 1) % SPEED_STEPS.length;
    particles.setPlaybackTimeScale(SPEED_STEPS[speedIndex]);
  };

  controls.addEventListener('click', (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) {
      return;
    }
    const effectId = target.dataset.effect;
    if (effectId === 'fountain' || effectId === 'fireworks' || effectId === 'smoke') {
      applyEffect(effectId);
      return;
    }
    const action = target.dataset.action;
    if (action === 'bake') {
      void runBake();
    } else if (action === 'mode-live') {
      particles.setMode('live');
      syncModeButtons(particles.mode, !!particles.bakeAsset);
    } else if (action === 'mode-baked') {
      if (particles.bakeAsset) {
        particles.setMode('baked');
        syncModeButtons(particles.mode, true);
      }
    } else if (action === 'speed') {
      cycleSpeed();
    }
  });

  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === '1') {
      applyEffect('fountain');
    } else if (event.key === '2') {
      applyEffect('fireworks');
    } else if (event.key === '3') {
      applyEffect('smoke');
    } else if (event.key === 'b' || event.key === 'B') {
      void runBake();
    } else if (event.key === 'l' || event.key === 'L') {
      particles.setMode('live');
      syncModeButtons(particles.mode, !!particles.bakeAsset);
    } else if (event.key === 'k' || event.key === 'K') {
      if (particles.bakeAsset) {
        particles.setMode('baked');
        syncModeButtons(particles.mode, true);
      }
    } else if (event.key === 't' || event.key === 'T') {
      cycleSpeed();
    }
  });

  startFrameLoop({
    /** Encode one frame (skips simulation submit work while baking UI holds the GPU). */
    onFrame: (dt: number, time: number): void => {
      if (baking) {
        return;
      }
      const resized = resizeCanvasToDisplaySize(canvas);
      if (resized) {
        particles.resize(canvas.width, canvas.height);
      }

      const encoder = gpu.device.createCommandEncoder({ label: 'frame' });
      const colorView = gpu.context.getCurrentTexture().createView();
      particles.frame(encoder, colorView, dt, time);
      gpu.device.queue.submit([encoder.finish()]);

      void particles.captureSnapshot(time);
    },
    /** Refresh HUD with effect, mode, bake size, and timing. */
    onStats: (stats: FrameStats): void => {
      const cfg = particles.config;
      const bake = particles.bakeAsset;
      const bakeLine = bake
        ? `bake: ${bake.header.frameCount}f @ ${bake.header.frameRate}fps · key/${bake.header.keyframeInterval}`
        : 'bake: none';
      const sizeLine =
        bake && lastBakeBytes > 0
          ? `size: ${formatByteSize(lastBakeBytes)} compressed / ${formatByteSize(lastBakeRawBytes)} raw (${compressionRatio(lastBakeRawBytes, lastBakeBytes).toFixed(1)}x)`
          : null;
      const progressLine =
        bakeProgress !== null ? `baking: ${(bakeProgress * 100).toFixed(0)}%` : null;

      setHud(
        [
          `wxwebgpu — ${cfg.label}`,
          `backend: ${adapterInfo.vendor || 'unknown'} / ${adapterInfo.architecture || 'n/a'}`,
          `mode: ${particles.mode} | blend: ${cfg.blend} | speed: ${SPEED_STEPS[speedIndex]}x`,
          `particles: ${cfg.count}`,
          bakeLine,
          sizeLine,
          progressLine,
          `fps: ${stats.fps.toFixed(1)}  frame: ${stats.frameMs.toFixed(2)} ms`,
          `time: ${stats.time.toFixed(2)} s`,
          'stage: indirect draw (compact alive)',
        ]
          .filter((line): line is string => line !== null)
          .join('\n'),
      );
    },
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(err);
  setHud(`WebGPU init failed\n${message}`);
});
