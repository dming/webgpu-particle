import { initGpu, resizeCanvasToDisplaySize } from './core/gpu';
import { startFrameLoop, type FrameStats } from './core/frameLoop';
import { createParticleScene } from './particles/scene';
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

/** Sync effect toggle buttons from scene enabled + focus state. */
function syncEffectButtons(scene: ReturnType<typeof createParticleScene>): void {
  const focus = scene.getFocus();
  const byId = new Map(scene.listSystems().map((s) => [s.id, s]));
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button[data-effect]');
  for (const btn of buttons) {
    const id = btn.dataset.effect as EffectId | undefined;
    if (!id) {
      continue;
    }
    const info = byId.get(id);
    btn.classList.toggle('active', !!info?.enabled);
    btn.classList.toggle('focus', id === focus);
  }
}

/** Sync Live/Baked buttons for the focused system. */
function syncModeButtons(scene: ReturnType<typeof createParticleScene>): void {
  const focus = scene.listSystems().find((s) => s.id === scene.getFocus());
  const liveBtn = controls.querySelector<HTMLButtonElement>('button[data-action="mode-live"]');
  const bakedBtn = controls.querySelector<HTMLButtonElement>('button[data-action="mode-baked"]');
  if (!liveBtn || !bakedBtn || !focus) {
    return;
  }
  liveBtn.classList.toggle('active', focus.mode === 'live');
  bakedBtn.classList.toggle('active', focus.mode === 'baked');
  bakedBtn.disabled = !focus.hasBake;
}

/** Boot WebGPU, create a multi-system scene, and wire controls. */
async function main(): Promise<void> {
  setHud('requesting WebGPU…');
  const gpu = await initGpu(canvas);
  resizeCanvasToDisplaySize(canvas);

  const scene = createParticleScene(gpu);
  const adapterInfo = gpu.adapter.info;
  syncEffectButtons(scene);
  syncModeButtons(scene);

  /** Toggle a system on/off and move bake/mode focus to it. */
  const toggleEffect = (id: EffectId): void => {
    if (baking) {
      return;
    }
    scene.toggleEnabled(id);
    scene.setFocus(id);
    syncEffectButtons(scene);
    syncModeButtons(scene);
  };

  /** Record a short bake for the focused system and enter Baked mode on that slot. */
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
    const focusId = scene.getFocus();
    try {
      const asset = await scene.recordBake(focusId, {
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
      syncEffectButtons(scene);
      syncModeButtons(scene);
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

  /** Cycle playback speed 0.5x → 1x → 2x for all baked slots. */
  const cycleSpeed = (): void => {
    speedIndex = (speedIndex + 1) % SPEED_STEPS.length;
    scene.setPlaybackTimeScale(SPEED_STEPS[speedIndex]);
  };

  controls.addEventListener('click', (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) {
      return;
    }
    const effectId = target.dataset.effect;
    if (effectId === 'fountain' || effectId === 'fireworks' || effectId === 'smoke') {
      toggleEffect(effectId);
      return;
    }
    const action = target.dataset.action;
    if (action === 'bake') {
      void runBake();
    } else if (action === 'mode-live') {
      scene.setMode(scene.getFocus(), 'live');
      syncModeButtons(scene);
    } else if (action === 'mode-baked') {
      const focus = scene.listSystems().find((s) => s.id === scene.getFocus());
      if (focus?.hasBake) {
        scene.setMode(scene.getFocus(), 'baked');
        syncModeButtons(scene);
      }
    } else if (action === 'speed') {
      cycleSpeed();
    }
  });

  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === '1') {
      toggleEffect('fountain');
    } else if (event.key === '2') {
      toggleEffect('fireworks');
    } else if (event.key === '3') {
      toggleEffect('smoke');
    } else if (event.key === 'b' || event.key === 'B') {
      void runBake();
    } else if (event.key === 'l' || event.key === 'L') {
      scene.setMode(scene.getFocus(), 'live');
      syncModeButtons(scene);
    } else if (event.key === 'k' || event.key === 'K') {
      const focus = scene.listSystems().find((s) => s.id === scene.getFocus());
      if (focus?.hasBake) {
        scene.setMode(scene.getFocus(), 'baked');
        syncModeButtons(scene);
      }
    } else if (event.key === 't' || event.key === 'T') {
      cycleSpeed();
    }
  });

  startFrameLoop({
    /** Encode one scene frame (skipped while bake UI owns the GPU). */
    onFrame: (dt: number, time: number): void => {
      if (baking) {
        return;
      }
      const resized = resizeCanvasToDisplaySize(canvas);
      if (resized) {
        scene.resize(canvas.width, canvas.height);
      }

      const encoder = gpu.device.createCommandEncoder({ label: 'frame' });
      const colorView = gpu.context.getCurrentTexture().createView();
      scene.frame(encoder, colorView, dt, time);
      gpu.device.queue.submit([encoder.finish()]);
    },
    /** Refresh HUD with multi-system batch stats and timing. */
    onStats: (stats: FrameStats): void => {
      const systems = scene.listSystems();
      const batch = scene.getBatchStats();
      const focus = systems.find((s) => s.id === scene.getFocus());
      const enabledLabels = systems
        .filter((s) => s.enabled)
        .map((s) => s.label)
        .join('+');
      const bucketLine = batch.buckets
        .map((b) => `${b.blend}[${b.systemIds.join(',')}]`)
        .join(' · ');
      const sizeLine =
        focus?.hasBake && lastBakeBytes > 0
          ? `bake size: ${formatByteSize(lastBakeBytes)} / ${formatByteSize(lastBakeRawBytes)} raw (${compressionRatio(lastBakeRawBytes, lastBakeBytes).toFixed(1)}x)`
          : null;
      const progressLine =
        bakeProgress !== null ? `baking: ${(bakeProgress * 100).toFixed(0)}%` : null;

      setHud(
        [
          `wxwebgpu — multi · ${enabledLabels || 'none'}`,
          `backend: ${adapterInfo.vendor || 'unknown'} / ${adapterInfo.architecture || 'n/a'}`,
          `systems: ${batch.enabledCount}/${batch.systemCount} · buckets: ${batch.bucketCount} · draws: ${batch.drawCount}`,
          `batch: ${bucketLine}`,
          `focus: ${focus?.label ?? '?'} · mode: ${focus?.mode ?? '-'} · speed: ${SPEED_STEPS[speedIndex]}x`,
          sizeLine,
          progressLine,
          `fps: ${stats.fps.toFixed(1)}  frame: ${stats.frameMs.toFixed(2)} ms`,
          `time: ${stats.time.toFixed(2)} s`,
          'stage: Part C multi-system batch draw',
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
