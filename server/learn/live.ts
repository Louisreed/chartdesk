// Runs inside the server: every hour, make a call on each watched chart, log it with its
// features, and settle earlier calls against what price actually did.
import * as providers from '../providers'
import { analyse } from '../../src/structure'
import { TF_MS } from '../../src/forecast'
import { choose, FEATURE_VERSION, features, resolve, type Model } from '../../src/learn/model'
import type { Bar } from '../../src/api'
import { drawingsFor, LEARN_TFS, readCurrent, readLive, universe, writeLive } from './store'

/** Window of bars each call is made on; training uses the same. */
export const WINDOW = 800
/** Space calls out so fast charts do not flood the log with near-identical calls. */
const MIN_GAP_MS = 4 * 3_600_000

/** Bars up to the last fully closed one. */
export function closedOnly(bars: Bar[], periodMs: number, now = Date.now()): Bar[] {
  const last = bars[bars.length - 1]
  return last && last.timestamp + periodMs > now ? bars.slice(0, -1) : bars
}

let running = false

export async function runLive(log: (msg: string) => void = () => {}): Promise<{ logged: number; settled: number }> {
  if (running) return { logged: 0, settled: 0 }
  running = true
  try {
    const [series, model, calls] = await Promise.all([universe(), readCurrent(), readLive()])
    const usable: Model | null = model && model.featureVersion === FEATURE_VERSION ? model : null
    const seen = new Set(calls.map(c => c.id))
    let logged = 0
    let settled = 0
    for (const s of series) {
      const drawings = (await drawingsFor(s.key)).filter(d => d.visible !== false)
      for (const tf of LEARN_TFS) {
        const period = TF_MS[tf]
        let bars: Bar[]
        try {
          bars = closedOnly((await providers.bars(s.source, s.ticker, tf, null, 1000, false)).bars, period)
        } catch (err) {
          log(`learn: skipped ${s.key} ${tf}: ${(err as Error).message}`)
          continue
        }
        if (bars.length < 120) continue

        // Settle open calls on this chart.
        for (const c of calls) {
          if (c.key !== s.key || c.tf !== tf || c.outcome !== 'open') continue
          // Calls older than the fetched window cannot be checked here.
          if (bars[0].timestamp > c.at) continue
          const from = bars.findIndex(b => b.timestamp > c.at)
          if (from < 0) continue
          const r = resolve(bars, from, c.dir, c.target, c.stop, c.eta)
          if (r.outcome !== 'open') {
            c.outcome = r.outcome
            c.barsTaken = r.bars
            c.resolvedAt = Date.now()
            settled++
          }
        }

        // Make a new call on the last closed bar.
        const at = bars[bars.length - 1].timestamp
        const latest = calls.filter(c => c.key === s.key && c.tf === tf).reduce((m, c) => Math.max(m, c.at), 0)
        if (at - latest < Math.max(period, MIN_GAP_MS)) continue
        const o = analyse(bars.slice(-WINDOW), drawings, period)
        if (!o) continue
        const learned = usable ? choose(usable, o, period) : null
        const shownDir = learned ? learned.dir : o.biasLabel === 'Bullish' ? 1 : o.biasLabel === 'Bearish' ? -1 : null
        for (const side of [o.sides.up, o.sides.down]) {
          if (!side) continue
          const id = `${s.key}|${tf}|${at}|${side.dir}`
          if (seen.has(id)) continue
          seen.add(id)
          const x = features(o, side, period)
          calls.push({
            id, key: s.key, tf, at, madeAt: Date.now(), dir: side.dir,
            price: o.price, target: side.target.price, stop: side.stop.price, eta: side.target.bars,
            chance: side.chance, targetKind: side.target.kind,
            p: usable ? (side.dir > 0 ? learned!.odds.up : learned!.odds.down) : null,
            model: usable?.version ?? null,
            chosen: shownDir === side.dir,
            featureVersion: FEATURE_VERSION, x, outcome: 'open'
          })
          logged++
        }
      }
    }
    if (logged || settled) await writeLive(calls)
    log(`learn: logged ${logged} new calls, settled ${settled}`)
    return { logged, settled }
  } finally {
    running = false
  }
}
