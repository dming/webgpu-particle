# 本地运行

## 环境

- Node.js **>= 18**（推荐 24 LTS；Node 14 无法跑 Vite 6）
- Chrome / Edge 最新版（原生 WebGPU）
- 仓库默认分支：`main`

## 命令（PowerShell / bash 均可）

在仓库根目录执行（不要用 `cd xxx && npm …` 这种在旧版 PowerShell 会挂的写法）：

```powershell
cd c:\_git\wxwebgpu
git checkout main
git pull origin main
npm install
npm run dev
```

浏览器打开终端里打印的地址（一般是 `http://127.0.0.1:5173/`）。

若 5173 被占用，Vite 会换端口，以终端输出为准。

```powershell
npm run build    # tsc + vite production build
npm run preview  # 预览 dist
```

## 当前 Demo（Part C）

- `1/2/3`：**开关** Fountain / Fireworks / Smoke（可同时开）
- 同 `blend` 会合批：Fountain+Fireworks → 1 次 additive draw；+Smoke → 再 1 次 premul
- HUD：`systems / buckets / draws`
- `B` 对当前 focus 系统烘焙；金色描边按钮 = focus
- `L` / `K` Live·Baked；`T` 播放速度

## 启动失败排查

1. **`vite` / `tsc` 不是内部或外部命令** → 先 `npm install`，确认 Node `node -v` ≥ 18  
2. **端口占用** → 关掉旧的 Vite，或看终端里的新端口  
3. **页面 HUD 报 WebGPU init failed** → 用最新 Chrome/Edge，不要用不支持 WebGPU 的浏览器  
4. **代码不是最新** → `git pull origin main`，不要停在旧的 `master` 空分支上  

## 目录

见 `.cursor/rules/tech-stack.mdc` 与 `doc/LEARNING_PLAN.md`。
