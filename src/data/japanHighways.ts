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
// Exits Tokyo Bay CDC via Shutoko Bayshore Route B (Tokyo Port Tunnel) -> Oi JCT -> C2 -> Tokyo IC
const TOMEI_COORDS: readonly LngLatTuple[] = [
  [139.7745, 35.6192], // Tokyo Bay CDC (JP-TYO, Aomi)
  [139.7742, 35.6238], // Aomi / Bayshore Route 357 access (on land)
  [139.7705, 35.6215], // Tokyo Port Tunnel East Portal (south edge of Shiokaze Park)
  [139.7643, 35.6178], // Tokyo Port Tunnel Mid-Channel (Bayshore Route B)
  [139.7558, 35.6119], // Tokyo Port Tunnel West Portal (Yashio-Kita south edge)
  [139.7530, 35.6100], // Oi JCT
  [139.7485, 35.6125], // Shutoko C2 Northbound Ramp
  [139.7445, 35.6168], // Higashi-Shinagawa 3-chome
  [139.7410, 35.6202], // Higashi-Shinagawa 2-chome (Yamate Tunnel South)
  [139.7250, 35.6225], // Osaki / Gotanda (C2)
  [139.6350, 35.5910], // Tokyo IC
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
// Exits Tokyo Bay CDC via Bayshore Route B -> Ariake West Canal Bridge -> Ariake JCT -> Tatsumi JCT -> Route 9
const TOHOKU_HOKKAIDO_COORDS: readonly LngLatTuple[] = [
  [139.7745, 35.6192], // Tokyo Bay CDC (JP-TYO, Aomi)
  [139.7765, 35.6242], // Aomi / Bayshore Eastbound
  [139.7845, 35.6282], // Ariake West Canal Bridge (Bayshore Route B)
  [139.7918, 35.6312], // Ariake JCT
  [139.8058, 35.6378], // Shinonome / Bayshore Route B
  [139.8095, 35.6452], // Tatsumi JCT (Shutoko Route 9 Fukagawa)
  [139.8045, 35.6685], // Kiba / Fukagawa
  [139.8120, 35.7280], // Shutoko Central Loop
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
  // Tokyo Bay feeders (aligned to real Rainbow Bridge, Ariake/Toyosu bridges & Tokyo Port Tunnel for Tokyo Bay 3D)
  {
    id: 'URB-TYO-CBD',
    hubId: 'JP-TYO',
    name: '东京湾→彩虹大桥/芝浦/丸之内 CBD 支线',
    destinationName: '东京丸之内 / 涩谷',
    coordinates: [
      [139.7745, 35.6192], // Tokyo Bay CDC (Aomi / Higashi-Yashio)
      [139.7738, 35.6238], // Aomi / Bayshore Ramp (land)
      [139.7755, 35.6288], // Odaiba Land Deck
      [139.7718, 35.6326], // Daiba Bridge Approach
      [139.7632, 35.6366], // Rainbow Bridge Main Span
      [139.7564, 35.6387], // Rainbow Bridge West Pier
      [139.7536, 35.6416], // Shibaura Spiral Loop
      [139.7548, 35.6475], // Shibaura JCT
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
      [139.7745, 35.6192], // Tokyo Bay CDC (Aomi)
      [139.7765, 35.6242], // Aomi / Route 357 Eastbound (land)
      [139.7845, 35.6282], // Ariake West Canal Bridge
      [139.7892, 35.6312], // Ariake JCT / Tennis Park (land)
      [139.7892, 35.6400], // Ariake Kita Bridge
      [139.7855, 35.6455], // Toyosu Market (land)
      [139.7785, 35.6505], // Toyosu Ohashi Bridge
      [139.7755, 35.6545], // Harumi (land)
      [139.7702, 35.6602], // Tsukiji Ohashi Bridge
      [139.7675, 35.6712], // Ginza
    ],
  },
  {
    id: 'URB-TYO-YOK',
    hubId: 'JP-TYO',
    name: '东京湾→大井/羽田/横滨临海工业支线',
    destinationName: '横滨港未来 / 京滨工业带',
    coordinates: [
      [139.7745, 35.6192], // Tokyo Bay CDC (Aomi)
      [139.7742, 35.6238], // Aomi / Bayshore Route B access (on land)
      [139.7705, 35.6215], // Tokyo Port Tunnel East Portal (south edge of Shiokaze Park)
      [139.7643, 35.6178], // Tokyo Port Tunnel Mid-Channel (Bayshore Route B)
      [139.7558, 35.6119], // Tokyo Port Tunnel West Portal (Yashio-Kita south edge)
      [139.7530, 35.6100], // Oi JCT
      [139.7505, 35.6050], // Bayshore Route B Southbound
      [139.7495, 35.5960], // Oi Wharf (Bayshore Route B)
      [139.7545, 35.5685], // Haneda Bayshore
      [139.7260, 35.5260], // Kawasaki Bayshore
      [139.6790, 35.4685], // Daikoku / Bay Bridge Approach
      [139.6380, 35.4520], // Yokohama Minato Mirai
    ],
  },
  // Osaka Bay feeders (aligned via Nanko Bridge & Hanshin Route 5 Bayshore)
  {
    id: 'URB-OSA-CBD',
    hubId: 'JP-OSA',
    name: '大阪南港→梅田/难波支线',
    destinationName: '大阪梅田 / 难波 CBD',
    coordinates: [
      [135.4150, 34.6360], // Osaka Bay CDC (Nanko)
      [135.4380, 34.6320], // Nanko Bridge
      [135.4680, 34.6380], // Suminoe
      [135.4980, 34.6680], // Namba
      [135.4980, 34.7020], // Umeda
    ],
  },
  {
    id: 'URB-OSA-KOB',
    hubId: 'JP-OSA',
    name: '大阪南港→神户湾岸支线',
    destinationName: '神户三宫 / 六甲港',
    coordinates: [
      [135.4150, 34.6360], // Osaka Bay CDC (Nanko)
      [135.4080, 34.6580], // Yumeshima / Konohana Tunnel
      [135.3980, 34.6820], // Hanshin Route 5 Bayshore
      [135.3520, 34.7050], // Amagasaki Bayshore
      [135.2850, 34.7080], // Ashiya / Higashinada
      [135.1955, 34.6913], // Kobe Sannomiya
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

const HIGHWAY_COORDS_BY_PAIR = new Map<string, readonly LngLatTuple[]>()

for (const hwy of JAPAN_HIGHWAY_CORRIDORS) {
  HIGHWAY_COORDS_BY_PAIR.set(`${hwy.fromHubId}->${hwy.toHubId}`, hwy.coordinates)
  HIGHWAY_COORDS_BY_PAIR.set(`${hwy.toHubId}->${hwy.fromHubId}`, hwy.coordinates.slice().reverse())
}

export function findHighwayCoordinates(
  fromHubId: string,
  toHubId: string,
): readonly LngLatTuple[] | null {
  return HIGHWAY_COORDS_BY_PAIR.get(`${fromHubId}->${toHubId}`) ?? null
}

export interface SampledRoutePose {
  readonly lon: number
  readonly lat: number
  readonly bearingDeg: number
}

export interface PrecomputedPolyline {
  readonly coordinates: readonly LngLatTuple[]
  readonly cumulativeLengths: Float64Array
  readonly segmentLengths: Float64Array
  readonly segmentBearings: Float64Array
  readonly totalLength: number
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

const POLYLINE_CACHE = new WeakMap<readonly LngLatTuple[], PrecomputedPolyline>()

function buildPrecomputedPolyline(coords: readonly LngLatTuple[]): PrecomputedPolyline {
  const count = coords.length
  const segCount = Math.max(0, count - 1)
  const cumulativeLengths = new Float64Array(count)
  const segmentLengths = new Float64Array(segCount)
  const segmentBearings = new Float64Array(segCount)

  let totalLength = 0
  for (let i = 0; i < segCount; i += 1) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const len = segmentLengthDeg(a, b)
    segmentLengths[i] = len
    segmentBearings[i] = computeBearingDeg(a, b)
    totalLength += len
    cumulativeLengths[i + 1] = totalLength
  }

  return {
    coordinates: coords,
    cumulativeLengths,
    segmentLengths,
    segmentBearings,
    totalLength,
  }
}

export function getPrecomputedPolyline(coords: readonly LngLatTuple[]): PrecomputedPolyline {
  let cached = POLYLINE_CACHE.get(coords)
  if (!cached) {
    cached = buildPrecomputedPolyline(coords)
    POLYLINE_CACHE.set(coords, cached)
  }
  return cached
}

// Eagerly populate WeakMap cache for all built-in corridors (both directions) & urban branches
for (const coords of HIGHWAY_COORDS_BY_PAIR.values()) {
  getPrecomputedPolyline(coords)
}
for (const branch of JAPAN_URBAN_BRANCHES) {
  getPrecomputedPolyline(branch.coordinates)
}

function findSegmentIndex(cumulativeLengths: Float64Array, targetDist: number): number {
  const segCount = cumulativeLengths.length - 1
  if (segCount <= 1) {
    return 0
  }
  let lo = 0
  let hi = segCount - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cumulativeLengths[mid + 1]! < targetDist) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

/**
 * Samples an exact interpolated position and compass heading along a geographic polyline
 * for progress t in [0, 1] using O(log N) binary search over precomputed cumulative arc lengths
 * with zero per-frame trig or segment array allocations.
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

  const poly = getPrecomputedPolyline(coords)
  if (poly.totalLength <= 1e-9) {
    const pt = coords[0]!
    return { lon: pt[0], lat: pt[1], bearingDeg: 0 }
  }

  const targetDist = t * poly.totalLength
  const segIdx = findSegmentIndex(poly.cumulativeLengths, targetDist)
  const segLen = poly.segmentLengths[segIdx]!
  const segStartDist = poly.cumulativeLengths[segIdx]!
  const localT = segLen > 1e-9 ? Math.max(0, Math.min(1, (targetDist - segStartDist) / segLen)) : 0

  const a = coords[segIdx]!
  const b = coords[segIdx + 1]!
  return {
    lon: a[0] + (b[0] - a[0]) * localT,
    lat: a[1] + (b[1] - a[1]) * localT,
    bearingDeg: poly.segmentBearings[segIdx]!,
  }
}

/**
 * Extracts an exact curve-hugging trailing polyline slice behind progress t
 * using precomputed cumulative lengths (zero trig, emits exact intermediate vertices
 * so wakes and corridor flow pulses hug every expressway curve accurately).
 */
export function sliceRouteTrail(
  coords: readonly LngLatTuple[],
  tEnd: number,
  trailLengthFraction: number = 0.08,
): [number, number][] {
  if (coords.length < 2) {
    const pt = coords[0] ?? [139.7745, 35.6192]
    return [
      [pt[0], pt[1]],
      [pt[0], pt[1]],
    ]
  }

  const poly = getPrecomputedPolyline(coords)
  if (poly.totalLength <= 1e-9) {
    const pt = coords[0]!
    return [
      [pt[0], pt[1]],
      [pt[0], pt[1]],
    ]
  }

  const clampedEnd = Math.max(0, Math.min(1, tEnd))
  const clampedStart = Math.max(0, clampedEnd - Math.max(0, trailLengthFraction))
  const startDist = clampedStart * poly.totalLength
  const endDist = clampedEnd * poly.totalLength

  const startIdx = findSegmentIndex(poly.cumulativeLengths, startDist)
  const endIdx = findSegmentIndex(poly.cumulativeLengths, endDist)

  const startSegLen = poly.segmentLengths[startIdx]!
  const startLocalT =
    startSegLen > 1e-9
      ? Math.max(0, Math.min(1, (startDist - poly.cumulativeLengths[startIdx]!) / startSegLen))
      : 0
  const sa = coords[startIdx]!
  const sb = coords[startIdx + 1]!
  const startPt: [number, number] = [
    sa[0] + (sb[0] - sa[0]) * startLocalT,
    sa[1] + (sb[1] - sa[1]) * startLocalT,
  ]

  const endSegLen = poly.segmentLengths[endIdx]!
  const endLocalT =
    endSegLen > 1e-9
      ? Math.max(0, Math.min(1, (endDist - poly.cumulativeLengths[endIdx]!) / endSegLen))
      : 0
  const ea = coords[endIdx]!
  const eb = coords[endIdx + 1]!
  const endPt: [number, number] = [
    ea[0] + (eb[0] - ea[0]) * endLocalT,
    ea[1] + (eb[1] - ea[1]) * endLocalT,
  ]

  const out: [number, number][] = [startPt]
  for (let v = startIdx + 1; v <= endIdx; v += 1) {
    const pt = coords[v]!
    out.push([pt[0], pt[1]])
  }
  out.push(endPt)
  return out
}
