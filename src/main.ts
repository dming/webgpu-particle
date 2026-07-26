import { initGpu, resizeCanvasToDisplaySize } from './core/gpu';
import { startFrameLoop, type FrameStats } from './core/frameLoop';
import { createParticleSystem } from './particles/system';
import { EFFECT_PRESETS, getEffectPreset } from './particles/effects/presets';
import type { EffectId } from './particles/types';
import { createBakeStub } from './bake';

const canvasEl = document.querySelector<HTMLCanvasElement>('#gpu-canvas');
const hudEl = document.querySelector<HTMLDivElement>('#hud');
const controlsEl = document.querySelector<HTMLDivElement>('#controls');

if (!canvasEl || !hudEl || !controlsEl) {
  throw new Error('Missing #gpu-canvas, #hud, or #controls');
}

const canvas = canvasEl;
const hud = hudEl;
const controls = controlsEl;

/** Write multiline status text into the on-screen HUD. */
function setHud(text: string): void {
  hud.textContent = text;
}

/** Highlight the active effect button in the control strip. */
function syncControlButtons(activeId: EffectId): void {
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button[data-effect]');
  for (const btn of buttons) {
    btn.classList.toggle('active', btn.dataset.effect === activeId);
  }
}

/** Boot WebGPU, create the live particle system, and start the frame loop. */
async function main(): Promise<void> {
  setHud('requesting WebGPU…');
  const gpu = await initGpu(canvas);
  resizeCanvasToDisplaySize(canvas);

  const particles = createParticleSystem(gpu, EFFECT_PRESETS.fountain);
  const bake = createBakeStub();
  const adapterInfo = gpu.adapter.info;

  /** Apply a named effect preset without rebuilding the pass graph. */
  const applyEffect = (id: EffectId): void => {
    particles.setEffect(getEffectPreset(id));
    syncControlButtons(id);
  };

  controls.addEventListener('click', (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) {
      return;
    }
    const id = target.dataset.effect;
    if (id === 'fountain' || id === 'fireworks' || id === 'smoke') {
      applyEffect(id);
    }
  });

  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === '1') {
      applyEffect('fountain');
    } else if (event.key === '2') {
      applyEffect('fireworks');
    } else if (event.key === '3') {
      applyEffect('smoke');
    }
  });

  startFrameLoop({
    /** Encode one Live frame: resize if needed, then compute+render submit. */
    onFrame: (dt: number, time: number): void => {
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
    /** Refresh HUD with effect, backend, particle count, and timing. */
    onStats: (stats: FrameStats): void => {
      const cfg = particles.config;
      setHud(
        [
          `wxwebgpu — ${cfg.label}`,
          `backend: ${adapterInfo.vendor || 'unknown'} / ${adapterInfo.architecture || 'n/a'}`,
          `mode: ${particles.mode} | bake: ${bake.enabled ? 'on' : 'off'} | blend: ${cfg.blend}`,
          `particles: ${cfg.count}`,
          `fps: ${stats.fps.toFixed(1)}  frame: ${stats.frameMs.toFixed(2)} ms`,
          `time: ${stats.time.toFixed(2)} s`,
          'stage: A3 textured presets',
        ].join('\n'),
      );
    },
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(err);
  setHud(`WebGPU init failed\n${message}`);
});
