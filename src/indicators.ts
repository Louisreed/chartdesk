// Chart layers fed by the market-context store: volume profile, liquidations and
// order book walls on the price chart, plus positioning and sentiment panels below it.
import { registerIndicator } from 'klinecharts'
import type { Chart, IndicatorTemplate, KLineData } from 'klinecharts'
import type { Bar } from './api'
import { MarketContext, type Point } from './context'
import { DOWN, UP, withAlpha } from './overlays'
import { volumeProfile } from './structure'

let ctx: MarketContext | null = null
let periodMs = () => 86_400_000

export function bindContext(store: MarketContext, period: () => number): void {
  ctx = store
  periodMs = period
}

const fmtUsd = (v: number): string => {
  const a = Math.abs(v)
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`
  if (a >= 1e3) return `$${(v / 1e3).toFixed(0)}K`
  return `$${v.toFixed(0)}`
}

// ------------------------------ panel indicators ------------------------------

type Row = Record<string, number | null>

/** Map a time series onto the chart's bars, limited to where the series has data. */
function align(list: KLineData[], points: Point[] | undefined, pick: (v: number) => number, extendMs = 0): Row[] {
  const step = periodMs()
  const last = points?.[points.length - 1]?.t ?? -Infinity
  return list.map(bar => {
    const t = bar.timestamp + step - 1
    if (!points || t < points[0]?.t || bar.timestamp > last + Math.max(step, extendMs)) return { v: null }
    const v = MarketContext.at(points, t)
    return { v: v === null ? null : pick(v) }
  })
}

const signColor = (up: string, down: string) => ({ data }: { data: { current: Row | null } }) => {
  const v = data.current?.v
  return { color: typeof v === 'number' && v < 0 ? down : up }
}

const PANELS: Array<IndicatorTemplate<Row>> = [
  {
    name: 'CD_FUNDING',
    shortName: 'Funding % per 8h',
    precision: 4,
    figures: [{ key: 'v', title: 'Rate: ', type: 'bar', baseValue: 0, styles: signColor(withAlpha(UP, 0.75), withAlpha(DOWN, 0.75)) as never }],
    calc: list => {
      const d = ctx?.derivs
      const rows = align(list, d?.funding, v => v * 100, 8 * 3_600_000)
      // The live, not yet settled rate belongs on the newest bar.
      if (d?.liveFunding != null && rows.length > 0) rows[rows.length - 1] = { v: d.liveFunding * 100 }
      return rows
    }
  },
  {
    name: 'CD_OI',
    shortName: 'Open interest',
    precision: 0,
    shouldFormatBigNumber: true,
    figures: [{ key: 'v', title: 'Open bets: ', type: 'line' }],
    styles: { lines: [{ color: '#5b8def', size: 2 }] },
    calc: list => align(list, ctx?.derivs?.openInterest, v => v)
  },
  {
    name: 'CD_LS',
    shortName: 'Accounts betting up %',
    precision: 1,
    figures: [{ key: 'v', title: 'Long: ', type: 'line' }],
    styles: { lines: [{ color: '#a371f7', size: 2 }] },
    calc: list => align(list, ctx?.derivs?.longShare, v => v * 100)
  },
  {
    name: 'CD_TAKER',
    shortName: 'Aggressive buying vs selling %',
    precision: 1,
    figures: [{ key: 'v', title: 'Net: ', type: 'bar', baseValue: 0, styles: signColor(withAlpha(UP, 0.7), withAlpha(DOWN, 0.7)) as never }],
    calc: list => align(list, ctx?.derivs?.takerRatio, v => (v - 1) * 100)
  },
  {
    name: 'CD_FNG',
    shortName: 'Fear & Greed',
    precision: 0,
    minValue: 0,
    maxValue: 100,
    figures: [{ key: 'v', title: 'Mood: ', type: 'line' }],
    styles: { lines: [{ color: '#f5a524', size: 2 }] },
    calc: list => align(list, ctx?.fearGreed?.points, v => v, 2 * 86_400_000)
  }
]

// ------------------------------ price-chart layers ------------------------------

const blank = (list: KLineData[]) => list.map(() => ({}))

const LAYERS: Array<IndicatorTemplate<Row>> = [
  {
    name: 'CD_VP',
    shortName: 'Volume profile',
    series: 'price',
    figures: [],
    calc: blank,
    draw: ({ ctx: g, chart, bounding, yAxis }) => {
      const list = chart.getDataList() as unknown as Bar[]
      const range = chart.getVisibleRange()
      const profile = volumeProfile(list.slice(Math.max(0, range.from), range.to), 60)
      if (!profile || !yAxis) return true
      const max = Math.max(...profile.bins.map(b => b.volume))
      const width = bounding.width * 0.2
      for (const bin of profile.bins) {
        const y1 = yAxis.convertToPixel(bin.high)
        const y2 = yAxis.convertToPixel(bin.low)
        const h = Math.max(1, Math.abs(y2 - y1) - 1)
        const w = (bin.volume / max) * width
        const inValue = bin.high > profile.valueLow && bin.low < profile.valueHigh
        const alpha = inValue ? 0.32 : 0.16
        const upW = bin.volume > 0 ? (bin.upVolume / bin.volume) * w : 0
        g.fillStyle = withAlpha(UP, alpha)
        g.fillRect(0, Math.min(y1, y2), upW, h)
        g.fillStyle = withAlpha(DOWN, alpha)
        g.fillRect(upW, Math.min(y1, y2), w - upW, h)
      }
      const y = yAxis.convertToPixel(profile.poc)
      g.strokeStyle = withAlpha('#f5a524', 0.8)
      g.setLineDash([2, 3])
      g.beginPath()
      g.moveTo(0, y)
      g.lineTo(bounding.width, y)
      g.stroke()
      g.setLineDash([])
      g.fillStyle = withAlpha('#f5a524', 0.95)
      g.font = '10px Inter, -apple-system, system-ui, sans-serif'
      g.fillText('Busiest price', 4, y - 4)
      return true
    }
  },
  {
    name: 'CD_LIQ',
    shortName: 'Liquidations',
    series: 'price',
    figures: [],
    calc: blank,
    draw: ({ ctx: g, chart, xAxis, yAxis }) => {
      const liqs = ctx?.liquidations ?? []
      if (liqs.length === 0 || !yAxis) return true
      const list = chart.getDataList()
      const range = chart.getVisibleRange()
      const step = periodMs()
      const totals: Array<{ i: number; long: number; short: number }> = []
      let k = lowerBound(liqs, list[Math.max(0, range.from)]?.timestamp ?? 0)
      for (let i = Math.max(0, range.from); i < Math.min(list.length, range.to); i++) {
        const start = list[i].timestamp
        const end = list[i + 1]?.timestamp ?? start + step
        let long = 0
        let short = 0
        while (k < liqs.length && liqs[k].t < end) {
          if (liqs[k].t >= start) {
            if (liqs[k].side === 'long') long += liqs[k].usd
            else short += liqs[k].usd
          }
          k++
        }
        if (long > 0 || short > 0) totals.push({ i, long, short })
      }
      if (totals.length === 0) return true
      const max = Math.max(...totals.map(t => Math.max(t.long, t.short)))
      g.font = '10px Inter, -apple-system, system-ui, sans-serif'
      g.textAlign = 'center'
      for (const t of totals) {
        const x = xAxis.convertToPixel(t.i)
        const bar = list[t.i]
        const bubble = (usd: number, y: number, color: string, below: boolean) => {
          const r = 2.5 + 11 * Math.sqrt(usd / max)
          const cy = below ? y + r + 4 : y - r - 4
          g.fillStyle = withAlpha(color, 0.45)
          g.strokeStyle = color
          g.beginPath()
          g.arc(x, cy, r, 0, Math.PI * 2)
          g.fill()
          g.stroke()
          if (r > 9) {
            g.fillStyle = color
            g.fillText(fmtUsd(usd), x, below ? cy + r + 11 : cy - r - 3)
          }
        }
        // Forced selling of long bets sits under the candle; forced buying of shorts above it.
        if (t.long > 0) bubble(t.long, yAxis.convertToPixel(bar.low), DOWN, true)
        if (t.short > 0) bubble(t.short, yAxis.convertToPixel(bar.high), UP, false)
      }
      return true
    }
  },
  {
    name: 'CD_DEPTH',
    shortName: 'Order book walls',
    series: 'price',
    figures: [],
    calc: blank,
    draw: ({ ctx: g, bounding, yAxis }) => {
      const depth = ctx?.depth
      if (!depth || !yAxis) return true
      const band = 4
      const bands = new Map<number, { bid: number; ask: number }>()
      const add = (levels: Array<[number, number]>, side: 'bid' | 'ask') => {
        for (const [price, qty] of levels) {
          const y = yAxis.convertToPixel(price)
          if (y < 0 || y > bounding.height) continue
          const key = Math.floor(y / band)
          const cell = bands.get(key) ?? { bid: 0, ask: 0 }
          cell[side] += price * qty
          bands.set(key, cell)
        }
      }
      add(depth.bids, 'bid')
      add(depth.asks, 'ask')
      if (bands.size === 0) return true
      const max = Math.max(...[...bands.values()].map(c => Math.max(c.bid, c.ask)))
      const width = 110
      let topBid = { key: 0, usd: 0 }
      let topAsk = { key: 0, usd: 0 }
      for (const [key, cell] of bands) {
        const y = key * band
        if (cell.bid > 0) {
          const w = (cell.bid / max) * width
          g.fillStyle = withAlpha(UP, 0.55)
          g.fillRect(bounding.width - w, y, w, band - 1)
          if (cell.bid > topBid.usd) topBid = { key, usd: cell.bid }
        }
        if (cell.ask > 0) {
          const w = (cell.ask / max) * width
          g.fillStyle = withAlpha(DOWN, 0.55)
          g.fillRect(bounding.width - w, y, w, band - 1)
          if (cell.ask > topAsk.usd) topAsk = { key, usd: cell.ask }
        }
      }
      g.font = '10px Inter, -apple-system, system-ui, sans-serif'
      g.textAlign = 'right'
      for (const [wall, color, word] of [[topBid, UP, 'buy'], [topAsk, DOWN, 'sell']] as const) {
        if (wall.usd <= 0) continue
        g.fillStyle = color
        // Sell label sits above its wall and buy label below, so they never overprint.
        const y = word === 'sell' ? wall.key * band - 3 : wall.key * band + band + 11
        g.fillText(`Biggest ${word} wall ${fmtUsd(wall.usd)}`, bounding.width - width - 6, y)
      }
      return true
    }
  }
]

function lowerBound(items: Array<{ t: number }>, t: number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (items[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

export const CONTEXT_INDICATORS: Array<{ name: string; label: string; main: boolean; cryptoOnly: boolean; feeds: Array<'derivs' | 'depth' | 'liquidations'> }> = [
  { name: 'CD_VP', label: 'Volume profile', main: true, cryptoOnly: false, feeds: [] },
  { name: 'CD_LIQ', label: 'Liquidations', main: true, cryptoOnly: true, feeds: ['liquidations'] },
  { name: 'CD_DEPTH', label: 'Order book walls', main: true, cryptoOnly: true, feeds: ['depth'] },
  { name: 'CD_FUNDING', label: 'Funding rate', main: false, cryptoOnly: true, feeds: ['derivs'] },
  { name: 'CD_OI', label: 'Open interest', main: false, cryptoOnly: true, feeds: ['derivs'] },
  { name: 'CD_LS', label: 'Long / short accounts', main: false, cryptoOnly: true, feeds: ['derivs'] },
  { name: 'CD_TAKER', label: 'Aggressive buying vs selling', main: false, cryptoOnly: true, feeds: ['derivs'] },
  { name: 'CD_FNG', label: 'Fear & Greed index', main: false, cryptoOnly: true, feeds: [] }
]

const TEMPLATES = new Map([...PANELS, ...LAYERS].map(t => [t.name, t]))

let registered = false
export function registerContextIndicators(): void {
  if (registered) return
  registered = true
  for (const t of TEMPLATES.values()) registerIndicator(t)
}

/** New data arrived: recalculate panels and redraw layers that are on screen. */
export function refreshContextIndicators(chart: Chart): void {
  for (const ind of chart.getIndicators()) {
    const t = TEMPLATES.get(ind.name)
    if (!t) continue
    if (t.draw) chart.overrideIndicator({ name: ind.name, extendData: Date.now() })
    else chart.overrideIndicator({ name: ind.name, calc: (list, i) => t.calc(list, i as never) as never })
  }
}

export { fmtUsd }
