// Reads market structure from the loaded bars (swings, levels, trendlines) and combines it
// with the user's own lines into a live "where is price heading next" outlook.
// It is a mechanical read that is recomputed on every update, not a guarantee.
import type { Bar } from './api'
import type { Drawing } from './drawings'

export interface Pivot {
  index: number
  price: number
  kind: 'high' | 'low'
}

export interface AutoLevel {
  price: number
  touches: number
  firstIndex: number
}

export interface AutoLine {
  kind: 'support' | 'resistance'
  i1: number
  p1: number
  slope: number
  touches: number
  valueNow: number
}

export interface ProfileBin {
  low: number
  high: number
  volume: number
  /** volume on bars that closed up */
  upVolume: number
}

export interface VolumeProfile {
  bins: ProfileBin[]
  /** price with the most volume traded */
  poc: number
  /** the range holding 70% of the volume */
  valueLow: number
  valueHigh: number
  /** other local volume peaks, strongest first */
  nodes: number[]
}

/** How much traded at each price over the given bars, spreading each bar's volume across its range. */
export function volumeProfile(bars: Bar[], binCount = 48): VolumeProfile | null {
  if (bars.length < 5) return null
  let lo = Infinity
  let hi = -Infinity
  for (const b of bars) {
    if (b.low < lo) lo = b.low
    if (b.high > hi) hi = b.high
  }
  if (!(hi > lo)) return null
  const step = (hi - lo) / binCount
  const bins: ProfileBin[] = Array.from({ length: binCount }, (_, i) => ({ low: lo + i * step, high: lo + (i + 1) * step, volume: 0, upVolume: 0 }))
  for (const b of bars) {
    const v = b.volume || 0
    if (!(v > 0)) continue
    const first = Math.max(0, Math.min(binCount - 1, Math.floor((b.low - lo) / step)))
    const last = Math.max(0, Math.min(binCount - 1, Math.floor((b.high - lo) / step)))
    const share = v / (last - first + 1)
    const up = b.close >= b.open
    for (let i = first; i <= last; i++) {
      bins[i].volume += share
      if (up) bins[i].upVolume += share
    }
  }
  const total = bins.reduce((sum, b) => sum + b.volume, 0)
  if (!(total > 0)) return null
  let pocIndex = 0
  for (let i = 1; i < binCount; i++) if (bins[i].volume > bins[pocIndex].volume) pocIndex = i
  // Grow the value area outward from the busiest price until it holds 70% of volume.
  let a = pocIndex
  let z = pocIndex
  let inside = bins[pocIndex].volume
  while (inside < total * 0.7 && (a > 0 || z < binCount - 1)) {
    const below = a > 0 ? bins[a - 1].volume : -1
    const above = z < binCount - 1 ? bins[z + 1].volume : -1
    if (above >= below) inside += bins[++z].volume
    else inside += bins[--a].volume
  }
  const mid = (i: number) => (bins[i].low + bins[i].high) / 2
  const peaks: number[] = []
  for (let i = 1; i < binCount - 1; i++) {
    if (i === pocIndex) continue
    if (bins[i].volume > bins[i - 1].volume && bins[i].volume >= bins[i + 1].volume && bins[i].volume > bins[pocIndex].volume * 0.45) peaks.push(i)
  }
  peaks.sort((x, y) => bins[y].volume - bins[x].volume)
  return { bins, poc: mid(pocIndex), valueLow: bins[a].low, valueHigh: bins[z].high, nodes: peaks.slice(0, 3).map(mid) }
}

/** Extra levels supplied from outside the bars, such as order book walls. */
export interface ExtraLevel {
  price: number
  label: string
}

/** What a level is, so the learning loop can tell which kinds work. */
export type LevelKind = 'level' | 'line' | 'volume' | 'yours' | 'extra' | 'swing' | 'fallback'

export interface LadderRow {
  price: number
  label: string
  source: 'yours' | 'auto'
  kind: LevelKind
  /** how many times price turned there, for detected levels and lines */
  touches?: number
  /** price change per bar for sloped lines, 0 for flat levels */
  slope: number
  drawingId?: string
}

export interface Scenario {
  price: number
  bars: number
  label: string
  kind: LevelKind
  touches: number
  drawingId?: string
}

/** A complete call in one direction: where it is going and where it is wrong. */
export interface Side {
  dir: 1 | -1
  target: Scenario
  stop: Scenario
  /** random-walk odds of reaching the target before the stop */
  chance: number
}

/** The raw readings behind the outlook, kept numeric for logging and learning. */
export interface Signals {
  trend: number
  swing: number
  momentum: number
  /** gap between the 20 and 50 bar averages, in typical bars */
  gap: number
  /** price against the 200 bar average, in typical bars (0 if too little history) */
  bigTrend: number
  /** move over the last 20 bars, in typical bars */
  ret20: number
  /** current bar size against its 100 bar average */
  volRegime: number
}

export interface Outlook {
  price: number
  atr: number
  rsi: number
  bias: number
  biasLabel: 'Bullish' | 'Bearish' | 'Neutral'
  reasons: string[]
  levels: AutoLevel[]
  lines: AutoLine[]
  ladder: LadderRow[]
  target: Scenario | null
  invalidation: Scenario | null
  signals: Signals
  /** the best call in each direction, whichever way the bias points */
  sides: { up: Side | null; down: Side | null }
}

const SWING = 5

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

function atr(bars: Bar[], n = 14): number {
  if (bars.length < 2) return 0
  const start = Math.max(1, bars.length - n)
  let sum = 0
  for (let i = start; i < bars.length; i++) {
    const b = bars[i]
    const pc = bars[i - 1].close
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc))
  }
  return sum / (bars.length - start)
}

function ema(bars: Bar[], n: number): number {
  const k = 2 / (n + 1)
  let v = bars[0].close
  for (let i = 1; i < bars.length; i++) v = bars[i].close * k + v * (1 - k)
  return v
}

function rsi(bars: Bar[], n = 14): number {
  if (bars.length <= n) return 50
  let gain = 0
  let loss = 0
  for (let i = 1; i <= n; i++) {
    const d = bars[i].close - bars[i - 1].close
    if (d >= 0) gain += d
    else loss -= d
  }
  gain /= n
  loss /= n
  for (let i = n + 1; i < bars.length; i++) {
    const d = bars[i].close - bars[i - 1].close
    gain = (gain * (n - 1) + Math.max(d, 0)) / n
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)
}

export function findPivots(bars: Bar[], k = SWING): Pivot[] {
  const out: Pivot[] = []
  for (let i = k; i < bars.length - k; i++) {
    let isHigh = true
    let isLow = true
    for (let j = i - k; j <= i + k && (isHigh || isLow); j++) {
      if (j === i) continue
      if (bars[j].high > bars[i].high) isHigh = false
      if (bars[j].low < bars[i].low) isLow = false
    }
    if (isHigh) out.push({ index: i, price: bars[i].high, kind: 'high' })
    if (isLow) out.push({ index: i, price: bars[i].low, kind: 'low' })
  }
  return out
}

/** Horizontal zones where price has turned more than once. */
function findLevels(pivots: Pivot[], n: number, tol: number, price: number): AutoLevel[] {
  const sorted = [...pivots].sort((a, b) => a.price - b.price)
  const clusters: Array<{ sum: number; count: number; score: number; first: number }> = []
  for (const p of sorted) {
    const last = clusters[clusters.length - 1]
    const weight = 0.5 + 0.5 * (p.index / n) // recent turns matter more
    if (last && Math.abs(p.price - last.sum / last.count) <= tol) {
      last.sum += p.price
      last.count++
      last.score += weight
      last.first = Math.min(last.first, p.index)
    } else {
      clusters.push({ sum: p.price, count: 1, score: weight, first: p.index })
    }
  }
  // Keep the strongest few on each side of price so there is always a next level both ways.
  const strong = clusters
    .filter(c => c.count >= 2)
    .map(c => {
      const level = c.sum / c.count
      // Strength counts, but a level far from price matters less to what happens next.
      const reach = 1 + Math.abs(level - price) / (tol * 15)
      return { price: level, touches: c.count, firstIndex: c.first, score: c.score / (reach * reach) }
    })
    .sort((a, b) => b.score - a.score)
  const pick = (side: typeof strong) => side.slice(0, 5).map(({ score: _score, ...level }) => level)
  return [...pick(strong.filter(l => l.price > price)), ...pick(strong.filter(l => l.price <= price))]
}

/** Best still-respected trendlines through swing lows (support) or swing highs (resistance). */
function findLines(bars: Bar[], pivots: Pivot[], kind: 'support' | 'resistance', tol: number): AutoLine[] {
  const n = bars.length
  const price = bars[n - 1].close
  const pts = pivots.filter(p => p.kind === (kind === 'support' ? 'low' : 'high')).slice(-40)
  const sign = kind === 'support' ? 1 : -1
  const found: Array<AutoLine & { score: number }> = []
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      const A = pts[a]
      const B = pts[b]
      if (B.index - A.index < 10) continue
      const slope = (B.price - A.price) / (B.index - A.index)
      const at = (i: number) => A.price + slope * (i - A.index)
      const valueNow = at(n - 1)
      if (Math.abs(valueNow - price) > 10 * tol * 2) continue
      // A support line is dead once a bar closes clearly below it (above, for resistance).
      let alive = true
      for (let i = A.index; i < n; i++) {
        if ((at(i) - bars[i].close) * sign > tol) {
          alive = false
          break
        }
      }
      if (!alive) continue
      let touches = 0
      for (const p of pts) if (p.index >= A.index && Math.abs(p.price - at(p.index)) <= tol) touches++
      const span = n - 1 - A.index
      if (touches < 3 && span < 40) continue
      found.push({ kind, i1: A.index, p1: A.price, slope, touches, valueNow, score: touches * 2 + span / 50 + B.index / n })
    }
  }
  found.sort((x, y) => y.score - x.score)
  const picked: AutoLine[] = []
  for (const f of found) {
    if (picked.some(p => Math.abs(p.valueNow - f.valueNow) < tol * 2)) continue
    picked.push(f)
    if (picked.length === 2) break
  }
  return picked
}

/** Fractional bar index for a timestamp, extrapolating past either end. */
function indexOf(bars: Bar[], ts: number, periodMs: number): number {
  const n = bars.length
  const last = bars[n - 1].timestamp
  if (ts >= last) return n - 1 + (ts - last) / periodMs
  if (ts <= bars[0].timestamp) return (ts - bars[0].timestamp) / periodMs
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bars[mid].timestamp < ts) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Where each of the user's own lines sits right now. */
function userRows(all: Bar[], drawings: Drawing[], periodMs: number): LadderRow[] {
  const rows: LadderRow[] = []
  const now = all.length - 1
  const pt = (d: Drawing, i: number) => {
    const p = d.points[i]
    if (!p || typeof p.value !== 'number' || typeof p.timestamp !== 'number') return null
    return { x: indexOf(all, p.timestamp, periodMs), y: p.value }
  }
  for (const d of drawings) {
    if (!d.visible) continue
    const name = d.text?.split('\n')[0]
    const add = (price: number, label: string, slope = 0) => {
      if (Number.isFinite(price) && price > 0) rows.push({ price, label: name ? `${label}: ${name}` : label, source: 'yours', kind: 'yours', slope, drawingId: d.id })
    }
    if (d.tool === 'hline' || d.tool === 'hray') {
      const v = d.points[0]?.value
      if (typeof v === 'number') add(v, 'Your level')
      continue
    }
    if (d.tool === 'trend' || d.tool === 'ray' || d.tool === 'extended' || d.tool === 'arrow' || d.tool === 'channel') {
      const a = pt(d, 0)
      const b = pt(d, 1)
      if (!a || !b || a.x === b.x) continue
      const slope = (b.y - a.y) / (b.x - a.x)
      // A ray only runs forward from its first point.
      if (d.tool === 'ray' && (now - a.x) * Math.sign(b.x - a.x) < 0) continue
      const value = a.y + slope * (now - a.x)
      const projected = d.tool !== 'extended' && d.tool !== 'ray' && now > Math.max(a.x, b.x)
      add(value, d.tool === 'channel' ? 'Your channel' : projected ? 'Your line (extended)' : 'Your line', slope)
      if (d.tool === 'channel') {
        const c = pt(d, 2)
        if (c) add(value + (c.y - (a.y + slope * (c.x - a.x))), 'Your channel', slope)
      }
      continue
    }
    if (d.tool === 'rect') {
      const a = pt(d, 0)
      const b = pt(d, 1)
      if (a && b && Math.max(a.x, b.x) >= now - 1) {
        add(Math.max(a.y, b.y), 'Your zone top')
        add(Math.min(a.y, b.y), 'Your zone bottom')
      }
    }
  }
  return rows
}

export function analyse(allBars: Bar[], drawings: Drawing[], periodMs: number, extras: ExtraLevel[] = []): Outlook | null {
  if (allBars.length < 60) return null
  const bars = allBars
  const n = bars.length
  const price = bars[n - 1].close
  const range = atr(bars)
  if (!(range > 0)) return null
  const tol = range * 0.6
  const strength = rsi(bars)

  const pivots = findPivots(bars)
  const levels = findLevels(pivots, n, range * 0.75, price)
  const lines = [...findLines(bars, pivots, 'support', tol), ...findLines(bars, pivots, 'resistance', tol)]

  // ------------------------------- bias -------------------------------
  const reasons: string[] = []
  const fast = ema(bars, 20)
  const slow = ema(bars, 50)
  const trend = Math.sign(fast - slow)
  reasons.push(trend > 0
    ? 'The recent average price is above the longer-term average, so the drift is upward'
    : 'The recent average price is below the longer-term average, so the drift is downward')

  const highs = pivots.filter(p => p.kind === 'high').slice(-2)
  const lows = pivots.filter(p => p.kind === 'low').slice(-2)
  let swing = 0
  if (highs.length === 2 && lows.length === 2) {
    const hh = highs[1].price > highs[0].price
    const hl = lows[1].price > lows[0].price
    if (hh && hl) {
      swing = 1
      reasons.push('Each push up goes further and each dip holds higher')
    } else if (!hh && !hl) {
      swing = -1
      reasons.push('Each bounce peaks lower and each drop goes deeper')
    } else {
      reasons.push('Recent swings disagree with each other, so there is no clean pattern')
    }
  }
  const momentum = Math.max(-1, Math.min(1, (strength - 50) / 20))
  const score = strength.toFixed(0)
  reasons.push(strength < 30
    ? `Selling has been unusually heavy (momentum ${score} out of 100), so a bounce is more likely than usual`
    : strength > 70
      ? `Buying has been unusually heavy (momentum ${score} out of 100), so a dip is more likely than usual`
      : `Momentum is ${strength >= 55 ? 'leaning up' : strength <= 45 ? 'leaning down' : 'balanced'} (${score} out of 100)`)
  const bias = 0.35 * trend + 0.35 * swing + 0.3 * momentum
  const biasLabel = bias > 0.25 ? 'Bullish' : bias < -0.25 ? 'Bearish' : 'Neutral'

  // ------------------------------ ladder ------------------------------
  const profile = volumeProfile(bars.slice(-300))
  const profileRows: LadderRow[] = profile
    ? [
        { price: profile.poc, label: 'Busiest price: the most trading happened here', source: 'auto', kind: 'volume', slope: 0 },
        ...profile.nodes.map(p => ({ price: p, label: 'Heavy trading zone', source: 'auto' as const, kind: 'volume' as const, slope: 0 }))
      ]
    : []
  const ladder: LadderRow[] = [
    ...profileRows,
    ...extras.map(e => ({ price: e.price, label: e.label, source: 'auto' as const, kind: 'extra' as const, slope: 0 })),
    ...userRows(allBars, drawings, periodMs),
    ...levels.map(l => ({ price: l.price, label: `${l.price > price ? 'Ceiling' : 'Floor'}, price turned here ${l.touches} times`, source: 'auto' as const, kind: 'level' as const, touches: l.touches, slope: 0 })),
    ...lines.map(l => ({
      price: l.valueNow,
      label: `${l.slope >= 0 ? 'Rising' : 'Falling'} ${l.kind === 'support' ? 'floor' : 'ceiling'} line, tested ${l.touches} times`,
      source: 'auto' as const,
      kind: 'line' as const,
      touches: l.touches,
      slope: l.slope
    }))
  ].sort((a, b) => b.price - a.price)

  const below = ladder.filter(r => r.price < price).sort((a, b) => b.price - a.price)
  const above = ladder.filter(r => r.price > price).sort((a, b) => a.price - b.price)
  const nearBelow = below[0]
  const nearAbove = above[0]
  if (nearBelow && price - nearBelow.price < range * 0.75) reasons.push(`Price is resting right on a floor: ${lowerFirst(nearBelow.label)}`)
  if (nearAbove && nearAbove.price - price < range * 0.75) reasons.push(`Price is pushing right up against a ceiling: ${lowerFirst(nearAbove.label)}`)

  // --------------------------- target and invalidation ---------------------------
  const speed = Math.max(Math.abs(price - bars[Math.max(0, n - 11)].close) / 10, range * 0.25)
  const scenario = (row: LadderRow | undefined): Scenario | null => {
    if (!row) return null
    // A sloped line keeps moving while price travels to it, so meet it where they cross.
    let barsAway = Math.abs(row.price - price) / speed
    for (let i = 0; i < 3; i++) barsAway = Math.abs(row.price + row.slope * barsAway - price) / speed
    const eta = Math.max(2, Math.min(60, Math.ceil(barsAway)))
    return { price: row.price + row.slope * eta, bars: eta, label: row.label, kind: row.kind, touches: row.touches ?? 0, drawingId: row.drawingId }
  }
  const direction = biasLabel === 'Bullish' ? 1 : biasLabel === 'Bearish' ? -1 : 0
  const farEnough = (rows: LadderRow[], min: number) => rows.find(r => Math.abs(r.price - price) >= min)
  let target: Scenario | null = null
  let invalidation: Scenario | null = null
  // If the nearest opposing structure is a long way off, the last swing is the tighter tell.
  const stop = (rows: LadderRow[], side: 1 | -1): Scenario | null => {
    const row = farEnough(rows, range * 0.5)
    if (row && Math.abs(row.price - price) <= range * 5) return scenario(row)
    const swingPoint = (side > 0 ? highs : lows).at(-1)
    if (swingPoint && (swingPoint.price - price) * side >= range * 0.5 && Math.abs(swingPoint.price - price) <= range * 6) {
      return scenario({ price: swingPoint.price, label: side > 0 ? 'The last peak' : 'The last dip', source: 'auto', kind: 'swing', slope: 0 })
    }
    return scenario({ price: price + side * range * 3, label: 'Three typical bars against the move', source: 'auto', kind: 'fallback', slope: 0 })
  }
  const makeSide = (dir: 1 | -1): Side | null => {
    const t = scenario(farEnough(dir > 0 ? above : below, range * 0.75))
    const st = stop(dir > 0 ? below : above, dir > 0 ? -1 : 1)
    if (!t || !st) return null
    const toTarget = Math.abs(t.price - price)
    const toStop = Math.abs(st.price - price)
    if (!(toTarget > 0 && toStop > 0)) return null
    return { dir, target: t, stop: st, chance: toStop / (toTarget + toStop) }
  }
  const sides = { up: makeSide(1), down: makeSide(-1) }
  const chosen = direction > 0 ? sides.up : direction < 0 ? sides.down : null
  if (chosen) {
    target = chosen.target
    invalidation = chosen.stop
  }

  const clip = (x: number, m = 5) => Math.max(-m, Math.min(m, x))
  const long = n >= 200 ? ema(bars, 200) : null
  const avgRange = atr(bars, 100)
  const signals: Signals = {
    trend, swing, momentum,
    gap: clip((fast - slow) / range),
    bigTrend: long === null ? 0 : clip((price - long) / range, 10),
    ret20: clip((price - bars[Math.max(0, n - 21)].close) / range, 10),
    volRegime: avgRange > 0 ? range / avgRange : 1
  }

  return {
    price, atr: range, rsi: strength, bias, biasLabel, reasons,
    levels, lines, ladder, target, invalidation, signals, sides
  }
}
