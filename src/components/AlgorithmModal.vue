<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { BookOpen, Cpu, Layers, Route, ShieldCheck, X } from 'lucide-vue-next'
import {
  DEFAULT_HORIZONTAL_SPEED_MPS,
  ORDERED_LEVEL_SPECS,
  PICK_BASE_SECONDS,
  PICK_PER_UNIT_SECONDS,
} from '@/engine/constants'
import { useWmsStore } from '@/stores/wmsStore'

type TabId = 'cost' | 'slotting' | 'picking' | 'invariants'

const store = useWmsStore()
const activeTab = ref<TabId>('cost')

const tabs: readonly { id: TabId; label: string }[] = [
  { id: 'cost', label: '3D 综合成本函数' },
  { id: 'slotting', label: '3D 货位优化' },
  { id: 'picking', label: '四类拣货路径' },
  { id: 'invariants', label: '5 条硬约束不变量' },
]

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !store.commandPaletteOpen &&
    store.algorithmModalOpen
  ) {
    event.preventDefault()
    event.stopImmediatePropagation()
    store.setAlgorithmModalOpen(false)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <Transition name="wms-fade">
    <div
      v-if="store.algorithmModalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-[#0E1624]/70 p-6 backdrop-blur-sm"
      @click.self="store.setAlgorithmModalOpen(false)"
    >
      <div
        class="hud-modal-surface flex max-h-[82vh] w-full max-w-[760px] flex-col overflow-hidden rounded-xl"
      >
        <!-- Header -->
        <div class="flex items-center justify-between border-b border-slate-400/15 px-5 py-3.5">
          <div class="flex items-center gap-2.5">
            <BookOpen class="h-4 w-4 text-[#38BDF8]" />
            <h2 class="font-numeric text-sm font-semibold tracking-wider text-[#F1F5F9]">
              WMS-SANDBOX // 运筹算法与物理契约说明
            </h2>
          </div>
          <button
            type="button"
            class="cursor-pointer rounded-md border border-slate-400/20 p-1 text-[#94A3B8] transition-colors hover:border-slate-400/40 hover:text-[#F1F5F9]"
            title="关闭说明弹窗 (Esc)"
            @click="store.setAlgorithmModalOpen(false)"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <!-- Tabs -->
        <div class="flex border-b border-slate-400/15 bg-slate-950/55 px-5">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors"
            :class="
              activeTab === tab.id
                ? 'border-[#38BDF8] text-[#F8FAFC]'
                : 'border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            @click="activeTab = tab.id"
          >
            <Cpu v-if="tab.id === 'cost'" class="h-3.5 w-3.5" />
            <Layers v-else-if="tab.id === 'slotting'" class="h-3.5 w-3.5" />
            <Route v-else-if="tab.id === 'picking'" class="h-3.5 w-3.5" />
            <ShieldCheck v-else class="h-3.5 w-3.5" />
            <span>{{ tab.label }}</span>
          </button>
        </div>

        <!-- Content Body -->
        <div class="hud-scroll flex-1 space-y-4 overflow-y-auto p-5 text-xs leading-relaxed text-[#CBD5E1]">
          <!-- Tab 1: Composite Cost Function -->
          <template v-if="activeTab === 'cost'">
            <div class="rounded-lg border border-sky-400/30 bg-slate-950/55 p-3.5">
              <p class="font-numeric text-[11px] uppercase tracking-wider text-[#38BDF8]">
                CANONICAL 3D PICKING COST FORMULA (SPEC.md §5.1)
              </p>
              <p class="font-numeric mt-2 text-xs text-[#F1F5F9]">
                totalSeconds = (horizontalDistanceMm / 1000 / {{ DEFAULT_HORIZONTAL_SPEED_MPS }}) +
                sum(levelVerticalSeconds) + sum(pickActionSeconds)
              </p>
              <p class="font-numeric mt-1.5 text-[11px] text-[#94A3B8]">
                pickActionSeconds = {{ PICK_BASE_SECONDS }}s + {{ PICK_PER_UNIT_SECONDS }}s × qty ·
                所有坐标采用整数毫米（mm）避免浮点累积误差
              </p>
            </div>

            <table class="font-numeric w-full border-collapse text-left text-[11px]">
              <thead>
                <tr class="border-b border-slate-400/15 text-[10px] uppercase text-[#64748B]">
                  <th class="py-1.5">层号</th>
                  <th class="py-1.5">标高区间 (mm)</th>
                  <th class="py-1.5 text-right">限重上限 (kg)</th>
                  <th class="py-1.5 text-right">垂直存取惩罚 (s)</th>
                  <th class="py-1.5 pl-4">最优放置定位</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="spec in ORDERED_LEVEL_SPECS"
                  :key="spec.level"
                  class="border-b border-slate-400/10"
                >
                  <td
                    class="py-1.5 font-semibold"
                    :class="spec.level === 2 ? 'text-[#10B981]' : 'text-[#F1F5F9]'"
                  >
                    L{{ spec.level }}
                  </td>
                  <td class="py-1.5 text-[#94A3B8]">{{ spec.minYMm }} – {{ spec.maxYMm }}</td>
                  <td class="py-1.5 text-right text-[#F1F5F9]">{{ spec.maxWeightKg }} kg</td>
                  <td
                    class="py-1.5 text-right font-semibold"
                    :class="
                      spec.verticalAccessSeconds === 0
                        ? 'text-[#10B981]'
                        : spec.verticalAccessSeconds >= 6
                          ? 'text-[#F59E0B]'
                          : 'text-[#CBD5E1]'
                    "
                  >
                    +{{ spec.verticalAccessSeconds }}s
                  </td>
                  <td class="py-1.5 pl-4 font-sans text-[#CBD5E1]">
                    {{
                      spec.level === 1
                        ? '底层重货 / 整托工业件优先'
                        : spec.level === 2
                          ? '黄金层（0s 升降），高频 A 类拆零首选'
                          : spec.level === 3
                            ? '中频 B 类库存'
                            : '低频 C 类与高位储备库存'
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </template>

          <!-- Tab 2: 3D Slotting & Re-Slotting -->
          <template v-else-if="activeTab === 'slotting'">
            <div class="grid grid-cols-2 gap-3">
              <div class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-3">
                <h3 class="font-numeric text-xs font-semibold text-[#F1F5F9]">基准策略 (Baseline)</h3>
                <ul class="mt-2 space-y-1.5 text-[11px] text-[#94A3B8]">
                  <li>
                    <strong class="font-numeric text-[#F1F5F9]">random-empty</strong>：基于确定性 PRNG
                    在满足承重/容积硬约束的空位中随机落位。
                  </li>
                  <li>
                    <strong class="font-numeric text-[#F1F5F9]">nearest-empty</strong>：仅最小化至打包区
                    Packing I/O 的水平曼哈顿距离，忽略层高垂直惩罚与 ABC 热度。
                  </li>
                </ul>
              </div>

              <div class="rounded-lg border border-emerald-500/35 bg-slate-950/55 p-3">
                <h3 class="font-numeric text-xs font-semibold text-[#10B981]">
                  优化策略 (ABC + Re-Slotting)
                </h3>
                <ul class="mt-2 space-y-1.5 text-[11px] text-[#CBD5E1]">
                  <li>
                    <strong class="font-numeric text-[#F1F5F9]">abc-golden-zone</strong>：重货锁至 L1
                    承重层；高频 A 类优先占领靠近出库侧的 L2 黄金层；C 类退居后排 L3/L4。
                  </li>
                  <li>
                    <strong class="font-numeric text-[#F59E0B]">reSlotWarehouse</strong>：大促漂移导致原
                    C 类爆单后，锁定在途拣货保留位（<code class="font-numeric text-[#38BDF8]">reservedQty &gt; 0</code>），对其余托盘执行无冲突
                    3D 重排并量化搬移托数与耗时降幅。
                  </li>
                </ul>
              </div>
            </div>
          </template>

          <!-- Tab 3: Four Picking Routing Algorithms & Coverage-Aware KPI -->
          <template v-else-if="activeTab === 'picking'">
            <div class="space-y-2.5">
              <div class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-3">
                <div class="font-numeric text-xs font-semibold text-[#F59E0B]">
                  S-Shape（蛇形贯穿基准） &amp; Return（单侧折返基准）
                </div>
                <p class="mt-1 text-[11px] text-[#94A3B8]">
                  <strong class="text-[#F1F5F9]">S-Shape</strong> 完整贯穿每个含货巷道（末巷道按需折返），实现简单但稀疏波次空走偏长；
                  <strong class="text-[#F1F5F9]">Return</strong> 全部从前交叉通道进出至最远货位折返，适合前排集中订单但在深处货位表现劣化。
                </p>
              </div>

              <div class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-3">
                <div class="font-numeric text-xs font-semibold text-[#38BDF8]">
                  Largest Gap（最大间隙启发式，Hall 1993）
                </div>
                <p class="mt-1 text-[11px] text-[#94A3B8]">
                  完整穿越左右边界巷道，对中间每条含货巷道计算相邻停靠点及两端的最大空隙并跳过该空隙，大幅削减无效深巷穿行。
                </p>
              </div>

              <div class="rounded-lg border border-emerald-500/35 bg-slate-950/55 p-3">
                <div class="font-numeric text-xs font-semibold text-[#10B981]">
                  DP Optimal（Ratliff &amp; Rosenthal 1983 精确多巷道动态规划）
                </div>
                <p class="mt-1 text-[11px] text-[#CBD5E1]">
                  在双交叉通道并行巷道拓扑上基于 5 类欧拉连通与奇偶等价态（<code class="font-numeric text-[#38BDF8]">U1 / E0 / 0E / EE1 / EE2</code>）执行精确状态转移，再以
                  Hierholzer 算法重构精确欧拉拣货回路，数学保证水平距离严格
                  <code class="font-numeric text-[#10B981]">&lt;= min(S-Shape, Return, Largest Gap)</code>。
                </p>
              </div>

              <div class="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-[#F1F5F9]">
                <strong class="text-[#F59E0B]">覆盖感知 KPI 红线：</strong>所有算法对照必须在<strong>同一份完整波次停靠集合</strong>上运行，并强制同步披露完整履约率、缺货挂起数（Backorder）与
                SLA 违约数，严禁通过漏拣压低行走距离。
              </div>
            </div>
          </template>

          <!-- Tab 4: 5 Hard Invariants -->
          <template v-else>
            <ol class="space-y-2 text-[11px]">
              <li class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-2.5">
                <span class="font-numeric font-semibold text-[#38BDF8]">01 // 全网库存守恒</span>
                <p class="mt-1 text-[#94A3B8]">
                  任意仿真步长均满足 <code class="font-numeric text-[#CBD5E1]">初始库存 + 累计外部采购入库 - 累计出库核销 === 全网可用 + 锁定 + 暂存 + 打包 + 跨仓在途</code>，所有字段非负且单货位 <code class="font-numeric text-[#CBD5E1]">onHand === available + reserved</code>。
                </p>
              </li>
              <li class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-2.5">
                <span class="font-numeric font-semibold text-[#38BDF8]">02 // 货位承重与容积硬上限</span>
                <p class="mt-1 text-[#94A3B8]">
                  任意货位当前载重严格 <code class="font-numeric text-[#CBD5E1]">&lt;= LEVEL_SPECS[level].maxWeightKg</code>（L1 1500 / L2 1000 / L3 800 / L4 600 kg），且体积与单托箱数永不越界。
                </p>
              </li>
              <li class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-2.5">
                <span class="font-numeric font-semibold text-[#38BDF8]">03 // 巷道合法通行（零穿货架）</span>
                <p class="mt-1 text-[#94A3B8]">
                  四类路径算法生成的每条相邻线段均通过 <code class="font-numeric text-[#CBD5E1]">isSegmentWalkable()</code> 严格正交校验，绝不穿货架、绝不斜穿、绝不钻 200mm 背靠背缝隙。
                </p>
              </li>
              <li class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-2.5">
                <span class="font-numeric font-semibold text-[#38BDF8]">04 // 波次 100% 覆盖与 DP 最优性</span>
                <p class="mt-1 text-[#94A3B8]">
                  所有算法 100% 双射访问目标待拣停靠点，且 <code class="font-numeric text-[#10B981]">dp-optimal</code> 水平行走距离严格不大于其余三类启发式算法。
                </p>
              </li>
              <li class="rounded-lg border border-slate-400/15 bg-slate-950/55 p-2.5">
                <span class="font-numeric font-semibold text-[#38BDF8]">05 // 确定性比特级复现</span>
                <p class="mt-1 text-[#94A3B8]">
                  全引擎零 <code class="font-numeric text-[#CBD5E1]">Math.random()</code> / <code class="font-numeric text-[#CBD5E1]">Date.now()</code>，由 FNV-1a + Mulberry32 确定性 PRNG 驱动，相同 <code class="font-numeric text-[#CBD5E1]">seed</code> 与快照导入可比特级复现现场。
                </p>
              </li>
            </ol>
          </template>
        </div>
      </div>
    </div>
  </Transition>
</template>
