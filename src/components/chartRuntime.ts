/**
 * Tree-shaken ECharts core runtime shared by analytical HUD components.
 * Ensures ECharts + ZRender stay isolated in the dedicated `echarts` chunk
 * with minimal production footprint.
 */

import * as echarts from 'echarts/core'
import { BarChart, HeatmapChart, LineChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

let registered = false

export function getEChartsCore(): typeof echarts {
  if (!registered) {
    echarts.use([
      BarChart,
      LineChart,
      HeatmapChart,
      GridComponent,
      LegendComponent,
      TooltipComponent,
      VisualMapComponent,
      CanvasRenderer,
    ])
    registered = true
  }
  return echarts
}
