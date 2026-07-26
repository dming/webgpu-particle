# 本地运行

## 环境

- Node.js >= 18（推荐 24 LTS）
- Chrome / Edge 最新版（原生 WebGPU）

## 命令

```bash
npm install
npm run dev
```

浏览器打开 `http://127.0.0.1:5173/`。当前阶段为 **A3**：Fountain / Fireworks / Smoke（键 1/2/3 或底部按钮切换）。

效果参数保存在 `src/particles/effects/presets.json`（`coneAngleDeg` 为角度；`seed` 可为十进制或 `0x…` 字符串）。

```bash
npm run build    # tsc + vite production build
npm run preview  # 预览 dist
```

## 目录

见 `.cursor/rules/tech-stack.mdc` 与 `doc/LEARNING_PLAN.md`。
