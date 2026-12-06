# wms-sandbox

**独立纯前端 3D 仓储管理与区域多仓数字孪生工作台** — 面向桌面端宽屏（`>= 1280px`）的全画布精密工程 HUD 沙盒，零后端、零外部地图 API，静态部署即开即用。

---

## 核心架构亮点

### 1. 双层 3D 数字孪生无缝下钻（L1 ↔ L2）
- **L1 宏观层｜日本全境多仓控制塔**：完全离线内置本州/北海道/四国/九州精细陆地掩码与真实山系 DEM 顶点位移地形（富士山、日本阿尔卑斯山脉、东北脊线、大雪山及五大沿海平原），呈现 5 大枢纽仓（`JP-TYO`、`JP-OSA`、`JP-NGO`、`JP-FUK`、`JP-SPK`，合计 `1,872` 库位）负载信标与实时 3D 跨仓调拨/跨区支援贝塞尔弧线，双击或通过 3D 空间锚点浮窗一键下钻。
- **L2 微观层｜单仓 3D 写实临港数字孪生**：后台 ES Module Web Worker 持续驱动全网 5 仓并发仿真，Three.js 仅实例化当前聚焦单仓——包含东京湾临港硬化场地、靠台货车、远景岸桥、钢桁架自动剖切外壳、五大作业区（`Receiving → Staging → Storage → Packing → Shipping`）、L1–L4 立体货架分层剥离、三态实时着色（占用 / ABC 热力 / 承重）、双路径对比及 AGV 垂直层高光柱回放，支持一键切换 **2D 正交俯视**。
- **性能与防泄漏红线**：L1 与 L2 单场景均严格控制在 **`<= 15` DrawCalls**（实测 L1 `<= 10`、L2 剖切 `<= 12`）；L1 ↔ L2 共享单一 `THREE.WebGLRenderer`，零 WebGL Context 泄漏。

### 2. 四层解耦与纯 TS 运筹算法引擎
- `src/engine/` 100% 纯 TypeScript（零 `three`/`echarts`/`vue`/DOM/`Math.random()` 依赖），由 FNV-1a + Mulberry32 确定性 PRNG 驱动，并在独立 Web Worker（`src/workers/sim.worker.ts`）中离线计算。
- **3D 综合成本函数**：整数毫米坐标系（`mm`），综合水平行走时间 + L1–L4 垂直升降惩罚（`L1: 2s / 1500kg`、`L2 黄金层: 0s / 1000kg`、`L3: 6s / 800kg`、`L4: 11s / 600kg`）+ 拣选动作耗时。
- **3D 货位优化与重排**：支持 `random-empty` / `nearest-empty` 基准 vs. `abc-golden-zone` + 无冲突动态 `reSlotWarehouse`（锁定在途保留位，大促热度漂移后一键重排）。
- **四类拣货路径算法**：同波次公平对比 `S-Shape`、`Return`、`Largest Gap` 与 **Ratliff–Rosenthal 精确多巷道动态规划（`dp-optimal`）+ Hierholzer 欧拉回路重建**，并强制输出覆盖感知 KPI（完整履约率、Backorder 缺货数、SLA 违约数）。
- **5 条 Vitest 自动化硬约束不变量**：全网库存守恒、货位承重与容积硬上限、路径逐段零穿货架、波次 100% 覆盖与 DP 严格最优、同 `seed` 比特级复现及快照往返守恒。

### 3. 全画布精密 HUD、持久化与零耦合契约
- 无固定左右边栏，支持 3D 空间锚点折线浮窗、底部黑匣子波形时间轴、`Ctrl+K / Cmd+K` 命令面板、按需呼出的 **ECharts 四图对照分析抽屉** 与 **算法说明弹窗**。
- **IndexedDB 自动持久化（`wms-sandbox-db`）**：每 10 步及关键操作后自动保存 `wms-snapshot-v1` 快照，刷新自动恢复现场，并支持一键清除存档重置 3 套压力场景预设。
- **零耦合导入导出**：UTF-8 BOM CSV（Excel 中文零乱码）、`wms-snapshot-v1.json` 导出与拖拽导入复现、`outbound-orders-v1.json`（含 SKU 毫米三维尺寸与重量）及高清 3D 视口 PNG 截图。

---

## 本地开发与验证命令

```bash
# 安装依赖
npm install

# 启动本地开发服务
npm run dev

# TypeScript 严格类型检查
npx tsc --noEmit

# 运行 Vitest 全部单元测试与硬约束不变量套件
npm run test -- --run

# 生产构建（vue-tsc 类型检查 + Vite 打包，产物输出至 dist/）
npm run build

# 本地预览生产产物
npm run preview
```

---

## Cloudflare Pages 静态部署

本项目 100% 纯前端静态托管，可直接连接 Git 仓库部署至 **Cloudflare Pages**：

| 配置项 | 推荐值 |
| --- | --- |
| Framework preset | `Vue` / `Vite` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node.js version | `22`（或 `>= 20`） |

构建产物自动完成三路独立分包（`three`、`echarts`、`sim.worker`），无任何后端 API 或第三方地图密钥依赖。
