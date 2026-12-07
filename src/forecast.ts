// Checks on the outlook: does it agree across timeframes, and how often has it been right?
import { api, symKey, type Bar, type Sym, type Timeframe } from './api'
import { analyse, type Outlook } from './structure'

const MIN = 60_000
export const TF_MS: Record<Timeframe, number> = {
  '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN,
  '1h': 60 * MIN, '2h': 120 * MIN, '4h': 240 * MIN,
  '1D': 1440 * MIN, '1W': 7 * 1440 * MIN, '1M': 30 * 1440 * MIN
}

// ------------------------------ multi-timeframe ------------------------------

export interface FrameRead {
  tf: Timeframe
  label: string
  bias: Outlook['biasLabel'] | null
  target: number | null
}

const FRAMES: Array<{ tf: Timeframe; label: string }> = [
  { tf: '1h', label: 'Hours' },
  { tf: '4h', label: 'Days' },
  { tf: '1D', label: 'Weeks' },
  { tf: '1W', label: 'Months' }
]

export async function readFrames(sym: Sym): Promise<FrameRead[]> {
  return Promise.all(FRAMES.map(async f => {
    try {
      const { bars } = await api<{ bars: Bar[] }>(`/api/bars?source=${sym.source}&ticker=${encodeURIComponent(sym.ticker)}&tf=${f.tf}&limit=1000`)
      const o = analyse(bars, [], TF_MS[f.tf])
      return { ...f, bias: o?.biasLabel ?? null, target: o?.target?.price ?? null }
    } catch {
      return { ...f, bias: null, target: null }
    }
  }))
}

/** One sentence on how the timeframes line up. */
export function describeFrames(frames: FrameRead[]): string {
  const known = frames.filter(f => f.bias)
  if (known.length < 2) return ''
  const up = known.filter(f => f.bias === 'Bullish').length
  const down = known.filter(f => f.bias === 'Bearish').length
  const short = known[0].bias
  const long = known[known.length - 1].bias
  if (up === known.length) return 'Every timeframe points up, which is as strong as this read gets.'
  if (down === known.length) return 'Every timeframe points down, which is as strong as this read gets.'
  if (short === 'Bullish' && long === 'Bearish') return 'A short-term bounce inside a bigger downtrend. Bounces like this often fade.'
  if (short === 'Bearish' && long === 'Bullish') return 'A short-term dip inside a bigger uptrend. Dips like this are often bought.'
  if (up > down) return 'Most timeframes lean up, but not all agree.'
  if (down > up) return 'Most timeframes lean down, but not all agree.'
  return 'The timeframes disagree, so expect choppy, two-way moves.'
}

// ------------------------------ scoring ------------------------------

export interface Call {
  key: string
  tf: Timeframe
  /** time of the bar the call was made on */
  at: number
  price: number
  target: number
  invalidation: number | null
  /** bars the target was expected within */
  eta: number
}

export type Result = 'hit' | 'miss' | 'expired' | 'open'

/** Walk forward from the call: whichever of target or invalidation price touches first. */
export function score(call: Pick<Call, 'at' | 'price' | 'target' | 'invalidation' | 'eta'>, bars: Bar[], startIndex?: number): Result {
  const up = call.target > call.price
  let i = startIndex ?? lowerBound(bars, call.at + 1)
  const deadline = Math.max(6, call.eta * 3)
  let seen = 0
  for (; i < bars.length; i++, seen++) {
    if (seen >= deadline) return 'expired'
    const b = bars[i]
    const reached = up ? b.high >= call.target : b.low <= call.target
    const failed = call.invalidation !== null && (up ? b.low <= call.invalidation : b.high >= call.invalidation)
    // If one bar touches both we cannot know the order, so count it against the call.
    if (failed) return 'miss'
    if (reached) return 'hit'
  }
  return 'open'
}

export interface TrackRecord {
  hits: number
  misses: number
  expired: number
  open: number
  /** how often a random walk would reach the target first, given the distances used */
  chance: number | null
}

export const emptyRecord = (): TrackRecord => ({ hits: 0, misses: 0, expired: 0, open: 0, chance: null })

export function hitRate(r: TrackRecord): number | null {
  const decided = r.hits + r.misses
  return decided > 0 ? r.hits / decided : null
}

/**
 * Replay the outlook on past bars using only what was known at each point, and score
 * every call against what happened next. Runs in small slices so the page stays responsive.
 */
export function backtest(bars: Bar[], periodMs: number, onDone: (r: TrackRecord) => void): () => void {
  let cancelled = false
  const n = bars.length
  const first = Math.max(120, n - 700)
  const samples: number[] = []
  const stride = Math.max(1, Math.floor((n - 1 - first) / 60))
  for (let i = n - 2; i >= first; i -= stride) samples.push(i)
  const record = emptyRecord()
  let chanceSum = 0
  let chanceCount = 0
  let k = 0
  const step = () => {
    if (cancelled) return
    const until = performance.now() + 12
    while (k < samples.length && performance.now() < until) {
      const i = samples[k++]
      const o = analyse(bars.slice(0, i + 1), [], periodMs)
      if (!o?.target) continue
      const call = { at: bars[i].timestamp, price: o.price, target: o.target.price, invalidation: o.invalidation?.price ?? null, eta: o.target.bars }
      const result = score(call, bars, i + 1)
      record[result === 'hit' ? 'hits' : result === 'miss' ? 'misses' : result]++
      if (call.invalidation !== null) {
        const toTarget = Math.abs(call.target - call.price)
        const toStop = Math.abs(call.invalidation - call.price)
        if (toTarget + toStop > 0) {
          chanceSum += toStop / (toTarget + toStop)
          chanceCount++
        }
      }
    }
    if (k < samples.length) setTimeout(step, 0)
    else {
      record.chance = chanceCount > 0 ? chanceSum / chanceCount : null
      onDone(record)
    }
  }
  setTimeout(step, 50)
  return () => {
    cancelled = true
  }
}

// ------------------------------ live log ------------------------------

let lastLogged = new Map<string, Call>()

/** Save a call when the outlook makes a genuinely new one, so its record can be checked later. */
export async function logCall(sym: Sym, tf: Timeframe, o: Outlook, bars: Bar[]): Promise<void> {
  if (!o.target || bars.length === 0) return
  const key = `${symKey(sym)}|${tf}`
  const call: Call = {
    key: symKey(sym),
    tf,
    at: bars[bars.length - 1].timestamp,
    price: o.price,
    target: o.target.price,
    invalidation: o.invalidation?.price ?? null,
    eta: o.target.bars
  }
  const prev = lastLogged.get(key)
  const sameSide = prev && (prev.target > prev.price) === (call.target > call.price)
  if (prev && (prev.at === call.at || (sameSide && Math.abs(prev.target - call.target) < o.atr))) return
  lastLogged.set(key, call)
  try {
    await fetch('/api/calls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(call) })
  } catch { /* the record is a nice-to-have */ }
}

export async function liveRecord(sym: Sym, tf: Timeframe, bars: Bar[]): Promise<TrackRecord> {
  const calls = await api<Call[]>(`/api/calls?key=${encodeURIComponent(symKey(sym))}&tf=${tf}`)
  const last = calls[calls.length - 1]
  if (last) lastLogged.set(`${symKey(sym)}|${tf}`, last)
  const record = emptyRecord()
  for (const c of calls) {
    // Calls older than the loaded history cannot be checked here; skip them.
    if (bars.length === 0 || c.at < bars[0].timestamp) continue
    const r = score(c, bars)
    record[r === 'hit' ? 'hits' : r === 'miss' ? 'misses' : r]++
  }
  return record
}

export function resetLogMemory(): void {
  lastLogged = new Map()
}

function lowerBound(bars: Bar[], t: number): number {
  let lo = 0
  let hi = bars.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bars[mid].timestamp < t) lo = mid + 1
    else hi = mid
  }
  return lo
}
