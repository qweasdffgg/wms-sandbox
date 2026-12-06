# wms-sandbox 工程契约规范 (`SPEC.md`)

> 本文档为 `wms-sandbox`（独立纯前端 3D 仓储管理与区域多仓数字孪生工作台）的唯一权威工程契约。后续所有里程碑（Milestone 1–N）的引擎实现、区域数据、渲染场景、状态管理与测试用例均须严格遵循本文档定义。

---

## 1. 项目定位与双层下钻架构

### 1.1 运行环境与硬性约束
- **纯前端零后端**：100% 静态资源运行于浏览器端，最终静态部署至 **Cloudflare Pages**。严禁引入任何自建后端服务、外部数据库或需要 API Key 的第三方地图/瓦片服务。
- **目标视口**：面向桌面端宽屏（`>= 1280px`），视口宽度 `< 1024px` 时呈现工程级桌面端提示遮罩。
- **严格四层解耦**：
  1. **仿真与运筹引擎层（`src/engine/`）**：100% 纯 TypeScript，严禁 `import` `three`、`echarts`、`vue` 或任何 DOM / 浏览器专属 API（`window`、`document`、`localStorage`、`performance` 等），确保可在 Web Worker 与 Vitest Node 环境零改造运行。
  2. **调度、数据与持久化层（`src/workers/`、`src/data/`、`src/storage/`）**：Web Worker（ES Module）后台推进全网仿真、`RegionPack` 静态区域包声明、IndexedDB（`idb`）快照持久化。
  3. **3D 数字孪生渲染层（`src/scene/`）**：Three.js 场景渲染（`region/` 与 `warehouse/`），只读消费引擎快照与插值状态，严禁反写业务状态。
  4. **交互与可视化层（`src/stores/`、`src/components/`）**：Pinia 状态映射、全画布悬浮 HUD 与 ECharts 指标图表。

### 1.2 双层下钻架构（L1 → L2）
- **L1 宏观层（区域多仓控制塔，`src/scene/region/`）**：
  - 使用内置精简 GeoJSON 行政/海岸线轮廓与灰度高程图（DEM 顶点位移着色/位移几何，零外网 API）构建区域写实地形，呈现真实山脉与平原起伏。
  - 叠加核心枢纽仓 3D 信标（展示实时库容占用率、待处理波次、告警状态）以及跨仓调拨动态弧线（CDC → RDC/FDC 在途调拨可视化）。
- **L2 微观层（单仓 3D 数字孪生，`src/scene/warehouse/`）**：
  - 后台 Web Worker 始终以统一时钟推进**全网多仓**仿真，Three.js 渲染器仅实例化并渲染当前下钻的**单座仓库**，确保高帧率与低内存占用。
  - 包含写实港区/园区硬化地面、靠台集卡货车、钢桁架工业厂房自动剖切外壳（随相机俯仰/缩放自动隐藏遮挡立面与屋顶）、五大作业区地面标线与设备、L1–L4 立体货架、实时拣货路径轨迹，以及一键切换 **2D 正交俯视模式**。
- **DrawCall 红线**：
  - L1 与 L2 任意单场景渲染帧的 WebGL DrawCall 均严格控制在 **`<= 15`**。
  - 所有重复结构（货架立柱/横梁、托盘、货箱/料箱、外景集卡与地标构件）必须采用 `THREE.InstancedMesh` 批处理渲染，禁止逐库位或逐货箱创建独立 `THREE.Mesh`。

---

## 2. `RegionPack` 区域包抽象与日本首发配置（`jp-default`）

### 2.1 `RegionPack` 声明式扩展契约
区域包以纯静态数据对象（`RegionPack`）声明地形、枢纽仓拓扑、干线运输矩阵、需求区域节点及默认 SKU 目录，引擎与渲染层完全数据驱动，后续新增 `us-default` 或其他区域仅需新增数据文件并注册，**零业务代码改动**。

### 2.2 日本首发 5 大枢纽仓拓扑（`jp-default`）
每个标准拣货巷道采用工业标准**双侧货架布局**（单巷道左右两侧各 1 排货架，每排 `baysPerSide` 列货格），总立体库位数公式为：

$$\text{totalSlots} = \text{aisleCount} \times (\text{baysPerSide} \times 2) \times \text{levelCount}$$

| 仓编码 (`hubId`) | 枢纽名称 | 角色层级 (`tier`) | 巷道数 (`aisleCount`) | 单侧排数 (`baysPerSide`) | 层数 (`levelCount`) | 立体库位总数 | 上游主补给仓 |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `JP-TYO` | 东京湾 CDC | `CDC`（主仓） | 8 | 12 | 4 | **768** | 外部供应商 |
| `JP-OSA` | 大阪湾 CDC | `CDC`（副仓） | 6 | 10 | 4 | **480** | 外部供应商 / `JP-TYO` |
| `JP-NGO` | 名古屋 RDC | `RDC` | 4 | 10 | 3 | **240** | `JP-TYO` / `JP-OSA` |
| `JP-FUK` | 福冈 FDC | `FDC` | 4 | 8 | 3 | **192** | `JP-OSA` |
| `JP-SPK` | 札幌 FDC | `FDC` | 4 | 8 | 3 | **192** | `JP-TYO` |

> 日本全网合计 **1,872** 个标准立体库位。

### 2.3 四类需求与补货画像（`DemandProfileType`）
1. **`cbd-tight-sla`（CBD 紧 SLA A 类快消）**：高频 A 类小件为主，单均行数 1–3，SLA 窗口紧（`2–4h`），对拣货出库响应延迟高度敏感。
2. **`residential-fragmented`（居民社区高碎片化跨 SKU 订单）**：多品类跨巷道拆零订单（单均行数 3–8），最能拉开 `S-Shape` / `Return` 与 `Largest Gap` / `DP` 路径算法差距，且在大促预设下易触发 ABC 热度漂移。
3. **`industrial-heavy-pallet`（工业制造区整托重货）**：单件/整托重量大（`300–1400 kg`），受 L1 底层 `1500 kg` 限重硬约束主导，考验 3D 货位承重分配与重货入库策略。
4. **`upstream-replenishment`（上游供应商 / 跨仓调拨补货）**：由 ROP 低水位规则自动生成，涵盖外部供应商采购入库（`SUPPLIER_PO`）与 CDC → RDC/FDC 干线跨仓调拨（`INTER_HUB_TRANSFER`）。

---

## 3. 仓内整数毫米坐标系与五大功能区拓扑

### 3.1 整数毫米坐标系（Right-Handed Y-Up）
引擎内部所有位置、尺寸、偏移、路径节点均采用**整数毫米（`mm`）**表示，杜绝浮点累积误差；Three.js 场景渲染时通过 `/ 1000` 直接映射为米（`m`），零轴向翻转：
- **`X` 轴（mm，西 → 东）**：主作业流方向，依次串联五大作业区及并列排列的立体货架巷道 `A01 .. A{N}`。
- **`Y` 轴（mm，下 → 上）**：垂直高度，`yMm = 0` 为硬化地坪表面。
- **`Z` 轴（mm，南 → 北）**：纵深方向，依次为南墙净距 → 前交叉通道（Front Cross-Aisle）→ 货架排深度 → 后交叉通道（Back Cross-Aisle）→ 北墙净距。

### 3.2 货位编码规则（`SlotId`）
全系统统一锁定货位编码格式为 **`A{02d}-B{02d}-L{d}`**（正则表达式：`/^A(\d{2})-B(\d{2})-L([1-4])$/`），例如 `A02-B05-L2`：
- `A{02d}`：物理拣货巷道编号，范围 `01 .. aisleCount`（两位数零填充）。
- `B{02d}`：巷道内货位列号，范围 `01 .. baysPerSide * 2`（两位数零填充），采用工业标准**奇偶双侧编码**：
  - **奇数 `B`（`01, 03, 05, ...`）**：巷道左侧（`-X` 侧）货架面；
  - **偶数 `B`（`02, 04, 06, ...`）**：巷道右侧（`+X` 侧）货架面；
  - 物理列序号（由南向北，1-based）：`bayColumn = Math.ceil(bay / 2)`，范围 `1 .. baysPerSide`。
- `L{d}`：垂直层号，范围 `1 .. levelCount`（最大 `4`）。

### 3.3 L1–L4 物理属性与垂直存取惩罚
| 层号 | 语义定位 | 标高区间 (`mm`) | 单层净高 (`mm`) | 单货位限重 (`kg`) | 垂直存取附加耗时 (`s`) | 推荐放置策略 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `L1` | 底层（Floor） | `0 – 1800` | `1800` | **`1500`** | **`2`** | 重货 / 整托优先 |
| `L2` | 黄金层（Golden） | `1800 – 3400` | `1600` | **`1000`** | **`0`** | 高频 A 类拆零优先 |
| `L3` | 中高层（Mid-High） | `3400 – 5000` | `1600` | **`800`** | **`6`** | 中频 B 类库存 |
| `L4` | 高位层（High-Bay） | `5000 – 6600` | `1600` | **`600`** | **`11`** | 低频 C 类 / 储备库存 |

核心货架与通道毫米级物理常量（锁定于 `src/engine/constants.ts`）：
- 单货位有效内空（长 × 宽 × 高）：`1300 mm × 1200 mm × (levelHeight - 150 mm 横梁)`，兼容日本 T11（`1100×1100 mm`）与 ISO/欧标托盘。
- 货架列中心距（`BAY_PITCH_MM`）：`1400 mm`（含 `100 mm` 立柱）。
- 货架进深（`RACK_DEPTH_MM`）：`1200 mm`。
- 拣货巷道净宽（`AISLE_WIDTH_MM`）：`2800 mm`。
- 背靠背货架间距（`BACK_TO_BACK_GAP_MM`）：`200 mm`。
- 单巷道模数步距（`AISLE_PITCH_MM`）：`1200 + 2800 + 1200 + 200 = 5400 mm`。
- 前/后交叉通道净宽（`CROSS_AISLE_WIDTH_MM`）：`4000 mm`。
- 四周消防/墙壁安全净距（`PERIMETER_CLEARANCE_MM`）：`1000 mm`。

### 3.4 五大作业区沿 `X` 轴边界顺序
五大功能区沿 `X` 轴严格按流向顺序衔接（无重叠、无空洞）：

`Receiving（收货月台） → Staging（暂存质检） → Storage（立体货架） → Packing（复核打包） → Shipping（集货发货月台）`

| 顺序 | 区域编码 (`ZoneType`) | 默认 `X` 向进深 (`mm`) | 核心职能 |
| ---: | --- | ---: | --- |
| 1 | `receiving` | `10000` | 外部卸货月台与 ASN 收货点验 |
| 2 | `staging` | `8000` | 质检分拣、组托与上架缓冲区（上架路径起点） |
| 3 | `storage` | 按巷道数动态计算 | L1–L4 立体货架存储与波次拣货区 |
| 4 | `packing` | `9000` | 复核、合单打包与出库称重（拣货波次 I/O 起终点） |
| 5 | `shipping` | `10000` | 集货分拨、出库装车月台与干线发运 |

---

## 4. WMS 状态机与多仓协同规则

### 4.1 入库状态机（`InboundStatus`）
`ASN_CREATED → DOCKED → RECEIVING → QC_STAGING → PUTAWAY_ASSIGNED → STORED`
- 货物抵达后先进入收货/质检缓冲区（计入仓内 `stagingQty`），按当前选定的 `SlottingStrategy` 分配合规空位/合并库位（强校验层限重与容积），上架完成后转入目标货位 `onHandQty`。

### 4.2 出库与波次状态机（`OrderStatus` & `WaveStatus`）
- **订单主干流**：`CREATED → SOURCED → ALLOCATED → WAVED → PICKING → PACKING → STAGED_SHIPPING → SHIPPED`
- **异常/挂起分支**：`BACKORDERED`（库存不足挂起，待入库或调拨到货后重新触发寻源分配）、`CANCELLED`。
- **智能寻源与拆单规则**：
  - 优先匹配收货区域对应的主服务仓；若主仓可售库存不足，则在启用分仓协同条件下评估由上游 CDC 或邻近仓拆单履约。
  - 综合评估公式权衡：**干线附加运费 + 拆单惩罚成本（`splitOrderPenalty`）** vs. **SLA 违约惩罚 / 缺货挂起惩罚**。
- **波次合单（`Wave`）**：单仓按 SLA 截止时间、最大订单数、最大载重与容积上限将已分配订单行合并为可执行波次（`PLANNED → IN_PROGRESS → COMPLETED`），并交由拣货路径算法规划精确无碰撞路径。

### 4.3 低水位（ROP）自动补货与跨仓调拨
- 周期性评估每个 `(hubId, skuId)` 的有效库存：`effectiveStock = availableQty + inTransitInboundQty`。
- 当 `effectiveStock <= ropQty` 时自动触发补货单（补货至目标水位 `targetStockQty`）：
  - **RDC / FDC 仓**：优先向所属上游 CDC 发起 `INTER_HUB_TRANSFER`（前提是上游 CDC 可用库存高于其自身安全水位），否则回退至外部采购 `SUPPLIER_PO`。
  - **CDC 主/副仓**：直接发起外部供应商采购入库 `SUPPLIER_PO`。
- **跨仓调拨生命周期（`TransferStatus`）**：`PLANNED → PICKING_SOURCE → IN_TRANSIT → ARRIVED → RECEIVED`。在途库存始终独立计量，保障全网库存守恒。

### 4.4 确定性仿真时钟与压力预设
- **确定性伪随机数**：所有随机行为（需求到达、SKU 抽取、货位随机基准等）必须通过以整数 `seed` 初始化的确定性 PRNG（如 Mulberry32）驱动，严禁调用 `Math.random()`。
- **时间倍率**：支持暂停（`0x`）以及 `1x / 5x / 20x` 实时倍速推进，逻辑步长固定为整数仿真秒。
- **三套内置压力预设（`StressPresetId`）**：
  1. `normal-workday`（常规工作日）：四类画像均衡到达，作为日常稳态基线。
  2. `promo-drift`（社区大促需求漂移）：居民社区碎片化跨 SKU 订单量激增，同时触发部分 B/C 类 SKU 热度突升至 A 类，用于对比 Re-Slotting 与高级拣货路径收益。
  3. `industrial-heavy`（工业重货集中出库）：工业制造区整托重货订单集中爆发，压测 L1 底层承重上限与 CDC → RDC 重货调拨链路。

---

## 5. 运筹算法引擎与综合成本函数

### 5.1 综合拣货耗时函数（秒）
任意波次或任务的执行总耗时锁定如下：

$$\text{totalSeconds} = \frac{\text{horizontalDistanceMm}}{1000 \times \text{horizontalSpeedMps}} + \sum_{i} \text{levelVerticalSeconds}_i + \sum_{i} \text{pickActionSeconds}_i$$

其中：
- `horizontalDistanceMm`：严格沿可通行巷道与交叉通道中心线计算的整数毫米路径长度；
- `horizontalSpeedMps`：默认 `1.4 m/s`；
- `levelVerticalSeconds_i`：第 $i$ 次停靠货位所属层的垂直存取附加耗时（`L1=2s, L2=0s, L3=6s, L4=11s`）；
- `pickActionSeconds_i`：`PICK_BASE_SECONDS (6s) + PICK_PER_UNIT_SECONDS (1.5s) * qty_i`。

### 5.2 3D 货位优化算法（`SlottingStrategy`）
- **基准策略**：
  - `random-empty`：在满足承重与容积硬约束的可用空位中按 PRNG 均匀随机分配；
  - `nearest-empty`：在合规空位中选择距离 `Packing` I/O 点水平曼哈顿距离最近者（不考虑 ABC 热度与 L2 黄金层垂直惩罚）。
- **优化策略**：
  - `abc-golden-zone`：结合 SKU 滚动周转分级（A/B/C）、单货位载重硬约束与层级垂直耗时，自动将重货约束至 `L1`、高频 A 类拆零优先分配至靠近出库侧的 `L2` 黄金层、B 类置于 `L3` 或中段 `L2`、C 类及储备库存置于后段 `L3/L4`；
  - `reslotting`：支持在需求漂移后执行仓内重排（Re-Slotting），输出迁移任务清单、迁移成本估算与预期拣货耗时降幅。

### 5.3 拣货路径优化算法（`PickingAlgorithm`）
- **基准算法**：
  - `s-shape`（S 型折返）：凡含待拣货位的巷道均完整贯穿（末巷道可按最近端折返），简单稳定但空走距离偏长；
  - `return`（单侧折返）：从前交叉通道进入每个含货巷道至最深货位后原路返回前交叉通道。
- **优化算法**：
  - `largest-gap`（最大间隙法）：对中间含货巷道计算相邻货位及两端的“最大无货间隙”，从前/后交叉通道分别折返避开最大间隙；
  - `dp-optimal`（Ratliff–Rosenthal 多巷道精确 DP）：在双交叉通道并行巷道拓扑上基于子图连通性与节点度奇偶性等价类动态规划求解全局**精确最短哈密顿/欧拉拣货回路**。

### 5.4 覆盖感知 KPI 强制契约
任何 KPI 快照或算法对比报表均必须同步输出完整覆盖指标：
- `fulfillmentRate`（订单完整履约率）、`backorderCount`（缺货挂起订单数）、`slaBreachCount`（SLA 违约订单数）、`allocatedLines` 与 `completedLines`；
- **严禁**任何优化策略通过跳过难拣货位、降低履约覆盖率来人为压低行走距离；A/B 算法对比必须在**完全相同的待拣停靠集合**上执行。

---

## 6. Vitest 硬约束不变量清单（Milestone 1 必过）

以下五项系统级不变量必须以自动化 Vitest 断言固化，并作为 Milestone 1 及后续每次变更的强制回归门禁：

1. **全网库存守恒（Network Inventory Conservation）**：
   - 定义单货位库存恒等式：`onHandQty === availableQty + reservedQty`，且任意字段 `>= 0`（严禁负库存）。
   - 对全网每一个 `skuId`，在任意仿真时刻 $t$ 必须满足：
     $$\text{initialStock} + \text{totalExternalReceived} - \text{totalShipped} \equiv \sum \text{slot.onHandQty} + \sum \text{stagingQty} + \sum \text{packingQty} + \sum \text{inTransitQty}$$
2. **货位承重与容积硬上限（Slot Capacity Hard Caps）**：
   - 任意时刻、任意货位：`currentWeightKg <= LEVEL_SPECS[slot.level].maxWeightKg` 且 `currentVolumeMm3 <= slotCapacityMm3`。
3. **路径合法性（Zero Rack Penetration）**：
   - `RouteResult.waypoints` 中任意相邻线段必须严格落在可通行巷道中心线、前/后交叉通道中心线或功能区连通道内，与所有货架实体 AABB 的交集为空（零穿货架）。
4. **波次 100% 覆盖（Wave 100% Stop Coverage）**：
   - 给定波次中的所有已分配拣货停靠点必须与 `RouteResult.orderedStops` 构成精确覆盖，执行完成后已分配库存精确扣减，无漏拣、无重复扣减。
5. **确定性可复现（Deterministic Reproducibility）**：
   - 相同 `RegionPack` + 相同 `seed` + 相同 `stressPreset` + 相同操作序列在两次独立引擎实例中推进相同步数，其序列化状态与 KPI 结果必须比特级一致。

---

## 7. UI 规范与零耦合数据契约

### 7.1 Design Tokens（全画布精密工程 HUD）
| Token | 色值 / 规格 | 用途 |
| --- | --- | --- |
| `--wms-bg-obsidian` | `#0B0C0E` | 全画布底色、3D 视口背景 |
| `--wms-bg-carbon` | `#14161A` | 悬浮 HUD 表面底色（配合 `backdrop-filter: blur(12px)`） |
| `--wms-accent-orange` | `#FF4D00` | 国际橙：激活路径、核心操作按钮、瓶颈/SLA 告警 |
| `--wms-accent-mint` | `#00E599` | 信号薄荷绿：运行健康态、算法优化正向收益、实时流指标 |
| `--wms-text-primary` | `#E5E7EB` | 主阅读文案与表头 |
| `--wms-border-hairline` | `1px solid rgba(255,255,255,0.09)` | 精密工程极细分隔边框 |
| `.font-numeric` | 等宽字体 + `tabular-nums` | 全部坐标、耗时、库存与 KPI 数字 |

### 7.2 全画布悬浮 HUD 交互规范
- **零传统后台骨架**：禁止固定左右双边栏挤压 3D 视口；`#app` 锁定 `100vw × 100vh; overflow: hidden`。
- **空间锚点浮窗**：点击 L1 枢纽仓或 L2 货位/作业区时，通过 3D→2D 屏幕投影弹出紧贴目标的极简悬浮检验窗。
- **底部命令坞与时间轴（Command Dock）**：屏幕底部居中悬浮，集成视图层级切换（`L1 区域 / L2 单仓 / 2D 俯视`）、仿真播放与倍速（`Pause / 1x / 5x / 20x`）、算法对比与压力预设切换、数据导入导出入口。
- **桌面端窄屏守卫**：`< 1024px` 自动显示桌面端宽屏建议提示层（推荐 `>= 1280px`）。

### 7.3 零耦合数据导出与持久化契约
1. **UTF-8 BOM CSV 报表**：所有 CSV 导出文件首字节必须写入 UTF-8 BOM（`\uFEFF`），确保 Windows Excel 直接双击打开中文表头零乱码。
2. **完整沙盒快照（`wms-snapshot-v1`）**：
   - JSON 顶层锁定 `schemaVersion: "wms-snapshot-v1"`，完整包含 `regionId`、`seed`、`simTimeSeconds`、`stressPreset`、策略配置、全网库存与在途调拨状态、活跃订单/波次及历史 KPI 序列，用于 IndexedDB 本地持久化与文件级导入导出恢复。
3. **标准出库单（`outbound-orders-v1`）**：
   - JSON 顶层锁定 `schemaVersion: "outbound-orders-v1"`，逐行导出每个待发/已发订单的 SKU 三维外廓尺寸（`lengthMm`、`widthMm`、`heightMm`）、单件重量（`unitWeightKg`）、件数（`quantity`）、起运仓（`originHubId`）与目的地信息（`destination`），便于下游 3D 装箱或 TMS 系统直接消费。
