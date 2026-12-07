// The learning core, shared by the server (logging, training) and the browser (live odds).
// A call is "price reaches the target before the stop". The model estimates how likely that
// is from what the chart looked like at the time, starting from random-walk odds and only
// moving away from them where past calls say it should.
import type { Bar } from '../api'
import type { LevelKind, Outlook, Side } from '../structure'

/** Bump when features change: models trained on another version are ignored. */
export const FEATURE_VERSION = 1

export const FEATURES = [
  'chanceLogit', // random-walk odds, as a log-odds number
  'trend', // 20 vs 50 bar average, in the call's direction
  'swing', // higher highs / lower lows, in the call's direction
  'momentum', // RSI leaning, in the call's direction
  'gap', // size of the average gap, in the call's direction
  'bigTrend', // price against the 200 bar average, in the call's direction
  'ret20', // last 20 bars' move, in the call's direction
  'stretched', // RSI beyond 30/70 against the call (a bounce or dip is due)
  'bias', // the outlook's combined bias, in the call's direction
  'distTarget', // how far the target is, in typical bars (log)
  'distStop', // how far the stop is, in typical bars (log)
  'touches', // how often price turned at the target (log)
  'kLine', 'kVolume', 'kYours', 'kOther', // target kind; a flat detected level is the baseline
  'stopStructural', // stop sits on real structure rather than a fallback
  'volRegime', // bars bigger or smaller than usual (log)
  'intraday' // timeframe below one day
] as const

export type FeatureName = (typeof FEATURES)[number]

const DAY = 86_400_000

const logit = (p: number) => {
  const q = Math.min(0.98, Math.max(0.02, p))
  return Math.log(q / (1 - q))
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z))

export function features(o: Outlook, side: Side, periodMs: number): number[] {
  const d = side.dir
  const s = o.signals
  const kind: LevelKind = side.target.kind
  const stretched = o.rsi < 30 ? 1 : o.rsi > 70 ? -1 : 0
  const row: Record<FeatureName, number> = {
    chanceLogit: logit(side.chance),
    trend: s.trend * d,
    swing: s.swing * d,
    momentum: s.momentum * d,
    gap: s.gap * d,
    bigTrend: (s.bigTrend * d) / 5,
    ret20: (s.ret20 * d) / 5,
    stretched: stretched * d,
    bias: o.bias * d,
    distTarget: Math.log1p(Math.abs(side.target.price - o.price) / o.atr),
    distStop: Math.log1p(Math.abs(side.stop.price - o.price) / o.atr),
    touches: Math.log1p(side.target.touches),
    kLine: kind === 'line' ? 1 : 0,
    kVolume: kind === 'volume' ? 1 : 0,
    kYours: kind === 'yours' ? 1 : 0,
    kOther: kind === 'extra' || kind === 'swing' || kind === 'fallback' ? 1 : 0,
    stopStructural: side.stop.kind === 'fallback' ? 0 : 1,
    volRegime: Math.log(Math.max(0.2, Math.min(5, s.volRegime))),
    intraday: periodMs < DAY ? 1 : 0
  }
  return FEATURES.map(f => row[f])
}

// ------------------------------ outcomes ------------------------------

export type Outcome = 'hit' | 'miss' | 'expired' | 'open'

/** Bars a call gets before it is written off. */
export const deadline = (eta: number) => Math.max(6, eta * 3)

/**
 * Walk forward from bar `from` (the first bar after the call): whichever of target or stop
 * is touched first. A bar touching both counts as a miss, since the order is unknown.
 */
export function resolve(bars: Bar[], from: number, dir: 1 | -1, target: number, stop: number, eta: number): { outcome: Outcome; bars: number } {
  const limit = deadline(eta)
  let seen = 0
  for (let i = from; i < bars.length; i++, seen++) {
    if (seen >= limit) return { outcome: 'expired', bars: seen }
    const b = bars[i]
    const failed = dir > 0 ? b.low <= stop : b.high >= stop
    const reached = dir > 0 ? b.high >= target : b.low <= target
    if (failed) return { outcome: 'miss', bars: seen + 1 }
    if (reached) return { outcome: 'hit', bars: seen + 1 }
  }
  return { outcome: 'open', bars: seen }
}

// ------------------------------ the model ------------------------------

export interface Metrics {
  /** calls scored on recent data the model never saw */
  n: number
  hits: number
  /** average random-walk odds over those calls */
  chance: number
  /** log loss: lower is better */
  lossModel: number
  lossChance: number
  /** calls where the model saw a clear edge, and how they did */
  edge: { n: number; hits: number; chance: number; predicted: number }
  /** how each kind of target did, regardless of the model */
  byKind: Record<string, { n: number; hits: number; chance: number }>
  /** how the previously adopted model did on the same unseen data, if there was one */
  lossPrevious: number | null
}

export interface Model {
  version: number
  featureVersion: number
  createdAt: number
  features: readonly string[]
  mean: number[]
  std: number[]
  weights: number[]
  intercept: number
  samples: { train: number; test: number; live: number; series: number }
  metrics: Metrics
  adopted: boolean
  /** why it was or was not adopted, in plain English */
  verdict: string
}

export function predict(model: Pick<Model, 'mean' | 'std' | 'weights' | 'intercept'>, x: number[]): number {
  let z = model.intercept
  for (let j = 0; j < x.length; j++) z += model.weights[j] * ((x[j] - model.mean[j]) / model.std[j])
  return sigmoid(z)
}

export interface Sample {
  x: number[]
  y: 0 | 1
  w: number
  chance: number
  kind: string
}

/**
 * L2-regularised logistic regression by full-batch gradient descent. The chance log-odds is
 * one of the inputs, so with no real signal the model settles on plain random-walk odds.
 */
export function fit(samples: Sample[], l2 = 0.02, steps = 600, rate = 0.3): Pick<Model, 'mean' | 'std' | 'weights' | 'intercept'> {
  const m = FEATURES.length
  const mean = new Array(m).fill(0)
  const std = new Array(m).fill(0)
  let W = 0
  for (const s of samples) {
    W += s.w
    for (let j = 0; j < m; j++) mean[j] += s.w * s.x[j]
  }
  for (let j = 0; j < m; j++) mean[j] /= W || 1
  for (const s of samples) for (let j = 0; j < m; j++) std[j] += s.w * (s.x[j] - mean[j]) ** 2
  for (let j = 0; j < m; j++) std[j] = Math.sqrt(std[j] / (W || 1)) || 1
  const X = samples.map(s => s.x.map((v, j) => (v - mean[j]) / std[j]))
  const weights = new Array(m).fill(0)
  let intercept = 0
  for (let step = 0; step < steps; step++) {
    const g = new Array(m).fill(0)
    let g0 = 0
    for (let i = 0; i < samples.length; i++) {
      let z = intercept
      for (let j = 0; j < m; j++) z += weights[j] * X[i][j]
      const err = (sigmoid(z) - samples[i].y) * samples[i].w
      g0 += err
      for (let j = 0; j < m; j++) g[j] += err * X[i][j]
    }
    intercept -= (rate * g0) / W
    for (let j = 0; j < m; j++) weights[j] -= rate * (g[j] / W + l2 * weights[j])
  }
  return { mean, std, weights, intercept }
}

export function logLoss(ps: number[], ys: number[]): number {
  let sum = 0
  for (let i = 0; i < ps.length; i++) {
    const p = Math.min(0.999, Math.max(0.001, ps[i]))
    sum -= ys[i] ? Math.log(p) : Math.log(1 - p)
  }
  return ps.length ? sum / ps.length : 0
}

/** How much better than random-walk odds a call must look before it counts as an edge. */
export const EDGE = 0.06

// ------------------------------ choosing a call ------------------------------

export interface Learned {
  version: number
  dir: 1 | -1 | null
  /** odds of reaching the target first, for the chosen side */
  p: number
  chance: number
  side: Side | null
  odds: { up: number | null; down: number | null }
}

/** Score both directions and keep the one with the clearest edge, or neither. */
export function choose(model: Model, o: Outlook, periodMs: number): Learned {
  const score = (side: Side | null) => (side ? predict(model, features(o, side, periodMs)) : null)
  const up = score(o.sides.up)
  const down = score(o.sides.down)
  const edgeUp = up !== null && o.sides.up ? up - o.sides.up.chance : -1
  const edgeDown = down !== null && o.sides.down ? down - o.sides.down.chance : -1
  const best = edgeUp >= edgeDown ? o.sides.up : o.sides.down
  const bestP = edgeUp >= edgeDown ? up : down
  const bestEdge = Math.max(edgeUp, edgeDown)
  if (!best || bestP === null || bestEdge < EDGE) {
    return { version: model.version, dir: null, p: bestP ?? 0, chance: best?.chance ?? 0, side: null, odds: { up, down } }
  }
  return { version: model.version, dir: best.dir, p: bestP, chance: best.chance, side: best, odds: { up, down } }
}
