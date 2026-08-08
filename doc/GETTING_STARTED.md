# 本地运行

## 环境

- Node.js >= 18（推荐 24 LTS）
- Chrome / Edge 最新版（原生 WebGPU）

## 命令

```bash
npm install
npm run dev
```

浏览器打开 `http://127.0.0.1:5173/`。主线 bake（量化 + 关键帧）已通；下一步见 `doc/LEARNING_PLAN.md` **Part C**：多系统并发 + 合批绘制。

- 效果参数：`src/particles/effects/presets.json`
- 烘焙：按 `B`（约 1.5s @ 20fps），下载压缩 `.wxpbake`（量化 + 关键帧），并进入 Baked 模式
- HUD 会显示 `compressed / raw` 体积比
- `L` Live / `K` Baked / `T` 播放速度 0.5×→1×→2×

```bash
npm run build    # tsc + vite production build
npm run preview  # 预览 dist
```

## 目录

见 `.cursor/rules/tech-stack.mdc` 与 `doc/LEARNING_PLAN.md`。
