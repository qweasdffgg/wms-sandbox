/**
 * High-precision real Japanese expressway corridors & urban distribution branches
 * connecting the 5 port logistics hubs (zero external routing API required).
 */

export type LngLatTuple = readonly [number, number]

export interface HighwayCorridorRoute {
  readonly id: string
  readonly name: string
  readonly code: string
  readonly fromHubId: string
  readonly toHubId: string
  readonly distanceKm: number
  readonly coordinates: readonly LngLatTuple[]
}

export interface UrbanDeliveryBranch {
  readonly id: string
  readonly hubId: string
  readonly name: string
  readonly destinationName: string
  readonly coordinates: readonly LngLatTuple[]
}

// 1. Tomei / Shin-Tomei Expressway (E1 / E1A): Tokyo Bay CDC <-> Nagoya RDC
const TOMEI_COORDS: readonly LngLatTuple[] = [
  [139.7745, 35.6192], // Tokyo Bay CDC (JP-TYO)
  [139.725, 35.622],
  [139.635, 35.591], // Tokyo IC
  [139.505, 35.524], // Yokohama-Machida
  [139.366, 35.432], // Atsugi
  [139.205, 35.352], // Hadano-Nakai
  [139.062, 35.335], // Oi-Matsuda
  [138.934, 35.298], // Gotemba (Mt. Fuji South)
  [138.855, 35.162], // Numazu
  [138.678, 35.158], // Fuji
  [138.498, 35.048], // Shimizu
  [138.382, 34.985], // Shizuoka
  [138.235, 34.868], // Yaizu / Fujieda
  [138.012, 34.778], // Kakegawa
  [137.848, 34.748], // Iwata
  [137.734, 34.762], // Hamamatsu
  [137.542, 34.782], // Mikkabi
  [137.392, 34.832], // Toyokawa
  [137.185, 34.935], // Okazaki
  [137.115, 35.045], // Toyota
  [136.985, 35.072], // Nagoya Minami JCT
  [136.8816, 35.0850], // Nagoya RDC (JP-NGO)
]

// 2. Meishin / Shin-Meishin Expressway (E1 / E1A): Nagoya RDC <-> Osaka Bay CDC
const MEISHIN_COORDS: readonly LngLatTuple[] = [
  [136.8816, 35.0850], // Nagoya RDC (JP-NGO)
  [136.752, 35.042], // Yatomi
  [136.645, 35.012], // Kuwana
  [136.588, 34.972], // Yokkaichi JCT
  [136.445, 34.868], // Kameyama
  [136.245, 34.908], // Koka-Tsuchiyama
  [136.025, 34.975], // Ritto / Kusatsu JCT
  [135.882, 34.982], // Otsu
  [135.748, 34.935], // Kyoto Minami
  [135.635, 34.855], // Takatsuki
  [135.535, 34.805], // Suita JCT
  [135.485, 34.712], // Hanshin Loop
  [135.4150, 34.6360], // Osaka Bay CDC (JP-OSA)
]

// 3. Sanyo Expressway + Kanmon Bridge (E2): Osaka Bay CDC <-> Fukuoka FDC
const SANYO_COORDS: readonly LngLatTuple[] = [
  [135.4150, 34.6360], // Osaka Bay CDC (JP-OSA)
  [135.335, 34.725], // Nishinomiya
  [135.195, 34.772], // Kobe Kita
  [134.985, 34.785], // Miki
  [134.735, 34.842], // Kakogawa / Himeji East
  [134.565, 34.858], // Tatsuno
  [134.335, 34.785], // Ako
  [134.125, 34.745], // Bizen / Wake
  [133.918, 34.722], // Okayama
  [133.758, 34.635], // Kurashiki
  [133.425, 34.515], // Fukuyama
  [133.175, 34.432], // Onomichi
  [132.912, 34.435], // Mihara
  [132.725, 34.438], // Higashihiroshima
  [132.478, 34.455], // Hiroshima
  [132.205, 34.198], // Iwakuni
  [131.835, 34.072], // Shunan
  [131.565, 34.082], // Hofu
  [131.435, 34.132], // Yamaguchi JCT
  [131.155, 34.035], // Mine
  [130.962, 33.962], // Shimonoseki / Kanmon Bridge
  [130.865, 33.868], // Kitakyushu Moji
  [130.655, 33.765], // Kurate / Wakamiya
  [130.488, 33.662], // Koga / Fukuoka IC
  [130.4017, 33.6064], // Fukuoka FDC (JP-FUK)
]

// 4. Tohoku Expressway + Seikan Corridor + Do-o Expressway (E4 / E5): Tokyo Bay <-> Sapporo FDC
const TOHOKU_HOKKAIDO_COORDS: readonly LngLatTuple[] = [
  [139.7745, 35.6192], // Tokyo Bay CDC (JP-TYO)
  [139.812, 35.728], // Shutoko Central Loop
  [139.735, 35.845], // Kawaguchi JCT
  [139.678, 36.058], // Kuki
  [139.772, 36.318], // Sano / Tochigi
  [139.845, 36.615], // Utsunomiya
  [139.968, 36.968], // Nasu
  [140.215, 37.135], // Shirakawa
  [140.352, 37.412], // Koriyama
  [140.425, 37.752], // Fukushima
  [140.625, 38.018], // Shiroishi
  [140.822, 38.268], // Sendai Miyagi
  [140.945, 38.575], // Furukawa
  [141.105, 38.928], // Ichinoseki
  [141.108, 39.285], // Kitakami
  [141.115, 39.705], // Morioka
  [141.055, 40.068], // Hachimantai
  [140.785, 40.335], // Kosaka / Towada
  [140.605, 40.592], // Kuroishi
  [140.715, 40.805], // Aomori
  [140.485, 41.185], // Imabetsu (Seikan South)
  [140.435, 41.485], // Kikonai (Seikan North)
  [140.725, 41.825], // Hakodate
  [140.585, 42.065], // Mori
  [140.275, 42.255], // Yakumo
  [140.382, 42.515], // Oshamambe
  [140.825, 42.525], // Toyako / Date
  [141.005, 42.385], // Muroran
  [141.485, 42.635], // Tomakomai
  [141.635, 42.825], // Chitose
  [141.445, 43.025], // Kitahiroshima / Sapporo Minami
  [141.3545, 43.0618], // Sapporo FDC (JP-SPK)
]

// 5. Direct Tokyo <-> Osaka Tokaido Express Trunk (stitched Tomei + Meishin)
const TOKYO_OSAKA_COORDS: readonly LngLatTuple[] = [
  ...TOMEI_COORDS.slice(0, -1),
  ...MEISHIN_COORDS,
]

export const JAPAN_HIGHWAY_CORRIDORS: readonly HighwayCorridorRoute[] = [
  {
    id: 'HWY-E1-TOMEI',
    name: '东名・新东名高速干线',
    code: 'E1 / E1A',
    fromHubId: 'JP-TYO',
    toHubId: 'JP-NGO',
    distanceKm: 345,
    coordinates: TOMEI_COORDS,
  },
  {
    id: 'HWY-E1-MEISHIN',
    name: '名神・新名神高速干线',
    code: 'E1 / E1A',
    fromHubId: 'JP-NGO',
    toHubId: 'JP-OSA',
    distanceKm: 175,
    coordinates: MEISHIN_COORDS,
  },
  {
    id: 'HWY-E2-SANYO',
    name: '山阳自动车道・关门干线',
    code: 'E2',
    fromHubId: 'JP-OSA',
    toHubId: 'JP-FUK',
    distanceKm: 615,
    coordinates: SANYO_COORDS,
  },
  {
    id: 'HWY-E4-TOHOKU',
    name: '东北高速・青函通道・道央干线',
    code: 'E4 / E5',
    fromHubId: 'JP-TYO',
    toHubId: 'JP-SPK',
    distanceKm: 1120,
    coordinates: TOHOKU_HOKKAIDO_COORDS,
  },
  {
    id: 'HWY-TOKAIDO-DIRECT',
    name: '东海道 CDC 双核直达干线',
    code: 'E1 DIRECT',
    fromHubId: 'JP-TYO',
    toHubId: 'JP-OSA',
    distanceKm: 505,
    coordinates: TOKYO_OSAKA_COORDS,
  },
]

export const JAPAN_URBAN_BRANCHES: readonly UrbanDeliveryBranch[] = [
  // Tokyo Bay feeders (visible at Tokyo Bay 3D City zoom 13.8)
  {
    id: 'URB-TYO-CBD',
    hubId: 'JP-TYO',
    name: '东京湾→彩虹大桥/芝浦/丸之内 CBD 支线',
    destinationName: '东京丸之内 / 涩谷',
    coordinates: [
      [139.7745, 35.6192], // Tokyo Bay CDC (Odaiba / Ariake West)
      [139.7712, 35.6295], // Daiba Ramp
      [139.7632, 35.6365], // Rainbow Bridge
      [139.7545, 35.6438], // Shibaura JCT
      [139.7585, 35.6625], // Shimbashi
      [139.7662, 35.6812], // Tokyo Marunouchi
    ],
  },
  {
    id: 'URB-TYO-TOYOSU',
    hubId: 'JP-TYO',
    name: '东京湾→有明/丰洲/银座临海支线',
    destinationName: '丰洲市场 / 银座商圈',
    coordinates: [
      [139.7745, 35.6192],
      [139.7865, 35.6288], // Ariake JCT
      [139.7918, 35.6415], // Toyosu Market
      [139.7825, 35.6548], // Harumi / Tsukiji
      [139.7675, 35.6712], // Ginza
    ],
  },
  {
    id: 'URB-TYO-YOK',
    hubId: 'JP-TYO',
    name: '东京湾→大井/羽田/横滨临海工业支线',
    destinationName: '横滨港未来 / 京滨工业带',
    coordinates: [
      [139.7745, 35.6192],
      [139.7615, 35.6052], // Oi Wharf
      [139.7492, 35.5715], // Haneda Bayshore
      [139.715, 35.525],
      [139.675, 35.485],
      [139.638, 35.452],
    ],
  },
  // Osaka Bay feeders
  {
    id: 'URB-OSA-CBD',
    hubId: 'JP-OSA',
    name: '大阪南港→梅田/难波支线',
    destinationName: '大阪梅田 / 难波 CBD',
    coordinates: [
      [135.4150, 34.6360],
      [135.458, 34.652],
      [135.498, 34.668],
      [135.498, 34.702],
    ],
  },
  {
    id: 'URB-OSA-KOB',
    hubId: 'JP-OSA',
    name: '大阪南港→神户湾岸支线',
    destinationName: '神户三宫 / 六甲港',
    coordinates: [
      [135.4150, 34.6360],
      [135.388, 34.668],
      [135.302, 34.705],
      [135.1955, 34.6913],
    ],
  },
  // Nagoya Port feeders
  {
    id: 'URB-NGO-TYT',
    hubId: 'JP-NGO',
    name: '名古屋港→丰田汽车制造带支线',
    destinationName: '丰田市制造基地',
    coordinates: [
      [136.8816, 35.0850],
      [136.965, 35.082],
      [137.048, 35.082],
      [137.156, 35.083],
    ],
  },
  {
    id: 'URB-NGO-CBD',
    hubId: 'JP-NGO',
    name: '名古屋港→荣/名站商圈支线',
    destinationName: '名古屋荣 / 名站',
    coordinates: [
      [136.8816, 35.0850],
      [136.885, 35.125],
      [136.892, 35.158],
      [136.906, 35.171],
    ],
  },
  // Fukuoka Hakata feeders
  {
    id: 'URB-FUK-CBD',
    hubId: 'JP-FUK',
    name: '博多港→天神/博多商圈支线',
    destinationName: '福冈天神 / 博多',
    coordinates: [
      [130.4017, 33.6064],
      [130.412, 33.598],
      [130.405, 33.591],
      [130.398, 33.588],
    ],
  },
  {
    id: 'URB-FUK-KKJ',
    hubId: 'JP-FUK',
    name: '博多港→北九州工业港支线',
    destinationName: '北九州工业区',
    coordinates: [
      [130.4017, 33.6064],
      [130.512, 33.722],
      [130.688, 33.812],
      [130.875, 33.883],
    ],
  },
  // Sapporo feeders
  {
    id: 'URB-SPK-PORT',
    hubId: 'JP-SPK',
    name: '札幌 FDC→石狩湾新港集疏支线',
    destinationName: '石狩湾新港物流区',
    coordinates: [
      [141.3545, 43.0618],
      [141.345, 43.105],
      [141.328, 43.152],
      [141.3092, 43.1924],
    ],
  },
  {
    id: 'URB-SPK-CTS',
    hubId: 'JP-SPK',
    name: '札幌 FDC→新千岁临空物流支线',
    destinationName: '新千岁临空工业园',
    coordinates: [
      [141.3545, 43.0618],
      [141.445, 42.992],
      [141.552, 42.905],
      [141.652, 42.821],
    ],
  },
]

export function findHighwayCoordinates(
  fromHubId: string,
  toHubId: string,
): readonly LngLatTuple[] | null {
  for (const hwy of JAPAN_HIGHWAY_CORRIDORS) {
    if (hwy.fromHubId === fromHubId && hwy.toHubId === toHubId) {
      return hwy.coordinates
    }
    if (hwy.fromHubId === toHubId && hwy.toHubId === fromHubId) {
      return hwy.coordinates.slice().reverse()
    }
  }
  return null
}

export interface SampledRoutePose {
  readonly lon: number
  readonly lat: number
  readonly bearingDeg: number
}

function segmentLengthDeg(a: LngLatTuple, b: LngLatTuple): number {
  const cosLat = Math.cos(((a[1] + b[1]) * 0.5 * Math.PI) / 180)
  const dx = (b[0] - a[0]) * cosLat
  const dy = b[1] - a[1]
  return Math.hypot(dx, dy)
}

function computeBearingDeg(a: LngLatTuple, b: LngLatTuple): number {
  const cosLat = Math.cos(((a[1] + b[1]) * 0.5 * Math.PI) / 180)
  const dx = (b[0] - a[0]) * cosLat
  const dy = b[1] - a[1]
  const rad = Math.atan2(dx, dy)
  return ((rad * 180) / Math.PI + 360) % 360
}

/**
 * Samples an exact interpolated position and compass heading along a geographic polyline
 * for progress t in [0, 1].
 */
export function sampleRoutePose(
  coords: readonly LngLatTuple[],
  tInput: number,
): SampledRoutePose {
  const t = Math.max(0, Math.min(1, tInput))
  if (coords.length < 2) {
    const pt = coords[0] ?? [139.7745, 35.6192]
    return { lon: pt[0], lat: pt[1], bearingDeg: 0 }
  }

  let totalLen = 0
  const segLens: number[] = []
  for (let i = 1; i < coords.length; i += 1) {
    const len = segmentLengthDeg(coords[i - 1]!, coords[i]!)
    segLens.push(len)
    totalLen += len
  }
  if (totalLen <= 1e-9) {
    const pt = coords[0]!
    return { lon: pt[0], lat: pt[1], bearingDeg: 0 }
  }

  const targetDist = t * totalLen
  let acc = 0
  for (let i = 0; i < segLens.length; i += 1) {
    const len = segLens[i]!
    if (acc + len >= targetDist || i === segLens.length - 1) {
      const localT = len > 1e-9 ? Math.max(0, Math.min(1, (targetDist - acc) / len)) : 0
      const a = coords[i]!
      const b = coords[i + 1]!
      return {
        lon: a[0] + (b[0] - a[0]) * localT,
        lat: a[1] + (b[1] - a[1]) * localT,
        bearingDeg: computeBearingDeg(a, b),
      }
    }
    acc += len
  }

  const last = coords[coords.length - 1]!
  const prev = coords[coords.length - 2]!
  return { lon: last[0], lat: last[1], bearingDeg: computeBearingDeg(prev, last) }
}

/**
 * Extracts a short trailing polyline segment behind progress t for glowing vehicle wake trails.
 */
export function sliceRouteTrail(
  coords: readonly LngLatTuple[],
  tEnd: number,
  trailLengthFraction: number = 0.08,
): readonly LngLatTuple[] {
  const t0 = Math.max(0, tEnd - trailLengthFraction)
  const steps = 6
  const out: LngLatTuple[] = []
  for (let i = 0; i <= steps; i += 1) {
    const tt = t0 + ((tEnd - t0) * i) / steps
    const pose = sampleRoutePose(coords, tt)
    out.push([pose.lon, pose.lat])
  }
  return out
}
