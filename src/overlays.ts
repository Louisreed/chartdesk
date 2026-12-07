// Custom drawing tools registered on top of the chart library's overlay system.
import { registerOverlay, utils } from 'klinecharts'
import type { Coordinate, DeepPartial, LineType, Overlay, OverlayFigure, OverlayStyle, OverlayTemplate, Chart } from 'klinecharts'

export type Dash = 'solid' | 'dashed' | 'dotted'

export interface DrawingProps {
  color: string
  size: number
  dash: Dash
  /** fill opacity for shapes, 0..1 */
  fill: number
  textSize: number
}

export interface ExtendData {
  text?: string
  /** colour for the app-generated outlook overlays */
  color?: string
}

export const DEFAULT_PROPS: DrawingProps = { color: '#f5a524', size: 2, dash: 'solid', fill: 0.14, textSize: 14 }

export const UP = '#2fbf8f'
export const DOWN = '#e5534b'

export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color)
  if (!m) return color
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

export function buildStyles(p: DrawingProps, textSize = 12): DeepPartial<OverlayStyle> {
  const style: LineType = p.dash === 'solid' ? 'solid' : 'dashed'
  const dashedValue = p.dash === 'dotted' ? [1.5, 4] : [7, 5]
  const shape = {
    style: 'stroke_fill' as const,
    color: withAlpha(p.color, p.fill),
    borderColor: p.color,
    borderSize: p.size,
    borderStyle: style,
    borderDashedValue: dashedValue
  }
  return {
    line: { color: p.color, size: p.size, style, dashedValue },
    arc: { color: p.color, size: p.size, style, dashedValue },
    polygon: shape,
    rect: shape,
    circle: shape,
    // Used as-is for the price/time tags the chart puts on the axes while a drawing is active.
    text: {
      style: 'fill',
      color: '#10131a',
      size: textSize,
      weight: 500,
      family: 'Inter, -apple-system, system-ui, sans-serif',
      backgroundColor: p.color,
      borderSize: 0,
      borderRadius: 3,
      paddingLeft: 4, paddingRight: 4, paddingTop: 3, paddingBottom: 3
    },
    point: {
      color: p.color,
      borderColor: withAlpha(p.color, 0.3),
      borderSize: 1,
      radius: 4,
      activeColor: p.color,
      activeBorderColor: withAlpha(p.color, 0.35),
      activeBorderSize: 4,
      activeRadius: 5
    }
  }
}

// ------------------------------- helpers -------------------------------

function lineColor(overlay: Pick<Overlay, 'styles'>): string {
  return (overlay.styles?.line?.color as string | undefined) ?? DEFAULT_PROPS.color
}

function precisionOf(chart: Chart): number {
  return chart.getSymbol()?.pricePrecision ?? 2
}

function fmt(chart: Chart, value: number): string {
  return utils.formatThousands(value.toFixed(precisionOf(chart)), ',')
}

function pct(from: number, to: number): string {
  if (!from) return ''
  const v = ((to - from) / Math.abs(from)) * 100
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
}

function duration(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

const label = (color: string, background: string) => ({
  style: 'fill',
  color,
  backgroundColor: background,
  borderRadius: 3,
  paddingLeft: 5, paddingRight: 5, paddingTop: 3, paddingBottom: 3
})

/** Plain coloured text drawn on the chart itself. */
const inkOf = (overlay: Pick<Overlay, 'styles'>) => ({ color: lineColor(overlay), backgroundColor: 'transparent' })

type Template = OverlayTemplate<ExtendData>

// ------------------------------- shapes -------------------------------

const rect: Template = {
  name: 'cdRect',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates: c }) => {
    if (c.length < 2) return []
    return [{
      type: 'polygon',
      attrs: { coordinates: [c[0], { x: c[1].x, y: c[0].y }, c[1], { x: c[0].x, y: c[1].y }] }
    }]
  }
}

const circle: Template = {
  name: 'cdCircle',
  totalStep: 3,
  needDefaultPointFigure: true,
  createPointFigures: ({ coordinates: c }) => {
    if (c.length < 2) return []
    const r = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y)
    return [{ type: 'circle', attrs: { x: c[0].x, y: c[0].y, r } }]
  }
}

const triangle: Template = {
  name: 'cdTriangle',
  totalStep: 4,
  needDefaultPointFigure: true,
  createPointFigures: ({ coordinates: c }) => {
    if (c.length < 2) return []
    if (c.length === 2) return [{ type: 'line', attrs: { coordinates: c } }]
    return [{ type: 'polygon', attrs: { coordinates: c } }]
  }
}

const arrow: Template = {
  name: 'cdArrow',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates: c, overlay }) => {
    if (c.length < 2) return []
    const [a, b] = c
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const size = 8 + ((overlay.styles?.line?.size as number | undefined) ?? 2) * 2
    const wing = (offset: number): Coordinate => ({
      x: b.x - size * Math.cos(angle + offset),
      y: b.y - size * Math.sin(angle + offset)
    })
    const color = lineColor(overlay)
    return [
      { type: 'line', attrs: { coordinates: [a, b] } },
      {
        type: 'polygon',
        attrs: { coordinates: [b, wing(0.42), wing(-0.42)] },
        styles: { style: 'fill', color, borderStyle: 'solid' },
        ignoreEvent: true
      }
    ]
  }
}

const channel: Template = {
  name: 'cdChannel',
  totalStep: 4,
  needDefaultPointFigure: true,
  createPointFigures: ({ coordinates: c, overlay }) => {
    if (c.length < 2) return []
    const [a, b] = c
    const figures: OverlayFigure[] = [{ type: 'line', attrs: { coordinates: [a, b] } }]
    if (c.length > 2) {
      const onLine = b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c[2].x - a.x)) / (b.x - a.x)
      const dy = c[2].y - onLine
      const a2 = { x: a.x, y: a.y + dy }
      const b2 = { x: b.x, y: b.y + dy }
      figures.unshift({
        type: 'polygon',
        attrs: { coordinates: [a, b, b2, a2] },
        styles: { style: 'fill', color: withAlpha(lineColor(overlay), 0.1) },
        ignoreEvent: true
      })
      figures.push({ type: 'line', attrs: { coordinates: [a2, b2] } })
      figures.push({
        type: 'line',
        attrs: { coordinates: [{ x: a.x, y: a.y + dy / 2 }, { x: b.x, y: b.y + dy / 2 }] },
        styles: { style: 'dashed', dashedValue: [4, 4], size: 1 },
        ignoreEvent: true
      })
    }
    return figures
  }
}

// ---------------------------- horizontal level ----------------------------

const hLine: Template = {
  name: 'cdHLine',
  totalStep: 2,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates: c, bounding, overlay }) => {
    if (c.length < 1) return []
    const figures: OverlayFigure[] = [
      { type: 'line', attrs: { coordinates: [{ x: 0, y: c[0].y }, { x: bounding.width, y: c[0].y }] } }
    ]
    const text = overlay.extendData?.text
    if (text) {
      figures.push({
        type: 'text',
        attrs: { x: bounding.width - 6, y: c[0].y - 3, text: text.split('\n')[0], align: 'right', baseline: 'bottom' },
        styles: inkOf(overlay),
        ignoreEvent: true
      })
    }
    return figures
  },
  createYAxisFigures: ({ chart, coordinates: c, overlay, bounding, yAxis }) => {
    const value = overlay.points[0]?.value
    if (c.length < 1 || typeof value !== 'number') return []
    const fromZero = yAxis?.isFromZero() ?? false
    return [{
      type: 'text',
      attrs: {
        x: fromZero ? 0 : bounding.width,
        y: c[0].y,
        text: fmt(chart, value),
        align: fromZero ? 'left' : 'right',
        baseline: 'middle'
      },
      styles: label('#10131a', lineColor(overlay))
    }]
  }
}

// ------------------------------ fibonacci ------------------------------

const FIB_LEVELS: Array<[number, string]> = [
  [0, '#8b93a7'], [0.236, '#e5534b'], [0.382, '#f5a524'], [0.5, '#2fbf8f'],
  [0.618, '#3ba7c4'], [0.786, '#5b8def'], [1, '#8b93a7'], [1.272, '#a371f7'], [1.618, '#d264b6']
]

const fib: Template = {
  name: 'cdFib',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ chart, coordinates: c, overlay }) => {
    const p = overlay.points
    if (c.length < 2 || typeof p[0]?.value !== 'number' || typeof p[1]?.value !== 'number') return []
    const left = Math.min(c[0].x, c[1].x)
    const right = Math.max(c[0].x, c[1].x, left + 90)
    const figures: OverlayFigure[] = []
    // Level 0 sits on the second point, level 1 on the first.
    const yAt = (level: number) => c[1].y + (c[0].y - c[1].y) * level
    const valueAt = (level: number) => p[1].value! + (p[0].value! - p[1].value!) * level
    for (let i = 0; i < FIB_LEVELS.length; i++) {
      const [level, color] = FIB_LEVELS[i]
      const y = yAt(level)
      if (i > 0) {
        const prevY = yAt(FIB_LEVELS[i - 1][0])
        figures.push({
          type: 'polygon',
          attrs: { coordinates: [{ x: left, y: prevY }, { x: right, y: prevY }, { x: right, y }, { x: left, y }] },
          styles: { style: 'fill', color: withAlpha(color, 0.07) },
          ignoreEvent: true
        })
      }
      figures.push({
        type: 'line',
        attrs: { coordinates: [{ x: left, y }, { x: right, y }] },
        styles: { color, style: 'solid', size: 1 }
      })
      figures.push({
        type: 'text',
        attrs: { x: left + 2, y: y - 1, text: `${level} (${fmt(chart, valueAt(level))})`, baseline: 'bottom' },
        styles: { color, size: 11, backgroundColor: 'transparent' },
        ignoreEvent: true
      })
    }
    figures.push({
      type: 'line',
      attrs: { coordinates: [c[0], c[1]] },
      styles: { style: 'dashed', dashedValue: [4, 4], size: 1 },
      ignoreEvent: true
    })
    return figures
  }
}

// -------------------------------- text --------------------------------

const text: Template = {
  name: 'cdText',
  totalStep: 2,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates: c, overlay }) => {
    if (c.length < 1) return []
    const size = (overlay.styles?.text?.size as number | undefined) ?? 14
    const lines = (overlay.extendData?.text || 'Text').split('\n')
    const lineHeight = size + 6
    return lines.map((line, i) => ({
      type: 'text',
      attrs: { x: c[0].x + 8, y: c[0].y - lineHeight / 2 + i * lineHeight, text: line || ' ', baseline: 'top' },
      styles: inkOf(overlay)
    }))
  }
}

// ------------------------------- measure -------------------------------

const measure: Template = {
  name: 'cdMeasure',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ chart, coordinates: c, overlay }) => {
    const p = overlay.points
    if (c.length < 2 || typeof p[0]?.value !== 'number' || typeof p[1]?.value !== 'number') return []
    const up = p[1].value >= p[0].value
    const color = up ? UP : DOWN
    const diff = p[1].value - p[0].value
    const bars = Math.round((c[1].x - c[0].x) / (chart.getBarSpace().bar || 1))
    const parts = [`${diff >= 0 ? '+' : ''}${fmt(chart, diff)} (${pct(p[0].value, p[1].value)})`, `${bars} bars`]
    if (typeof p[0].timestamp === 'number' && typeof p[1].timestamp === 'number' && p[0].timestamp !== p[1].timestamp) {
      parts.push(duration(p[1].timestamp - p[0].timestamp))
    }
    const midX = (c[0].x + c[1].x) / 2
    const midY = (c[0].y + c[1].y) / 2
    return [
      {
        type: 'polygon',
        attrs: { coordinates: [c[0], { x: c[1].x, y: c[0].y }, c[1], { x: c[0].x, y: c[1].y }] },
        styles: { style: 'fill', color: withAlpha(color, 0.14) }
      },
      {
        type: 'line',
        attrs: [
          { coordinates: [{ x: midX, y: c[0].y }, { x: midX, y: c[1].y }] },
          { coordinates: [{ x: c[0].x, y: midY }, { x: c[1].x, y: midY }] }
        ],
        styles: { color, size: 1, style: 'solid' },
        ignoreEvent: true
      },
      {
        type: 'text',
        attrs: {
          x: midX,
          y: up ? Math.min(c[0].y, c[1].y) - 6 : Math.max(c[0].y, c[1].y) + 6,
          text: parts.join('  ·  '),
          align: 'center',
          baseline: up ? 'bottom' : 'top'
        },
        styles: label('#ffffff', color),
        ignoreEvent: true
      }
    ]
  }
}

// ------------------------- long / short position -------------------------

/** Points: entry (left edge), target (right edge + target price), stop (price only). */
const position: Template = {
  name: 'cdPosition',
  totalStep: 4,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: true,
  performEventMoveForDrawing: ({ points, performPointIndex }) => pinStop(points, performPointIndex),
  performEventPressedMove: ({ points, performPointIndex }) => pinStop(points, performPointIndex),
  createPointFigures: ({ chart, coordinates: c, overlay }) => {
    const p = overlay.points
    if (c.length < 2 || typeof p[0]?.value !== 'number' || typeof p[1]?.value !== 'number') return []
    const left = Math.min(c[0].x, c[1].x)
    const right = Math.max(c[0].x, c[1].x)
    const box = (y1: number, y2: number) => ({
      coordinates: [{ x: left, y: y1 }, { x: right, y: y1 }, { x: right, y: y2 }, { x: left, y: y2 }]
    })
    const entry = p[0].value
    const target = p[1].value
    const isLong = target >= entry
    const figures: OverlayFigure[] = [
      { type: 'polygon', attrs: box(c[0].y, c[1].y), styles: { style: 'fill', color: withAlpha(UP, 0.18) } },
      {
        type: 'text',
        attrs: {
          x: (left + right) / 2, y: c[1].y + (isLong ? -4 : 4),
          text: `Target ${fmt(chart, target)}  (${pct(entry, target)})`,
          align: 'center', baseline: isLong ? 'bottom' : 'top'
        },
        styles: label('#ffffff', UP),
        ignoreEvent: true
      }
    ]
    let summary = isLong ? 'Long' : 'Short'
    if (c.length > 2 && typeof p[2]?.value === 'number') {
      const stop = p[2].value
      figures.push({ type: 'polygon', attrs: box(c[0].y, c[2].y), styles: { style: 'fill', color: withAlpha(DOWN, 0.18) } })
      figures.push({
        type: 'text',
        attrs: {
          x: (left + right) / 2, y: c[2].y + (isLong ? 4 : -4),
          text: `Stop ${fmt(chart, stop)}  (${pct(entry, stop)})`,
          align: 'center', baseline: isLong ? 'top' : 'bottom'
        },
        styles: label('#ffffff', DOWN),
        ignoreEvent: true
      })
      const risk = Math.abs(entry - stop)
      if (risk > 0) summary += `  ·  R:R ${(Math.abs(target - entry) / risk).toFixed(2)}`
    }
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: left, y: c[0].y }, { x: right, y: c[0].y }] },
      styles: { color: '#9aa3b5', size: 1, style: 'solid' }
    })
    figures.push({
      type: 'text',
      attrs: { x: left + 4, y: c[0].y - 3, text: `${summary}  ·  Entry ${fmt(chart, entry)}`, baseline: 'bottom' },
      styles: { color: '#c9d1e0', size: 11, backgroundColor: 'transparent' },
      ignoreEvent: true
    })
    return figures
  }
}

// ---------------------- live outlook (app generated, never saved) ----------------------

/** A detected level: dashed from where it first mattered to the right edge. */
const autoLevel: Template = {
  name: 'cdAutoLevel',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates: c, bounding, overlay }) => {
    if (c.length < 1) return []
    const color = overlay.extendData?.color ?? '#8891a3'
    const left = Math.max(0, Math.min(c[0].x, bounding.width - 120))
    return [
      {
        type: 'line',
        attrs: { coordinates: [{ x: left, y: c[0].y }, { x: bounding.width, y: c[0].y }] },
        styles: { color: withAlpha(color, 0.75), size: 1, style: 'dashed', dashedValue: [2, 4] },
        ignoreEvent: true
      },
      {
        type: 'text',
        attrs: { x: bounding.width - 4, y: c[0].y - 2, text: overlay.extendData?.text ?? '', align: 'right', baseline: 'bottom' },
        styles: { color: withAlpha(color, 0.9), size: 10, backgroundColor: 'transparent' },
        ignoreEvent: true
      }
    ]
  }
}

/** The projected path from the last price to the next level. */
const projection: Template = {
  name: 'cdProjection',
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates: c, overlay, bounding }) => {
    if (c.length < 2) return []
    const color = overlay.extendData?.color ?? '#8891a3'
    const [a, b] = c
    // Keep the label readable when the path ends near or past the right edge.
    const nearEdge = b.x > bounding.width - 140
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const wing = (offset: number): Coordinate => ({ x: b.x - 9 * Math.cos(angle + offset), y: b.y - 9 * Math.sin(angle + offset) })
    const up = b.y < a.y
    return [
      {
        type: 'line',
        attrs: { coordinates: [a, b] },
        styles: { color, size: 2, style: 'dashed', dashedValue: [6, 5] },
        ignoreEvent: true
      },
      { type: 'polygon', attrs: { coordinates: [b, wing(0.45), wing(-0.45)] }, styles: { style: 'fill', color }, ignoreEvent: true },
      {
        type: 'text',
        attrs: {
          x: nearEdge ? bounding.width - 6 : b.x,
          y: Math.max(14, Math.min(bounding.height - 14, b.y + (up ? -8 : 8))),
          text: overlay.extendData?.text ?? '',
          align: nearEdge ? 'right' : 'center',
          baseline: up ? 'bottom' : 'top'
        },
        styles: label('#ffffff', color),
        ignoreEvent: true
      }
    ]
  }
}

/** An economic news release: a faint vertical line with a short label at the top. */
const eventMarker: Template = {
  name: 'cdEvent',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates: c, bounding, overlay }) => {
    if (c.length < 1 || c[0].x < 0 || c[0].x > bounding.width) return []
    const color = overlay.extendData?.color ?? '#e5534b'
    return [
      {
        type: 'line',
        attrs: { coordinates: [{ x: c[0].x, y: 0 }, { x: c[0].x, y: bounding.height }] },
        styles: { color: withAlpha(color, 0.5), size: 1, style: 'dashed', dashedValue: [3, 4] },
        ignoreEvent: true
      },
      {
        type: 'text',
        attrs: { x: c[0].x + 3, y: 4, text: overlay.extendData?.text ?? '', baseline: 'top' },
        styles: { color: '#ffffff', size: 10, backgroundColor: withAlpha(color, 0.85), borderRadius: 3, paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2 },
        ignoreEvent: true
      }
    ]
  }
}

function pinStop(points: Array<{ timestamp?: number; dataIndex?: number }>, index: number): void {
  if (points.length > 2 && (index === 0 || index === 2)) {
    points[2].timestamp = points[0].timestamp
    points[2].dataIndex = points[0].dataIndex
  }
}

let registered = false
export function registerCustomOverlays(): void {
  if (registered) return
  registered = true
  for (const t of [rect, circle, triangle, arrow, channel, hLine, fib, text, measure, position, autoLevel, projection, eventMarker]) registerOverlay(t)
}

// ------------------------------ tool catalogue ------------------------------

export interface Tool {
  id: string
  /** overlay name registered with the chart */
  overlay: string
  label: string
  group: 'lines' | 'fib' | 'shapes' | 'notes' | 'measure'
  icon: string
  hotkey?: string
  fillable?: boolean
  textual?: boolean
  /** colour/width controls make no sense for self-coloured tools */
  selfStyled?: boolean
}

const dot = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="1.7" fill="currentColor" stroke="none"/>`

export const TOOLS: Tool[] = [
  { id: 'trend', overlay: 'segment', label: 'Trend line', group: 'lines', hotkey: 'T', icon: `<path d="M5 15L15 5"/>${dot(4, 16)}${dot(16, 4)}` },
  { id: 'ray', overlay: 'rayLine', label: 'Ray', group: 'lines', icon: `<path d="M5 15L18 2"/>${dot(4, 16)}${dot(11, 9)}` },
  { id: 'extended', overlay: 'straightLine', label: 'Extended line', group: 'lines', icon: `<path d="M2 18L18 2"/>${dot(7, 13)}${dot(13, 7)}` },
  { id: 'hline', overlay: 'cdHLine', label: 'Horizontal line', group: 'lines', hotkey: 'H', textual: true, icon: `<path d="M2 10h16"/>${dot(10, 10)}` },
  { id: 'hray', overlay: 'horizontalRayLine', label: 'Horizontal ray', group: 'lines', icon: `<path d="M5 10h13"/>${dot(4, 10)}${dot(11, 10)}` },
  { id: 'vline', overlay: 'verticalStraightLine', label: 'Vertical line', group: 'lines', hotkey: 'V', icon: `<path d="M10 2v16"/>${dot(10, 10)}` },
  { id: 'arrow', overlay: 'cdArrow', label: 'Arrow', group: 'lines', icon: `<path d="M4 16L16 4M10 4h6v6"/>` },
  { id: 'channel', overlay: 'cdChannel', label: 'Parallel channel', group: 'lines', icon: `<path d="M3 13L13 3M7 17L17 7"/>` },
  { id: 'fib', overlay: 'cdFib', label: 'Fib retracement', group: 'fib', hotkey: 'F', selfStyled: true, icon: `<path d="M3 4h14M3 8.5h14M3 12h14M3 16h14"/>` },
  { id: 'rect', overlay: 'cdRect', label: 'Rectangle', group: 'shapes', hotkey: 'R', fillable: true, icon: `<rect x="3.5" y="5.5" width="13" height="9" rx="1"/>` },
  { id: 'circle', overlay: 'cdCircle', label: 'Circle', group: 'shapes', fillable: true, icon: `<circle cx="10" cy="10" r="6.5"/>` },
  { id: 'triangle', overlay: 'cdTriangle', label: 'Triangle', group: 'shapes', fillable: true, icon: `<path d="M10 4l7 12H3z"/>` },
  { id: 'brush', overlay: 'brush', label: 'Brush', group: 'shapes', hotkey: 'B', icon: `<path d="M3 15c3-7 5 3 8-3s4-5 6-6"/>` },
  { id: 'text', overlay: 'cdText', label: 'Text note', group: 'notes', hotkey: 'N', textual: true, icon: `<path d="M5 5h10M10 5v11M8 16h4"/>` },
  { id: 'measure', overlay: 'cdMeasure', label: 'Measure', group: 'measure', hotkey: 'M', selfStyled: true, icon: `<rect x="2.5" y="7.5" width="15" height="5" rx="1"/><path d="M6 7.5v2M9 7.5v3M12 7.5v2M15 7.5v3"/>` },
  { id: 'position', overlay: 'cdPosition', label: 'Long / short position', group: 'measure', hotkey: 'P', selfStyled: true, icon: `<path d="M2 10h16"/><rect x="5" y="4" width="10" height="6"/><rect x="5" y="10" width="10" height="4"/>` }
]

export const TOOL_BY_ID = new Map(TOOLS.map(t => [t.id, t]))

export const GROUPS: Array<{ id: Tool['group']; label: string }> = [
  { id: 'lines', label: 'Lines' },
  { id: 'fib', label: 'Fibonacci' },
  { id: 'shapes', label: 'Shapes' },
  { id: 'notes', label: 'Notes' },
  { id: 'measure', label: 'Measure and position' }
]

export function icon(body: string): string {
  return `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
}
