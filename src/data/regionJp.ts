/**
 * Japan launch RegionPack ("jp-default") declarative data package.
 * Contains 5 logistics hubs (1,872 total slots), corridor lanes, 12 demand nodes,
 * 24 authentic Japanese logistics SKUs, 3 stress presets, and built-in offline DEM/coastlines.
 */

import { DEFAULT_SIM_SEED } from '@/engine/constants'
import type {
  CorridorLane,
  DemandNode,
  GeoCoordinate,
  HubConfig,
  RegionMapConfig,
  RegionPack,
  RegionTerrainSpec,
  SkuDefinition,
  StressPresetAlias,
  StressPresetDefinition,
  StressPresetId,
} from '@/engine/types'

export function normalizeStressPresetId(input: StressPresetAlias): StressPresetId {
  if (input === 'normal') {
    return 'normal-workday'
  }
  if (input === 'industrial-surge') {
    return 'industrial-heavy'
  }
  return input
}

export const JP_STRESS_PRESETS: Readonly<Record<StressPresetId, StressPresetDefinition>> = {
  'normal-workday': {
    id: 'normal-workday',
    alias: 'normal',
    name: '常规工作日',
    description: 'CBD 紧 SLA 快消、居民社区拆零与工业重货均衡到达的稳态基线场景。',
    orderRateMultiplier: 1.0,
    profileMultipliers: {
      'cbd-tight-sla': 1.0,
      'residential-fragmented': 1.0,
      'industrial-heavy-pallet': 1.0,
    },
    driftedSkuIds: [],
    driftedSkuWeightMultiplier: 1.0,
    heavyQtyMultiplier: 1.0,
  },
  'promo-drift': {
    id: 'promo-drift',
    alias: 'promo-drift',
    name: '社区大促需求漂移',
    description: '居民社区高碎片化跨 SKU 订单暴增，4 款原冷门 C 类商品突升为高频爆款，触发 ABC 热度漂移。',
    orderRateMultiplier: 1.75,
    profileMultipliers: {
      'cbd-tight-sla': 1.15,
      'residential-fragmented': 2.35,
      'industrial-heavy-pallet': 0.85,
    },
    driftedSkuIds: ['SKU-C01', 'SKU-C02', 'SKU-C03', 'SKU-C04'],
    driftedSkuWeightMultiplier: 8.5,
    heavyQtyMultiplier: 1.0,
  },
  'industrial-heavy': {
    id: 'industrial-heavy',
    alias: 'industrial-surge',
    name: '工业重货集中出库',
    description: '工业制造区整托重货订单集中爆发，高压考验 L1 底层承重上限与 CDC→RDC 重货跨仓调拨。',
    orderRateMultiplier: 1.4,
    profileMultipliers: {
      'cbd-tight-sla': 0.9,
      'residential-fragmented': 0.85,
      'industrial-heavy-pallet': 3.2,
    },
    driftedSkuIds: [],
    driftedSkuWeightMultiplier: 1.0,
    heavyQtyMultiplier: 1.5,
  },
} as const

const JP_HUBS: readonly HubConfig[] = [
  {
    hubId: 'JP-TYO',
    name: '东京湾 CDC',
    nameEn: 'Tokyo Bay CDC',
    tier: 'CDC',
    coordinates: { lon: 139.7745, lat: 35.6192 },
    elevationM: 6,
    rackSpec: { aisleCount: 8, baysPerSide: 12, levelCount: 4 },
    upstreamHubIds: [],
    dockCountInbound: 8,
    dockCountOutbound: 10,
    pickerCount: 6,
    initialFillRatio: 0.52,
  },
  {
    hubId: 'JP-OSA',
    name: '大阪湾 CDC',
    nameEn: 'Osaka Bay CDC',
    tier: 'CDC',
    coordinates: { lon: 135.4150, lat: 34.6360 },
    elevationM: 5,
    rackSpec: { aisleCount: 6, baysPerSide: 10, levelCount: 4 },
    upstreamHubIds: ['JP-TYO'],
    dockCountInbound: 6,
    dockCountOutbound: 8,
    pickerCount: 5,
    initialFillRatio: 0.5,
  },
  {
    hubId: 'JP-NGO',
    name: '名古屋 RDC',
    nameEn: 'Nagoya RDC',
    tier: 'RDC',
    coordinates: { lon: 136.8816, lat: 35.0850 },
    elevationM: 8,
    rackSpec: { aisleCount: 4, baysPerSide: 10, levelCount: 3 },
    upstreamHubIds: ['JP-TYO', 'JP-OSA'],
    dockCountInbound: 4,
    dockCountOutbound: 6,
    pickerCount: 4,
    initialFillRatio: 0.44,
  },
  {
    hubId: 'JP-FUK',
    name: '福冈 FDC',
    nameEn: 'Fukuoka FDC',
    tier: 'FDC',
    coordinates: { lon: 130.4017, lat: 33.6064 },
    elevationM: 10,
    rackSpec: { aisleCount: 4, baysPerSide: 8, levelCount: 3 },
    upstreamHubIds: ['JP-OSA'],
    dockCountInbound: 3,
    dockCountOutbound: 4,
    pickerCount: 3,
    initialFillRatio: 0.42,
  },
  {
    hubId: 'JP-SPK',
    name: '札幌 FDC',
    nameEn: 'Sapporo FDC',
    tier: 'FDC',
    coordinates: { lon: 141.3545, lat: 43.0618 },
    elevationM: 22,
    rackSpec: { aisleCount: 4, baysPerSide: 8, levelCount: 3 },
    upstreamHubIds: ['JP-TYO'],
    dockCountInbound: 3,
    dockCountOutbound: 4,
    pickerCount: 3,
    initialFillRatio: 0.42,
  },
] as const

const JP_LANES: readonly CorridorLane[] = [
  { fromHubId: 'JP-TYO', toHubId: 'JP-OSA', distanceKm: 505, transitSeconds: 660, transportCostPerKg: 18 },
  { fromHubId: 'JP-OSA', toHubId: 'JP-TYO', distanceKm: 505, transitSeconds: 660, transportCostPerKg: 18 },
  { fromHubId: 'JP-TYO', toHubId: 'JP-NGO', distanceKm: 345, transitSeconds: 450, transportCostPerKg: 13 },
  { fromHubId: 'JP-NGO', toHubId: 'JP-TYO', distanceKm: 345, transitSeconds: 450, transportCostPerKg: 13 },
  { fromHubId: 'JP-OSA', toHubId: 'JP-NGO', distanceKm: 175, transitSeconds: 360, transportCostPerKg: 9 },
  { fromHubId: 'JP-NGO', toHubId: 'JP-OSA', distanceKm: 175, transitSeconds: 360, transportCostPerKg: 9 },
  { fromHubId: 'JP-OSA', toHubId: 'JP-FUK', distanceKm: 615, transitSeconds: 720, transportCostPerKg: 21 },
  { fromHubId: 'JP-FUK', toHubId: 'JP-OSA', distanceKm: 615, transitSeconds: 720, transportCostPerKg: 21 },
  { fromHubId: 'JP-TYO', toHubId: 'JP-SPK', distanceKm: 1120, transitSeconds: 900, transportCostPerKg: 32 },
  { fromHubId: 'JP-SPK', toHubId: 'JP-TYO', distanceKm: 1120, transitSeconds: 900, transportCostPerKg: 32 },
] as const

const JP_DEMAND_NODES: readonly DemandNode[] = [
  {
    nodeId: 'DN-TYO-CBD',
    name: '东京丸之内 / 涩谷 CBD',
    coordinates: { lon: 139.74, lat: 35.68 },
    primaryHubId: 'JP-TYO',
    fallbackHubIds: ['JP-NGO', 'JP-OSA'],
    profile: 'cbd-tight-sla',
    baseOrderRatePerHour: 24,
    slaWindowSeconds: 1800,
  },
  {
    nodeId: 'DN-TYO-RES',
    name: '横滨 / 世田谷居民社区',
    coordinates: { lon: 139.62, lat: 35.48 },
    primaryHubId: 'JP-TYO',
    fallbackHubIds: ['JP-NGO', 'JP-OSA'],
    profile: 'residential-fragmented',
    baseOrderRatePerHour: 22,
    slaWindowSeconds: 3000,
  },
  {
    nodeId: 'DN-TYO-IND',
    name: '京滨临海工业制造区',
    coordinates: { lon: 139.72, lat: 35.51 },
    primaryHubId: 'JP-TYO',
    fallbackHubIds: ['JP-NGO'],
    profile: 'industrial-heavy-pallet',
    baseOrderRatePerHour: 10,
    slaWindowSeconds: 3600,
  },
  {
    nodeId: 'DN-OSA-CBD',
    name: '大阪梅田 / 难波 CBD',
    coordinates: { lon: 135.5, lat: 34.69 },
    primaryHubId: 'JP-OSA',
    fallbackHubIds: ['JP-NGO', 'JP-TYO'],
    profile: 'cbd-tight-sla',
    baseOrderRatePerHour: 18,
    slaWindowSeconds: 1800,
  },
  {
    nodeId: 'DN-OSA-RES',
    name: '神户 / 京都居民生活圈',
    coordinates: { lon: 135.75, lat: 34.99 },
    primaryHubId: 'JP-OSA',
    fallbackHubIds: ['JP-NGO', 'JP-TYO'],
    profile: 'residential-fragmented',
    baseOrderRatePerHour: 17,
    slaWindowSeconds: 3000,
  },
  {
    nodeId: 'DN-OSA-IND',
    name: '堺泉北临海工业区',
    coordinates: { lon: 135.43, lat: 34.56 },
    primaryHubId: 'JP-OSA',
    fallbackHubIds: ['JP-TYO'],
    profile: 'industrial-heavy-pallet',
    baseOrderRatePerHour: 8,
    slaWindowSeconds: 3600,
  },
  {
    nodeId: 'DN-NGO-IND',
    name: '丰田 / 名古屋汽车产业带',
    coordinates: { lon: 137.15, lat: 35.08 },
    primaryHubId: 'JP-NGO',
    fallbackHubIds: ['JP-TYO', 'JP-OSA'],
    profile: 'industrial-heavy-pallet',
    baseOrderRatePerHour: 11,
    slaWindowSeconds: 3200,
  },
  {
    nodeId: 'DN-NGO-RES',
    name: '名古屋荣 / 中部居民区',
    coordinates: { lon: 136.91, lat: 35.17 },
    primaryHubId: 'JP-NGO',
    fallbackHubIds: ['JP-OSA', 'JP-TYO'],
    profile: 'residential-fragmented',
    baseOrderRatePerHour: 14,
    slaWindowSeconds: 2800,
  },
  {
    nodeId: 'DN-FUK-CBD',
    name: '福冈博多 / 天神商圈',
    coordinates: { lon: 130.4, lat: 33.59 },
    primaryHubId: 'JP-FUK',
    fallbackHubIds: ['JP-OSA'],
    profile: 'cbd-tight-sla',
    baseOrderRatePerHour: 12,
    slaWindowSeconds: 2100,
  },
  {
    nodeId: 'DN-FUK-RES',
    name: '北九州 / 福冈居民社区',
    coordinates: { lon: 130.87, lat: 33.88 },
    primaryHubId: 'JP-FUK',
    fallbackHubIds: ['JP-OSA'],
    profile: 'residential-fragmented',
    baseOrderRatePerHour: 11,
    slaWindowSeconds: 3000,
  },
  {
    nodeId: 'DN-SPK-CBD',
    name: '札幌大通 / すすきの CBD',
    coordinates: { lon: 141.35, lat: 43.06 },
    primaryHubId: 'JP-SPK',
    fallbackHubIds: ['JP-TYO'],
    profile: 'cbd-tight-sla',
    baseOrderRatePerHour: 11,
    slaWindowSeconds: 2200,
  },
  {
    nodeId: 'DN-SPK-RES',
    name: '石狩 / 旭川道央居民区',
    coordinates: { lon: 141.52, lat: 43.18 },
    primaryHubId: 'JP-SPK',
    fallbackHubIds: ['JP-TYO'],
    profile: 'residential-fragmented',
    baseOrderRatePerHour: 10,
    slaWindowSeconds: 3200,
  },
] as const

const JP_SKU_CATALOG: readonly SkuDefinition[] = [
  // ---- 8 A-Class Fast Movers (CBD Tight-SLA & High-Frequency FMCG) ----
  {
    skuId: 'SKU-A01',
    name: '宇治抹茶即饮箱装 24×500ml',
    category: 'Beverage',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 380, widthMm: 260, heightMm: 220 },
    unitWeightKg: 12.5,
    unitsPerPallet: 40,
    isHeavyPallet: false,
    ropQtyDefault: 42,
    targetStockQtyDefault: 110,
    unitValue: 2600,
  },
  {
    skuId: 'SKU-A02',
    name: '便利店冷链便当环保餐盒箱',
    category: 'Packaging',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 420, widthMm: 320, heightMm: 260 },
    unitWeightKg: 4.2,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 38,
    targetStockQtyDefault: 100,
    unitValue: 3400,
  },
  {
    skuId: 'SKU-A03',
    name: '药妆保湿精华组合装',
    category: 'Cosmetics',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 260, widthMm: 200, heightMm: 160 },
    unitWeightKg: 2.1,
    unitsPerPallet: 60,
    isHeavyPallet: false,
    ropQtyDefault: 48,
    targetStockQtyDefault: 125,
    unitValue: 7800,
  },
  {
    skuId: 'SKU-A04',
    name: '氮化镓 65W USB-C 快充头整箱',
    category: 'Electronics',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 300, widthMm: 220, heightMm: 180 },
    unitWeightKg: 3.4,
    unitsPerPallet: 54,
    isHeavyPallet: false,
    ropQtyDefault: 44,
    targetStockQtyDefault: 115,
    unitValue: 12500,
  },
  {
    skuId: 'SKU-A05',
    name: '豚骨拉面杯面 20 入整箱',
    category: 'Food',
    abcClass: 'A',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 450, widthMm: 340, heightMm: 240 },
    unitWeightKg: 4.8,
    unitsPerPallet: 32,
    isHeavyPallet: false,
    ropQtyDefault: 40,
    targetStockQtyDefault: 105,
    unitValue: 3100,
  },
  {
    skuId: 'SKU-A06',
    name: '无糖乌龙茶 PET 24 瓶箱',
    category: 'Beverage',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 390, widthMm: 265, heightMm: 225 },
    unitWeightKg: 13.0,
    unitsPerPallet: 40,
    isHeavyPallet: false,
    ropQtyDefault: 42,
    targetStockQtyDefault: 110,
    unitValue: 2400,
  },
  {
    skuId: 'SKU-A07',
    name: 'POS 热敏小票打印纸 60 卷箱',
    category: 'Office',
    abcClass: 'A',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 360, widthMm: 280, heightMm: 210 },
    unitWeightKg: 9.5,
    unitsPerPallet: 42,
    isHeavyPallet: false,
    ropQtyDefault: 36,
    targetStockQtyDefault: 96,
    unitValue: 4600,
  },
  {
    skuId: 'SKU-A08',
    name: '立体防护口罩 50 枚×12 盒箱',
    category: 'Healthcare',
    abcClass: 'A',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 420, widthMm: 310, heightMm: 280 },
    unitWeightKg: 3.6,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 40,
    targetStockQtyDefault: 100,
    unitValue: 5200,
  },

  // ---- 8 B-Class Medium Movers (Residential & Consumer Goods) ----
  {
    skuId: 'SKU-B01',
    name: 'IH 压力电饭煲 1.0L 标准箱',
    category: 'Appliance',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 410, widthMm: 320, heightMm: 290 },
    unitWeightKg: 7.4,
    unitsPerPallet: 24,
    isHeavyPallet: false,
    ropQtyDefault: 22,
    targetStockQtyDefault: 60,
    unitValue: 28500,
  },
  {
    skuId: 'SKU-B02',
    name: '美浓烧陶瓷餐具 16 件礼盒',
    category: 'Homeware',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 380, widthMm: 340, heightMm: 220 },
    unitWeightKg: 8.6,
    unitsPerPallet: 28,
    isHeavyPallet: false,
    ropQtyDefault: 24,
    targetStockQtyDefault: 64,
    unitValue: 9400,
  },
  {
    skuId: 'SKU-B03',
    name: '空气净化器 HEPA 滤芯双入装',
    category: 'Appliance',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 430, widthMm: 300, heightMm: 140 },
    unitWeightKg: 2.8,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 26,
    targetStockQtyDefault: 68,
    unitValue: 6800,
  },
  {
    skuId: 'SKU-B04',
    name: '浓缩抗菌洗衣液补充装 12 袋箱',
    category: 'DailyCare',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 400, widthMm: 310, heightMm: 250 },
    unitWeightKg: 14.4,
    unitsPerPallet: 30,
    isHeavyPallet: false,
    ropQtyDefault: 28,
    targetStockQtyDefault: 72,
    unitValue: 4800,
  },
  {
    skuId: 'SKU-B05',
    name: '猫粮成猫配方 10kg 密封袋箱',
    category: 'PetCare',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 480, widthMm: 360, heightMm: 200 },
    unitWeightKg: 11.2,
    unitsPerPallet: 24,
    isHeavyPallet: false,
    ropQtyDefault: 24,
    targetStockQtyDefault: 64,
    unitValue: 5900,
  },
  {
    skuId: 'SKU-B06',
    name: '真空压缩收纳袋家庭套装箱',
    category: 'Homeware',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 360, widthMm: 280, heightMm: 210 },
    unitWeightKg: 4.5,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 22,
    targetStockQtyDefault: 60,
    unitValue: 3700,
  },
  {
    skuId: 'SKU-B07',
    name: '精品手冲烘焙咖啡豆 6kg 桶装',
    category: 'Food',
    abcClass: 'B',
    demandProfile: 'cbd-tight-sla',
    dimensionsMm: { lengthMm: 340, widthMm: 340, heightMm: 320 },
    unitWeightKg: 7.2,
    unitsPerPallet: 24,
    isHeavyPallet: false,
    ropQtyDefault: 22,
    targetStockQtyDefault: 58,
    unitValue: 13800,
  },
  {
    skuId: 'SKU-B08',
    name: '护眼 LED 台灯折叠款标准箱',
    category: 'Electronics',
    abcClass: 'B',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 440, widthMm: 220, heightMm: 160 },
    unitWeightKg: 3.1,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 20,
    targetStockQtyDefault: 56,
    unitValue: 8200,
  },

  // ---- 4 C-Class Niche / Seasonal SKUs (Surge to Hot A-Tier under promo-drift!) ----
  {
    skuId: 'SKU-C01',
    name: '便携折叠降温挂脖风扇礼盒',
    category: 'Seasonal',
    abcClass: 'C',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 280, widthMm: 210, heightMm: 140 },
    unitWeightKg: 1.8,
    unitsPerPallet: 48,
    isHeavyPallet: false,
    ropQtyDefault: 18,
    targetStockQtyDefault: 54,
    unitValue: 4200,
  },
  {
    skuId: 'SKU-C02',
    name: '京都限定抹茶甜点铁盒套装',
    category: 'GiftFood',
    abcClass: 'C',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 320, widthMm: 240, heightMm: 130 },
    unitWeightKg: 2.6,
    unitsPerPallet: 44,
    isHeavyPallet: false,
    ropQtyDefault: 18,
    targetStockQtyDefault: 54,
    unitValue: 5600,
  },
  {
    skuId: 'SKU-C03',
    name: '户外露营充气氛围灯双联装',
    category: 'Outdoor',
    abcClass: 'C',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 310, widthMm: 230, heightMm: 190 },
    unitWeightKg: 3.2,
    unitsPerPallet: 36,
    isHeavyPallet: false,
    ropQtyDefault: 16,
    targetStockQtyDefault: 48,
    unitValue: 6400,
  },
  {
    skuId: 'SKU-C04',
    name: '冬季便携非金属防滑链套装',
    category: 'Automotive',
    abcClass: 'C',
    demandProfile: 'residential-fragmented',
    dimensionsMm: { lengthMm: 420, widthMm: 340, heightMm: 180 },
    unitWeightKg: 6.8,
    unitsPerPallet: 28,
    isHeavyPallet: false,
    ropQtyDefault: 14,
    targetStockQtyDefault: 44,
    unitValue: 14800,
  },

  // ---- 4 C-Class Industrial Heavy Pallets (Strictly Exercise L1 1500kg vs L2-L4 Weight Caps) ----
  {
    skuId: 'SKU-H01',
    name: '精密伺服减速机整托木箱',
    category: 'Industrial',
    abcClass: 'C',
    demandProfile: 'industrial-heavy-pallet',
    dimensionsMm: { lengthMm: 1100, widthMm: 1050, heightMm: 620 },
    unitWeightKg: 340,
    unitsPerPallet: 2,
    isHeavyPallet: true,
    ropQtyDefault: 6,
    targetStockQtyDefault: 16,
    unitValue: 185000,
  },
  {
    skuId: 'SKU-H02',
    name: '汽车冲压模具高碳钢坯件',
    category: 'Industrial',
    abcClass: 'C',
    demandProfile: 'industrial-heavy-pallet',
    dimensionsMm: { lengthMm: 1100, widthMm: 1050, heightMm: 640 },
    unitWeightKg: 480,
    unitsPerPallet: 2,
    isHeavyPallet: true,
    ropQtyDefault: 6,
    targetStockQtyDefault: 14,
    unitValue: 240000,
  },
  {
    skuId: 'SKU-H03',
    name: '工业级变频液压泵站总成',
    category: 'Industrial',
    abcClass: 'C',
    demandProfile: 'industrial-heavy-pallet',
    dimensionsMm: { lengthMm: 1120, widthMm: 1080, heightMm: 700 },
    unitWeightKg: 620,
    unitsPerPallet: 2,
    isHeavyPallet: true,
    ropQtyDefault: 5,
    targetStockQtyDefault: 12,
    unitValue: 320000,
  },
  {
    skuId: 'SKU-H04',
    name: '重型锂电储能模组托盘箱',
    category: 'Industrial',
    abcClass: 'C',
    demandProfile: 'industrial-heavy-pallet',
    dimensionsMm: { lengthMm: 1140, widthMm: 1080, heightMm: 720 },
    unitWeightKg: 710,
    unitsPerPallet: 2,
    isHeavyPallet: true,
    ropQtyDefault: 4,
    targetStockQtyDefault: 10,
    unitValue: 410000,
  },
] as const

const JP_COASTLINES: readonly (readonly GeoCoordinate[])[] = [
  // Hokkaido simplified ring
  [
    { lon: 140.1, lat: 41.4 },
    { lon: 141.4, lat: 42.3 },
    { lon: 143.2, lat: 42.1 },
    { lon: 145.6, lat: 43.3 },
    { lon: 144.4, lat: 44.1 },
    { lon: 141.7, lat: 45.4 },
    { lon: 141.3, lat: 43.2 },
    { lon: 139.8, lat: 42.6 },
    { lon: 140.1, lat: 41.4 },
  ],
  // Honshu simplified ring
  [
    { lon: 130.9, lat: 34.0 },
    { lon: 132.4, lat: 34.3 },
    { lon: 135.4, lat: 34.6 },
    { lon: 136.9, lat: 35.0 },
    { lon: 138.8, lat: 34.7 },
    { lon: 139.9, lat: 35.6 },
    { lon: 140.9, lat: 36.4 },
    { lon: 141.6, lat: 38.4 },
    { lon: 141.5, lat: 41.3 },
    { lon: 140.2, lat: 40.9 },
    { lon: 139.8, lat: 39.2 },
    { lon: 138.8, lat: 37.8 },
    { lon: 136.7, lat: 37.0 },
    { lon: 135.2, lat: 35.7 },
    { lon: 132.9, lat: 35.4 },
    { lon: 130.9, lat: 34.0 },
  ],
  // Shikoku simplified ring
  [
    { lon: 132.3, lat: 33.4 },
    { lon: 133.5, lat: 33.5 },
    { lon: 134.6, lat: 33.8 },
    { lon: 134.1, lat: 34.3 },
    { lon: 132.8, lat: 33.9 },
    { lon: 132.3, lat: 33.4 },
  ],
  // Kyushu simplified ring
  [
    { lon: 130.4, lat: 33.9 },
    { lon: 131.6, lat: 33.2 },
    { lon: 131.4, lat: 31.4 },
    { lon: 130.5, lat: 31.1 },
    { lon: 130.0, lat: 32.8 },
    { lon: 129.8, lat: 33.3 },
    { lon: 130.4, lat: 33.9 },
  ],
] as const

function buildJapanDemGrid(): readonly number[] {
  const width = 32
  const height = 32
  const minLon = 129.0
  const maxLon = 146.0
  const minLat = 30.5
  const maxLat = 45.8

  // Key mountain massifs for deterministic offline DEM relief (normalized 0..1)
  const peaks: readonly { lon: number; lat: number; amp: number; spread: number }[] = [
    { lon: 138.73, lat: 35.36, amp: 1.0, spread: 0.75 }, // Mt. Fuji
    { lon: 137.75, lat: 36.25, amp: 0.88, spread: 1.1 }, // Japanese Alps
    { lon: 139.9, lat: 37.8, amp: 0.58, spread: 1.25 }, // Tohoku spine
    { lon: 142.85, lat: 43.66, amp: 0.65, spread: 1.35 }, // Daisetsuzan Hokkaido
    { lon: 133.5, lat: 33.8, amp: 0.48, spread: 0.9 }, // Shikoku mountains
    { lon: 131.1, lat: 32.88, amp: 0.52, spread: 0.95 }, // Mt. Aso Kyushu
    { lon: 135.9, lat: 34.2, amp: 0.45, spread: 0.85 }, // Kii Peninsula
  ]

  const values: number[] = []
  for (let row = 0; row < height; row += 1) {
    const lat = minLat + ((row + 0.5) / height) * (maxLat - minLat)
    for (let col = 0; col < width; col += 1) {
      const lon = minLon + ((col + 0.5) / width) * (maxLon - minLon)
      let elevation = 0
      for (const peak of peaks) {
        const dLon = (lon - peak.lon) / peak.spread
        const dLat = (lat - peak.lat) / peak.spread
        const distSq = dLon * dLon + dLat * dLat
        elevation += peak.amp * Math.exp(-distSq)
      }
      const clamped = Math.min(1, Math.max(0, Math.round(elevation * 1000) / 1000))
      values.push(clamped)
    }
  }
  return values
}

const JP_TERRAIN: RegionTerrainSpec = {
  bounds: {
    minLon: 129.0,
    maxLon: 146.0,
    minLat: 30.5,
    maxLat: 45.8,
  },
  demGridWidth: 32,
  demGridHeight: 32,
  maxElevationM: 3776,
  demValues: buildJapanDemGrid(),
  coastlines: JP_COASTLINES,
}

/**
 * Clockwise maritime boundary ring tightly hugging the Japanese archipelago
 * (Hokkaido, Honshu, Shikoku, Kyushu + near coastal islands):
 * - Strictly stays on the Japan side of Korea Strait (clear of Busan/Pohang/Jeju/Ulleungdo)
 * - Cuts cleanly through La Pérouse / Soya Strait at 45.68°N (clear of Sakhalin)
 * - Cuts cleanly through Nemuro Strait (clear of Russian Far East & Kuril Islands)
 */
const JP_MASK_HOLE: readonly (readonly [number, number])[] = [
  [128.45, 31.80], // West of Kagoshima / Koshikijima
  [128.55, 32.85], // West of Goto Islands (well clear of Jeju)
  [129.22, 33.68], // West of Hirado / Nagasaki (well south of Geoje)
  [129.46, 34.18], // Korea Strait East Channel (Japan side, east of Busan)
  [129.68, 34.72], // Mid-channel clear of Busan/Ulsan
  [130.15, 35.18], // Sea of Japan West (east of Korean southeast coast)
  [131.05, 36.05], // Well east of Pohang (129.58°E)
  [132.45, 36.85], // North of Oki Islands, well east of Ulleungdo (130.90°E)
  [135.40, 38.45], // Sea of Japan central-east (north of Noto Peninsula)
  [138.10, 40.95], // West of Aomori / Tsugaru Strait
  [139.05, 42.65], // West of Okushiri / Shakotan Hokkaido
  [140.45, 45.10], // West of Rishiri / Rebun Islands
  [141.20, 45.68], // Soya Strait West (strictly below Sakhalin 45.89°N)
  [144.65, 45.68], // Soya Strait East / Sea of Okhotsk
  [145.42, 44.55], // East of Shiretoko Peninsula (west of Kunashiri)
  [145.38, 44.05], // Nemuro Strait mid-channel
  [145.42, 43.65], // East of Notsuke Peninsula (strictly west of Kunashiri SW tip 145.54°E)
  [145.56, 43.48], // Nemuro Bay mouth (clear of Kunashiri & Habomai)
  [145.84, 43.405], // Goyomai Channel (strictly between Cape Nosappu 145.817°E and Kaigara-jima 145.86°E)
  [145.88, 43.31], // Southeast of Cape Nosappu (clear of Habomai Islands)
  [145.30, 42.30], // Southeast Pacific off Kushiro
  [143.65, 40.25], // Pacific off Sanriku
  [142.35, 37.50], // Pacific off Sendai / Fukushima
  [141.60, 35.25], // Pacific off Chiba / Boso Peninsula
  [139.75, 33.85], // Pacific south of Izu
  [136.40, 32.85], // Pacific south of Kii Peninsula
  [133.40, 32.25], // Pacific south of Shikoku
  [131.65, 30.15], // Pacific south of Tanegashima / Yakushima
  [129.55, 30.05], // Southwest of Yakushima
  [128.45, 31.80], // Close clockwise ring
]

const JP_MAP_CONFIG: RegionMapConfig = {
  center: [138.0, 38.25],
  zoom: 4.75,
  minZoom: 4.45,
  maxZoom: 16.5,
  // Widescreen-safe 4-edge bounds (48° x 22.5°) so 1280×720 & 1440×900 overview zoom never auto-clamps
  maxBounds: [
    [114.0, 26.5],
    [162.0, 49.0],
  ],
  cityFocusCenter: [139.7745, 35.6192],
  cityFocusZoom: 13.8,
  maskHoles: [JP_MASK_HOLE],
}

export const JP_REGION_PACK: RegionPack = {
  regionId: 'jp-default',
  name: '日本全国多仓干线网',
  nameEn: 'Japan National Multi-Hub Network',
  currency: 'JPY',
  defaultSeed: DEFAULT_SIM_SEED,
  mapConfig: JP_MAP_CONFIG,
  terrain: JP_TERRAIN,
  hubs: JP_HUBS,
  lanes: JP_LANES,
  demandNodes: JP_DEMAND_NODES,
  skuCatalog: JP_SKU_CATALOG,
  stressPresets: [
    JP_STRESS_PRESETS['normal-workday'],
    JP_STRESS_PRESETS['promo-drift'],
    JP_STRESS_PRESETS['industrial-heavy'],
  ],
}
