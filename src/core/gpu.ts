export type GpuContext = {
  adapter: GPUAdapter;
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  canvas: HTMLCanvasElement;
};

/** Request adapter/device and configure the canvas swapchain for WebGPU. */
export async function initGpu(canvas: HTMLCanvasElement): Promise<GpuContext> {
  if (!navigator.gpu) {
    throw new Error('WebGPU is not available. Use latest Chrome or Edge.');
  }

  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: 'high-performance',
  });
  if (!adapter) {
    throw new Error('Failed to acquire GPUAdapter.');
  }

  const device = await adapter.requestDevice();
  device.lost.then((info: GPUDeviceLostInfo) => {
    console.error('GPUDevice lost:', info.message);
  });
  device.addEventListener('uncapturederror', (event: GPUUncapturedErrorEvent) => {
    console.error('WebGPU uncaptured:', event.error);
  });

  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new Error('Failed to get GPUCanvasContext.');
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'premultiplied',
  });

  return { adapter, device, context, format, canvas };
}

/** Match drawing-buffer size to CSS size × DPR (capped at 2); returns true if resized. */
export function resizeCanvasToDisplaySize(canvas: HTMLCanvasElement): boolean {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (canvas.width === width && canvas.height === height) {
    return false;
  }
  canvas.width = width;
  canvas.height = height;
  return true;
}
