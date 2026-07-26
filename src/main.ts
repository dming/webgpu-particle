import triangleShader from './shaders/triangle.wgsl?raw';
import { initGpu, resizeCanvasToDisplaySize, type GpuContext } from './core/gpu';
import { startFrameLoop } from './core/frameLoop';
import { createParticleSystemStub } from './particles/system';
import { createBakeStub } from './bake';

const canvasEl = document.querySelector<HTMLCanvasElement>('#gpu-canvas');
const hudEl = document.querySelector<HTMLDivElement>('#hud');

if (!canvasEl || !hudEl) {
  throw new Error('Missing #gpu-canvas or #hud');
}

const canvas = canvasEl;
const hud = hudEl;

function setHud(text: string) {
  hud.textContent = text;
}

type TrianglePass = {
  pipeline: GPURenderPipeline;
  uniformBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  uniformData: Float32Array;
};

function createTrianglePass(gpu: GpuContext): TrianglePass {
  const module = gpu.device.createShaderModule({
    label: 'triangle',
    code: triangleShader,
  });

  const pipeline = gpu.device.createRenderPipeline({
    label: 'triangle-pipeline',
    layout: 'auto',
    vertex: { module, entryPoint: 'vs_main' },
    fragment: {
      module,
      entryPoint: 'fs_main',
      targets: [{ format: gpu.format }],
    },
    primitive: { topology: 'triangle-list' },
  });

  // time + 3× padding f32 → 16 bytes (uniform min binding alignment friendly)
  const uniformData = new Float32Array(4);
  const uniformBuffer = gpu.device.createBuffer({
    label: 'triangle-uniforms',
    size: uniformData.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const bindGroup = gpu.device.createBindGroup({
    label: 'triangle-bind-group',
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
  });

  return { pipeline, uniformBuffer, bindGroup, uniformData };
}

async function main() {
  setHud('requesting WebGPU…');
  const gpu = await initGpu(canvas);
  resizeCanvasToDisplaySize(canvas);

  const pass = createTrianglePass(gpu);
  const particles = createParticleSystemStub();
  const bake = createBakeStub();

  const adapterInfo = gpu.adapter.info;
  setHud(
    [
      'wxwebgpu skeleton',
      `backend: ${adapterInfo.vendor || 'unknown'} / ${adapterInfo.architecture || 'n/a'}`,
      `mode: ${particles.mode} | bake: ${bake.enabled ? 'on' : 'off'}`,
      'stage: A0 rotating triangle',
    ].join('\n'),
  );

  startFrameLoop({
    onFrame: (dt, time) => {
      resizeCanvasToDisplaySize(canvas);

      pass.uniformData[0] = time;
      gpu.device.queue.writeBuffer(
        pass.uniformBuffer,
        0,
        pass.uniformData.buffer,
        pass.uniformData.byteOffset,
        pass.uniformData.byteLength,
      );

      const encoder = gpu.device.createCommandEncoder({ label: 'frame' });
      const view = gpu.context.getCurrentTexture().createView();
      const renderPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view,
            clearValue: { r: 0.04, g: 0.05, b: 0.07, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      renderPass.setPipeline(pass.pipeline);
      renderPass.setBindGroup(0, pass.bindGroup);
      renderPass.draw(3);
      renderPass.end();
      gpu.device.queue.submit([encoder.finish()]);

      // Bake hook placeholder — capture path lands in Part B.
      void particles.captureSnapshot(time);
      void dt;
    },
    onStats: (stats) => {
      setHud(
        [
          'wxwebgpu skeleton',
          `backend: ${adapterInfo.vendor || 'unknown'} / ${adapterInfo.architecture || 'n/a'}`,
          `mode: ${particles.mode} | bake: ${bake.enabled ? 'on' : 'off'}`,
          `fps: ${stats.fps.toFixed(1)}  frame: ${stats.frameMs.toFixed(2)} ms`,
          `time: ${stats.time.toFixed(2)} s`,
          'stage: A0 rotating triangle',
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
