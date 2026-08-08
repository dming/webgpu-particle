# WebGPU 粒子特效学习计划

目标拆成两条主线，最终汇合到「可烘焙、可高效回放」的粒子管线：

1. **完整粒子特效渲染 Pipeline**（实时模拟 + 高质量绘制）
2. **粒子系统烘焙（Baking）**（离线/预计算 → 运行时高效回放）

---

## 总目标与验收标准

### Part A — 完善渲染 Pipeline（验收）

- [ ] 支持 ≥1 种发射器（点 / 锥体 / 盒体）
- [ ] GPU Compute 更新粒子（位置、速度、寿命、尺寸、颜色）
- [ ] Billboard 渲染（纹理、additive / alpha 混合可选）
- [ ] 相机、深度测试、基础力场（重力、风、吸引子）
- [ ] 至少 3 个可演示效果：喷泉、烟火、烟雾/魔法尾迹
- [ ] 单场景稳定跑到目标规模（建议先 64K，再冲 256K~1M）

### Part B — 烘焙与高效回放（验收）

- [ ] 能把一段粒子动画烘焙成时序数据（位置/朝向/颜色/尺寸等）
- [ ] 运行时不再做物理积分，只做采样 + 绘制
- [ ] 支持循环 / 一次性播放、时间缩放
- [ ] 相对实时模拟，在同等视觉质量下 CPU/GPU 开销明显下降
- [ ] 有压缩策略（量化、关键帧、或曲线拟合）中的至少一种

---

## 阶段总览

| 阶段 | 主题 | 建议周期 | 产出 |
|------|------|----------|------|
| 0 | WebGPU 基础闭环 | 2~3 天 | 清屏、三角、uniform 动画 |
| 1 | CPU 粒子原型 | 2~3 天 | 喷泉可玩、参数可调 |
| 2 | GPU Compute 粒子核心 | 4~6 天 | storage buffer + update/render |
| 3 | 完善渲染 Pipeline | 5~7 天 | billboard、纹理、混合、多发射器 |
| 4 | 系统化与工程化 | 3~4 天 | 模块结构、调试 HUD、性能计数 |
| 5 | 烘焙数据格式与录制 | 4~5 天 | bake 写出、playback 读入 |
| 6 | 高效回放与压缩 | 4~6 天 | 采样、间接绘制、量化/关键帧 |
| 7 | 综合演示与对比 | 2~3 天 | 实时 vs 烘焙 A/B、文档沉淀 |
| 8 | 多系统并发 + 合批绘制 | — | 同屏多 ParticleSystem，按材质桶少 draw |

合计约 **4~6 周**主线（按每天有效编码 2~4 小时估算，可按全职压缩到 2~3 周）；阶段 8 为下一迭代。

---

## Part A：完善的粒子特效渲染 Pipeline

### A0. WebGPU 最小闭环（2~3 天）

**学什么**

- Adapter / Device / Queue
- Canvas configuration、swapchain
- RenderPipeline、BindGroup、Buffer、Texture、Sampler
- WGSL：vertex / fragment、uniform

**练习**

1. 清屏变色
2. 画一个旋转三角
3. Uniform 驱动时间动画

**过关标准**

- 理解一帧：`begin → pass → end → submit`
- 能独立写出「改颜色 / 改变换」而不靠复制粘贴

---

### A1. CPU 粒子原型 — **已跳过**

> 决策：不需要 CPU 粒子原型；生命周期 / 发射器直接在 GPU Compute（A2）落地。
> 代价：少一次「CPU 上传瓶颈」的体感对比；不影响后续管线设计。

---

### A2. GPU Compute 粒子核心（4~6 天）— **当前下一步**

**学什么**

- ComputePipeline、workgroup size
- Storage buffer（read_write）
- Update pass 与 Render pass 的依赖顺序
- Struct 对齐 / padding（WebGPU 常见坑）

**一帧标准流程**

```text
1. 写 frame uniform（dt, time, camera, emitter params）
2. Compute Pass: 更新 / 重生粒子
3. Render Pass: 读取粒子 buffer，绘制
```

**练习**

1. 把 A1 喷泉迁到 compute
2. 鼠标世界坐标吸引 / 排斥
3. 对比 CPU vs GPU 在 16K / 64K 下的帧时

**过关标准**

- 粒子状态完全驻留 GPU
- CPU 每帧只提交少量 uniform
- 无读写冲突、无闪烁/重置异常

---

### A3. 完善渲染 Pipeline（5~7 天）— 本 Part 核心

把「能跑」升级成「像特效管线」。

#### A3.1 绘制表达

| 能力 | 内容 | 优先级 |
|------|------|--------|
| Billboard | 相机 right/up 扩四边形（两三角） | P0 |
| 点精灵备选 | point-list（兼容性次之，可作对照） | P2 |
| 纹理 | 软圆、火花、烟羽 atlas | P0 |
| 混合模式 | additive（火光）、premultiplied alpha（烟） | P0 |
| 深度 | depth test on / write off（典型粒子设置） | P0 |
| 软粒子（可选） | 对比场景深度做边缘软化 | P2 |

#### A3.2 模拟表达

| 能力 | 内容 | 优先级 |
|------|------|--------|
| 多发射器 | 点 / 锥 / 盒 / 表面（后可扩展） | P0 |
| 力场 | 重力、风、拖曳、吸引子、涡旋 | P0 |
| 噪声场 | value/hash noise 扰动 | P1 |
| 碰撞 | 地面反弹或消亡 | P1 |
| 子发射器 | 死亡时二次爆炸（烟火） | P1 |

#### A3.3 视觉曲线

- Size over life
- Color over life（可用 1D LUT texture）
- Alpha over life
- 纹理帧动画（sprite sheet，可选）

#### A3.4 演示效果清单（建议全部完成）

1. **喷泉 / 瀑布**：连续发射 + 重力 + 水花色
2. **烟火**：脉冲发射 + 爆炸 + additive
3. **烟雾 / 魔法**：低速、增大、alpha 衰减、噪声漂移

**过关标准**

- 三条效果可切换，不改底层 pass 结构
- 混合、深度、billboard、纹理都正确
- 有基础性能读数（粒子数、CPU ms、GPU 粗测或 FPS）

---

### A4. 系统化与工程化（3~4 天）

**目标**：Pipeline 可扩展，为烘焙预留钩子。

**建议模块**

```text
src/particles/
  types.ts         # 布局常量、Effect 配置类型
  uniforms.ts      # Frame/Playback uniform 打包
  blend.ts         # additive / premul
  sim.ts           # Live compute update
  render.ts        # Billboard 绘制 + depth
  bakePlayback.ts  # Baked sample compute
  readback.ts      # GPU mapAsync → bake samples
  system.ts        # 编排（薄）
  texture.ts       # 软盘精灵
  effects/         # JSON 预设
```

**工程任务**

- [x] Effect 描述与运行时解耦（数据驱动预设 JSON）
- [x] Debug HUD：粒子数、模式（Live / Baked）、bake 体积
- [x] 统一随机种子（preset seed + fixed dt bake）
- [x] 定死粒子最大容量 `PARTICLE_COUNT` 与工作组策略
- [x] Pipeline 模块拆分（sim / render / bakePlayback）

**过关标准**

- 新增一种效果 ≈ 加预设数据，而不是复制一整套管线
- 已预留「每帧粒子快照」接口（给烘焙用）

---

## Part B：粒子系统烘焙 → 高效渲染

> 思路：把昂贵的「模拟」挪到离线（或加载期），运行时变成「按时间采样 + 绘制」。

### B0. 烘焙要解决什么问题

| 实时模拟痛点 | 烘焙收益 |
|--------------|----------|
| 每帧 compute 积分 | 运行时零物理或极少计算 |
| 随机性导致难同步 | 预计算后表现稳定、可循环 |
| 复杂力场/碰撞贵 | 成本付一次，回放很便宜 |
| 多端一致性难 | 同一份 bake 数据多端一致 |

**不适合烘焙的情况**（需心中有数）

- 强交互、每帧都依赖玩家输入的力场
- 与动态场景碰撞且无法预知
- 需要无限不重复的持续随机（可用「实时」或「多段 bake 拼接」）

---

### B1. 数据模型与格式设计（2~3 天）

**先定「每粒子每帧存什么」**

最小集合（P0）：

```text
pos: vec3
size: f32
color: rgba8 或 rgba16f
```

扩展（P1）：

```text
vel / age / uvFrame / rotation / stretch
```

**时间组织方式（选一条主路径，另一条作对比）**

1. **逐帧网格（Frame Grid）**  
   - `frames[t][particleId] = state`  
   - 实现简单，回放快，体积大  
2. **活跃列表 + 存活区间**  
   - 只存活着的粒子，带 `birth/death`  
   - 更省空间，采样稍复杂  
3. **轨迹曲线（Curve / Keyframe）**  
   - 每条粒子存关键关键帧，运行时插值  
   - 最省，拟合与工具链更重（后期）

**建议学习顺序**：先做 **Frame Grid**，再做 **Keyframe 压缩**。

**文件级元数据（建议）**

```text
BakeHeader {
  version
  duration, frameRate
  particleCapacity / maxAlive
  attributeMask   # 哪些通道存在
  simulationSeed
  emitterPresetId
  compression     # none / quantize / keyframe
}
```

**练习**

- 写出 JSON（小数据）与 Binary（正式）两套；最终以 Binary 为准
- 用 1 秒、1K 粒子验证 round-trip

**过关标准**

- 有明确 schema 与版本号
- 能 serialize / deserialize，字段对齐无坑

---

### B2. 录制器（Recorder / Baker）（2 天）

**两条录制来源（都要理解，先实现一条）**

1. **GPU 回读**：compute 后 `mapAsync` 读回粒子 buffer（实现直接，注意同步与性能）
2. **CPU 同源模拟**：用同一参数在 CPU 重放（易控、易定种子；大规模慢）

**学习阶段推荐**：先 **GPU 回读 + 降规模**（如 8K、30fps、2 秒）跑通；再优化。

**录制流程**

```text
reset(seed)
for t in 0..frameCount:
  simulate(dt)
  optionally compact alive particles
  captureSnapshot(t)
writeBakeFile()
```

**注意**

- 固定 `dt`（如 1/60），不要用实时 delta，保证可复现
- 记录 `aliveCount` 或紧凑索引，避免回放抽到死粒子
- 大额回读不要卡主线程：可分帧 bake 或 Worker（P1）

**过关标准**

- 同一 seed 两次 bake 结果一致（允许浮点极小误差策略：量化后一致）
- 可产出可播放的 bake 资产

---

### B3. 回放器（Playback Pipeline）（2 天）— 高效渲染入口

**运行时管线（与 Part A 对比）**

```text
Live:     Uniform → Compute Update → Render
Baked:    Uniform(time) → Sample Bake Buffer → Render
```

**回放要点**

- `uTime` → 帧索引 `f = time * frameRate`，在 `f0/f1` 间插值（pos/size/color）
- 循环：`time = mod(time, duration)`；一次性：clamp 到末帧
- Draw：仍用 billboard + 同一套纹理/混合，保证视觉一致
- 尽量整段 bake 上传为 GPU buffer，采样在 VS 或小 compute 中做

**过关标准**

- 切 Live / Baked 模式，同效果观感接近
- Baked 模式关闭 update compute（或仅保留极轻采样 pass）
- 时间缩放 0.5x / 2x 正常

---

### B4. 压缩与高效策略（4~6 天）— 本 Part 核心深化

按收益递增往上加：

#### B4.1 量化（P0）

- 位置：世界 AABB → `unorm16`×3
- 尺寸：`unorm8/16`
- 颜色：`rgba8` / `rgb10a2`
- 收益：带宽与体积立刻下降

#### B4.2 活跃紧凑（P0/P1）

- 每帧只存 alive 段 + `aliveCount`
- 或全局粒子轨，死段不插值

#### B4.3 关键帧（P1）

- 每 N 帧存 keyframe，中间线性/三次插值
- 对烟雾等慢变化极有效；爆炸高速段可自适应加大关键帧密度

#### B4.4 间接绘制 / 裁剪（P1）

- `drawIndirect` 只画当前 alive
- 视锥粗裁剪（可选）

#### B4.5 进阶（P2，选做）

- 曲线拟合（多项式 / 样条）替代密集关键帧
- GPU 端 decoders（按 attributeMask 解码）
- 流式分页：长动画按时间块加载
- 与图集/材质变体一起打包成「特效资产」

**过关标准**

- 至少完成：**量化 + 回放插值**
- 有体积与运行时耗时对比表（Live vs Raw Bake vs Quantized）

---

### B5. 综合演示与对比（2~3 天）

**Demo 要求**

1. 同一效果：Live 模拟 / Baked 回放 可切换
2. HUD 显示：粒子数、模式、bake 体积、FPS 或 frame time
3. 文档记录：何时该用 Live，何时该用 Bake

**对比维度（写进笔记）**

| 维度 | Live | Baked |
|------|------|-------|
| 交互性 | 强 | 弱（可加有限运行时扰动） |
| 稳定性 / 一致性 | 一般 | 强 |
| 运行时成本 | 高 | 低 |
| 资产体积 | 无 | 有 |
| 制作流程 | 调参即看 | 调参 → bake → 验证 |

---

## 两条主线如何汇合

```text
                ┌─────────────────────┐
                │  Effect 描述 / 预设  │
                └─────────┬───────────┘
                          │
           ┌──────────────┴──────────────┐
           ▼                              ▼
   ┌───────────────┐              ┌───────────────┐
   │ Live Pipeline │              │ Bake Pipeline │
   │ compute+render│── capture ──▶│ record frames │
   └───────────────┘              └───────┬───────┘
                                          │ asset
                                          ▼
                                  ┌───────────────┐
                                  │ Playback Draw │
                                  │ sample+render │
                                  └───────────────┘
```

**关键设计原则**

1. **Render 路径共用**：Live 与 Baked 尽量共用 billboard / 材质 / 混合  
2. **模拟可替换**：Update 来源是 compute 还是 bake sample，对 Renderer 透明  
3. **先正确后压缩**：Raw bake 跑通再量化/关键帧  
4. **种子与固定 dt**：没有可复现，就没有可信烘焙  
5. **合批按渲染状态分桶**：多系统可并存；draw 次数跟材质桶走，不跟系统个数走  

---

## Part C：多粒子系统并发 + 合批渲染（下一步）

> 现状：同时只跑 **一个** `ParticleSystem`；每帧一次 compact → 一次 `drawIndirect`。  
> 目标：同屏多个粒子系统；渲染前按合批条件归组，**尽量少 draw / 少 pipeline 切换**。

### C0. 需求与验收

- [x] 同屏同时更新并绘制 **≥2** 个粒子系统（可混 Live / Baked）
- [x] 渲染路径按合批键分桶；同桶粒子合并为一次（或尽量少的）`drawIndirect`
- [x] Demo：至少同时开 Fountain + Fireworks（同 additive，期望 **1** 次粒子 draw），再叠加 Smoke（premul，期望 **+1** draw）
- [x] HUD：显示系统数、合批桶数、draw 次数
- [x] 不破坏 bake：对 focus 系统录制 / Live·Baked 切换 + `.wxpbake`

### C1. 合批判定条件（写入实现契约）

**必须相同才进同一桶（否则拆 draw）：**

| 键 | 说明 |
|----|------|
| `blend` | `additive` / `premultiplied` → 不同 pipeline |
| shader + depth | 同一 billboard VS/FS、depth test on / write off |
| 纹理绑定 | 同一 sprite / atlas + sampler（或可合并进同一 atlas） |
| 缓冲布局 | 同一 `Particle` stride / 同一实例扩展方式 |

**可以不同仍合进一桶：**

- 发射器参数、力场、颜色、尺寸、寿命、`effect_mode`
- Live compute vs Bake sample（写入同一或可拼接的 particle 存储即可）
- 各系统自己的 count / seed / clear 无关字段

**建议仍拆开（即使技术能合）：**

- 需要不同半透明排序策略的层
- 屏占比差极大、一桶 overdraw 难控时

**规模建议（单桶 alive）：** 演示约 2K～16K；压测上限先盯 64K。合批不是为了冲百万粒子。

### C2. 建议架构切片

```text
World / Scene
  ├─ systems[]: 各自 sim 或 sampleBake → 写入 particle 存储（分 range 或共享池）
  ├─ Batcher: 按 (blend [, atlasId]) 分桶
  │     └─ 每桶: compact alive → 填 indirect args
  └─ Renderer: 同一 color pass 内按桶 setPipeline + drawIndirect
```

**实现顺序（P0 → P1）：**

1. **P0 — 多系统编排**：`main` / 薄 `Scene` 持有多个 system；每帧依次 update，但仍可先「每系统一 draw」跑通同屏  
2. **P0 — 合批键 + 分桶 compact**：同 `blend`（当前纹理统一 soft-disc）合并 compact/indirect；Fountain+Fireworks → 1 draw  
3. **P1 — 共享 particle 池 / range**：减少多 buffer 绑定；indirect args 打进同一 INDIRECT buffer  
4. **P1 — Bake 多 clip**：多 bake 资产同时采样进池，仍走同一分桶绘制  
5. **P2 — 图集 / 材质 ID**：合批键扩展为 `(blend, atlasId)`；视锥粗裁可选  

**非目标（本阶段不做）：** 全粒子全局排序、自动合并不同 blend、为合批复制多套 render shader。

### C3. 与现有模块关系

| 模块 | 变化方向 |
|------|----------|
| `system.ts` | 从「唯一世界」变为可多实例；或拆出 `Scene` 编排 |
| `compact.ts` / `compact.wgsl` | 支持按桶 / range 压缩，或多系统 append 进共享 alive 列表 |
| `render.ts` | 一 pass 多桶：循环 pipeline + `drawIndirect`（或 multi-draw 后续） |
| `main.ts` | Demo：多系统开关，不再互斥只留一个 effect |
| Bake | 单系统录制可保持；并发回放走 Scene + 分桶 |

---

## 每周执行清单（示例 5 周 + 下一迭代）

### Week 1 — 基础骨架

- [x] WebGPU 三角与 uniform（A0）
- [x] 定仓库结构与编码规范（TS + WGSL）
- [x] ~~CPU 喷泉~~（已跳过）

### Week 2 — GPU 模拟核心

- [x] Compute update + storage particle buffer
- [x] Struct 对齐 / padding
- [x] GPU 喷泉（重力 + 寿命重置）+ billboard 绘制
- [ ] 简单力场（吸引/风）— 可选增强

### Week 3 — 完善渲染 Pipeline

- [x] Billboard + 纹理 + 混合 + 深度
- [x] 烟火、烟雾两套预设（喷泉保留）
- [x] HUD / 按键效果切换

### Week 4 — 烘焙录制与回放

- [x] Bake schema + 二进制写出（`.wxpbake`）
- [x] GPU 回读录制器（固定 dt）
- [x] Playback 插值绘制，Live/Baked 切换

### Week 5 — 压缩与高效、收束

- [x] 量化（pos unorm16 / size unorm16 / color rgba8）
- [x] 关键帧落盘（默认 interval=4，加载时展开）
- [x] 性能/体积对比（HUD 显示 compressed vs raw）
- [ ] 可选：时间差分 / 纹理压缩 / zstd（P2）

### Week 6+ — 多系统 + 合批（当前下一步）

- [x] 同屏 ≥2 粒子系统（Scene 编排）
- [x] 按 `blend` 分桶 compact，同桶合并 `drawIndirect`
- [x] Demo：Fountain+Fireworks 合一批，+Smoke 第二桶（按钮切换）
- [x] HUD：系统数 / 桶数 / draw 次数
- [ ] （P1）多 bake 同时回放打磨；indirect args 合并进单一 buffer

---

## 每日学习方法（建议）

1. **一个可运行增量**：每天结束必须能 demo 一个新点  
2. **先视觉后优化**：效果不对时不要先压粒子数或上压缩  
3. **对照表**：每个阶段记录「粒子数 / 帧时 / 显存或 bake 体积」  
4. **问题本**：对齐错误、混合发黑、mapAsync 卡顿等单独记复盘  
5. **复现优先**：涉及 bake 的改动，先验证 seed + fixed dt  

---

## 风险与缓冲

| 风险 | 应对 |
|------|------|
| struct 对齐导致粒子「疯飞」 | 用显式 padding；小规模 CPU 对照 |
| point-list 兼容差 | 主路径用 billboard quad |
| mapAsync 回读太慢 | 降规模 bake；分帧录制；或 CPU 同源 bake |
| 半透明排序 | 学习期 additive 为主；排序作 P2 |
| 范围膨胀 | 严格按 P0→P1；P2 只在主验收后做 |
| 多系统合批拆太细 | 合批键先只取 `blend`；纹理统一再引入 atlasId |
| 按系统数 draw | 错误方向；draw 应跟材质桶数走 |

---

## 里程碑检查点

- **M1**：GPU 喷泉稳定（Part A2 完成）
- **M2**：三效果 + 完整 draw 状态（Part A3 完成）→ *「完善渲染 Pipeline」达成*
- **M3**：Raw bake 可回放（Part B3 完成）
- **M4**：量化 bake + 性能对比（Part B4/B5 完成）→ *「烘焙高效渲染」达成*
- **M5**（下一步）：同屏多粒子系统 + 按合批键分桶绘制（Part C）→ *draw 数 ≈ 材质桶数*

---

## 下一步

**当前需求（Part C / M5）：多粒子系统同时渲染，并尽量合批。**

1. 支持同屏多个粒子系统（Live / Baked 可并存）  
2. 渲染前按合批条件（先以 `blend` 为主键）归桶  
3. 同桶 compact + `drawIndirect`，使粒子相关 draw/pass 尽量少  
4. Demo 验收：Fountain+Fireworks → 1 桶；再加 Smoke → 2 桶  

主线 M1–M4 + A4 + 单系统间接绘制已齐。  

仍可选（不挡 M5）：时间差分、GPU 常驻量化、力场交互、图集变体。
