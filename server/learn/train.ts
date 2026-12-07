// Nightly training, run as its own process (`npm run learn`) so the server stays responsive.
//
// 1. Replay the outlook over each watched chart's history, both directions at every sample,
//    and score each call by what price did next. Add the server's own settled live calls.
// 2. Per chart, hold back the most recent 30% of calls as unseen test data, with a gap so no
//    training call overlaps the test period.
// 3. Fit on the older calls, then compare on the unseen ones against random-walk odds and the
//    model in use. Adopt only if it beats both.
import * as providers from '../providers'
import { analyse } from '../../src/structure'
import { TF_MS } from '../../src/forecast'
import { EDGE, FEATURE_VERSION, FEATURES, features, fit, logLoss, predict, resolve, type Metrics, type Model, type Sample } from '../../src/learn/model'
import type { Bar, Timeframe } from '../../src/api'
import { drawingsFor, LEARN_TFS, readCurrent, readLive, readModels, readStatus, saveModel, universe, writeStatus, type Series } from './store'
import { closedOnly, WINDOW } from './live'

const SAMPLES_PER_SERIES = 600
const TEST_SHARE = 0.3
/** Settled live calls count this many times over replayed ones: they are the real thing. */
const LIVE_WEIGHT = 3

interface Tagged extends Sample {
  series: string
  at: number
  end: number
}

async function history(s: Series, tf: Timeframe): Promise<Bar[]> {
  if (s.source === 'yahoo') return (await providers.bars(s.source, s.ticker, tf, null, 5000, false)).bars
  let all: Bar[] = []
  let to: number | null = null
  for (let page = 0; page < 6; page++) {
    const { bars, more } = await providers.bars(s.source, s.ticker, tf, to, 1000, false)
    all = [...bars, ...all]
    if (!more || bars.length === 0) break
    to = bars[0].timestamp
  }
  return all
}

function replay(s: Series, tf: Timeframe, bars: Bar[], drawings: any[]): Tagged[] {
  const period = TF_MS[tf]
  const out: Tagged[] = []
  const first = 250
  const stride = Math.max(2, Math.floor((bars.length - first) / SAMPLES_PER_SERIES))
  for (let i = first; i < bars.length - 2; i += stride) {
    const t = bars[i].timestamp
    // Only lines that existed at the time: a line drawn later already knows where price turned.
    const known = drawings.filter(d => d.visible !== false && typeof d.createdAt === 'number' && d.createdAt <= t)
    const o = analyse(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), known, period)
    if (!o) continue
    for (const side of [o.sides.up, o.sides.down]) {
      if (!side) continue
      const r = resolve(bars, i + 1, side.dir, side.target.price, side.stop.price, side.target.bars)
      if (r.outcome !== 'hit' && r.outcome !== 'miss') continue
      out.push({
        x: features(o, side, period), y: r.outcome === 'hit' ? 1 : 0, w: 1, chance: side.chance,
        kind: side.target.kind, series: `${s.key}|${tf}`, at: t, end: t + (r.bars + 1) * period
      })
    }
  }
  return out
}

function evaluate(test: Tagged[], ps: number[], previous: number[] | null): Metrics {
  const ys = test.map(s => s.y)
  const byKind: Metrics['byKind'] = {}
  for (const s of test) {
    const k = (byKind[s.kind] ??= { n: 0, hits: 0, chance: 0 })
    k.n++
    k.hits += s.y
    k.chance += s.chance
  }
  for (const k of Object.values(byKind)) k.chance /= k.n
  const edge = { n: 0, hits: 0, chance: 0, predicted: 0 }
  test.forEach((s, i) => {
    if (ps[i] - s.chance < EDGE) return
    edge.n++
    edge.hits += s.y
    edge.chance += s.chance
    edge.predicted += ps[i]
  })
  if (edge.n) {
    edge.chance /= edge.n
    edge.predicted /= edge.n
  }
  return {
    n: test.length,
    hits: ys.reduce<number>((a, b) => a + b, 0),
    chance: test.reduce((a, s) => a + s.chance, 0) / (test.length || 1),
    lossModel: logLoss(ps, ys),
    lossChance: logLoss(test.map(s => s.chance), ys),
    edge,
    byKind,
    lossPrevious: previous ? logLoss(previous, ys) : null
  }
}

const pct = (x: number) => `${Math.round(x * 100)}%`

function verdictFor(m: Metrics): { adopted: boolean; verdict: string } {
  const vsChance = m.lossChance - m.lossModel
  const edgeRate = m.edge.n ? m.edge.hits / m.edge.n : 0
  if (m.n < 200) return { adopted: false, verdict: `Not enough settled calls to judge yet (${m.n} unseen, need 200).` }
  if (vsChance < 0.003) return { adopted: false, verdict: 'Not adopted: on unseen recent data it was no better than random-walk odds.' }
  if (m.lossPrevious !== null && m.lossModel > m.lossPrevious) return { adopted: false, verdict: 'Not adopted: the model already in use did better on the same unseen data.' }
  if (m.edge.n < 30 || edgeRate <= m.edge.chance) {
    return { adopted: false, verdict: `Not adopted: its confident calls did not beat chance (${m.edge.hits} of ${m.edge.n}, ${pct(edgeRate)} against ${pct(m.edge.chance)}).` }
  }
  return {
    adopted: true,
    verdict: `Adopted: on unseen recent data its confident calls hit ${pct(edgeRate)} of the time where chance was ${pct(m.edge.chance)} (${m.edge.n} calls).`
  }
}

async function main(): Promise<void> {
  const status = await readStatus()
  const setStatus = async (progress: string, extra: Partial<typeof status> = {}) => {
    Object.assign(status, { progress, ...extra })
    await writeStatus(status)
    console.log(progress)
  }
  await setStatus('Starting', { running: true, startedAt: Date.now(), error: null })
  try {
    const [series, live, current, models] = await Promise.all([universe(), readLive(), readCurrent(), readModels()])
    const samples: Tagged[] = []
    let done = 0
    for (const s of series) {
      const drawings = await drawingsFor(s.key)
      for (const tf of LEARN_TFS) {
        done++
        try {
          const bars = closedOnly(await history(s, tf), TF_MS[tf])
          if (bars.length < 400) continue
          samples.push(...replay(s, tf, bars, drawings))
        } catch (err) {
          console.log(`skipped ${s.key} ${tf}: ${(err as Error).message}`)
        }
        await setStatus(`Replaying history: ${done} of ${series.length * LEARN_TFS.length} charts, ${samples.length} calls so far`)
      }
    }
    let liveCount = 0
    for (const c of live) {
      if (c.featureVersion !== FEATURE_VERSION || (c.outcome !== 'hit' && c.outcome !== 'miss')) continue
      liveCount++
      samples.push({
        x: c.x, y: c.outcome === 'hit' ? 1 : 0, w: LIVE_WEIGHT, chance: c.chance, kind: c.targetKind,
        series: `${c.key}|${c.tf}`, at: c.at, end: c.at + ((c.barsTaken ?? 0) + 1) * TF_MS[c.tf]
      })
    }

    // Per chart: the most recent share is unseen test data; training calls must settle before it starts.
    const bySeries = new Map<string, Tagged[]>()
    for (const s of samples) {
      if (!bySeries.has(s.series)) bySeries.set(s.series, [])
      bySeries.get(s.series)!.push(s)
    }
    const train: Tagged[] = []
    const test: Tagged[] = []
    for (const list of bySeries.values()) {
      const times = [...new Set(list.map(s => s.at))].sort((a, b) => a - b)
      const cut = times[Math.floor(times.length * (1 - TEST_SHARE))] ?? Infinity
      for (const s of list) {
        if (s.at >= cut) test.push(s)
        else if (s.end < cut) train.push(s)
      }
    }
    await setStatus(`Training on ${train.length} calls, testing on ${test.length}`)

    const usableCurrent = current && current.featureVersion === FEATURE_VERSION ? current : null
    const fitted = fit(train)
    const metrics = evaluate(test, test.map(s => predict(fitted, s.x)), usableCurrent ? test.map(s => predict(usableCurrent, s.x)) : null)
    const { adopted, verdict } = verdictFor(metrics)
    // Once it has proved itself on unseen data, the model that goes live learns from everything.
    const final = adopted ? fit([...train, ...test]) : fitted
    const version = (models.at(-1)?.version ?? 0) + 1
    const model: Model = {
      version, featureVersion: FEATURE_VERSION, createdAt: Date.now(), features: FEATURES,
      ...final,
      samples: { train: train.length, test: test.length, live: liveCount, series: bySeries.size },
      metrics, adopted, verdict
    }
    await saveModel(model)
    await setStatus(`Model v${version}: ${verdict}`, { running: false, finishedAt: Date.now(), lastVersion: version })
  } catch (err) {
    await setStatus('Training failed', { running: false, finishedAt: Date.now(), error: (err as Error).stack ?? String(err) })
    process.exitCode = 1
  }
}

void main()
