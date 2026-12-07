// Turns market-context numbers into short, plain-English panel sections.
import type { Bar, Sym, Timeframe } from './api'
import { isCrypto, MarketContext, type CalendarEvent, type Depth } from './context'
import { describeFrames, hitRate, type FrameRead, type LiveTally, type TrackRecord } from './forecast'
import { fmtUsd } from './indicators'
import { DOWN } from './overlays'
import type { ExtraLevel } from './structure'

const HOUR = 3_600_000

function el(tag: string, className = '', text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function section(title: string, ...children: Node[]): HTMLElement {
  const box = el('div', 'outlook-card insight')
  box.append(el('div', 'why', title), ...children)
  return box
}

function line(text: string, tone: 'up' | 'down' | 'muted' | 'link' | '' = ''): HTMLElement {
  return el('p', tone ? `insight-line ${tone}` : 'insight-line', text)
}

const ARROW: Record<string, string> = { Bullish: '↑', Bearish: '↓', Neutral: '→' }

// ------------------------------ timeframes ------------------------------

export function framesSection(frames: FrameRead[] | null): HTMLElement | null {
  if (!frames) return section('Across timeframes', line('Checking the other timeframes…', 'muted'))
  const row = el('div', 'frames')
  for (const f of frames) {
    const cell = el('div', `frame ${f.bias === 'Bullish' ? 'up' : f.bias === 'Bearish' ? 'down' : ''}`)
    cell.append(el('b', '', f.bias ? ARROW[f.bias] : '·'), el('span', '', f.label))
    cell.title = `${f.tf} chart: ${f.bias ?? 'not enough data'}`
    row.append(cell)
  }
  const sentence = describeFrames(frames)
  return section('Across timeframes', row, ...(sentence ? [line(sentence)] : []))
}

export function framesBanner(frames: FrameRead[] | null): string {
  if (!frames) return ''
  return frames.filter(f => f.bias).map(f => `${f.label} ${ARROW[f.bias!]}`).join('  ')
}

// ------------------------------ track record ------------------------------

export interface LearningInfo {
  version: number | null
  /** latest training run, adopted or not */
  latest: { version: number; createdAt: number; verdict: string } | null
}

export function recordSection(test: TrackRecord | null, live: LiveTally | null, tf: Timeframe, learning: LearningInfo | null, onScoreboard: () => void): HTMLElement {
  const parts: HTMLElement[] = []
  if (learning?.latest) {
    const when = new Date(learning.latest.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    parts.push(line(learning.version !== null
      ? `Using learned model v${learning.version}. Latest training (${when}): ${learning.latest.verdict}`
      : `No learned model in use yet. Latest training (${when}): ${learning.latest.verdict}`, learning.version !== null ? 'up' : 'muted'))
  } else {
    parts.push(line('The learning loop has not trained yet. It runs once a day while the server is on.', 'muted'))
  }
  if (live) {
    const decided = live.hits + live.misses
    if (decided + live.open + live.expired === 0) parts.push(line(`No live calls logged for this ${tf} chart yet. The server logs one every few hours for charts on your watchlist.`, 'muted'))
    else {
      const rate = decided ? Math.round((live.hits / decided) * 100) : null
      const chance = Math.round(live.chance * 100)
      parts.push(line(`Live calls on this chart: ${live.hits} right, ${live.misses} wrong, ${live.open} still playing out${live.expired ? `, ${live.expired} timed out` : ''}.${rate !== null ? ` That is ${rate}% where chance was ${chance}%.` : ''}`,
        rate === null || decided < 20 ? '' : rate >= chance + 10 ? 'up' : rate <= chance - 10 ? 'down' : ''))
    }
  }
  if (!test) parts.push(line('Replaying past calls on this chart…', 'muted'))
  else {
    const rate = hitRate(test)
    const decided = test.hits + test.misses
    if (rate !== null) {
      const pct = Math.round(rate * 100)
      const chance = test.chance !== null ? Math.round(test.chance * 100) : null
      parts.push(line(`Plain trend calls replayed on past ${tf} bars: ${test.hits} of ${decided} reached the next stop first (${pct}%)${chance !== null ? `; chance would give about ${chance}%` : ''}.`, 'muted'))
    }
  }
  const link = line('Open the learning scoreboard', 'link')
  link.addEventListener('click', onScoreboard)
  parts.push(link)
  return section('How reliable has this been?', ...parts)
}

// ------------------------------ the crowd ------------------------------

function changeOver(points: Array<{ t: number; v: number }>, ms: number): number | null {
  if (points.length < 2) return null
  const last = points[points.length - 1]
  const then = MarketContext.at(points, last.t - ms)
  return then ? (last.v - then) / then : null
}

function priceChangeOver(bars: Bar[], ms: number): number | null {
  if (bars.length < 2) return null
  const last = bars[bars.length - 1]
  const target = last.timestamp - ms
  let i = bars.length - 1
  while (i > 0 && bars[i].timestamp > target) i--
  return bars[i] ? (last.close - bars[i].close) / bars[i].close : null
}

export function crowdSection(ctx: MarketContext, sym: Sym, bars: Bar[]): HTMLElement | null {
  if (!isCrypto(sym)) return null
  const parts: HTMLElement[] = []
  const fg = ctx.fearGreed
  if (fg?.value != null) {
    const v = fg.value
    const tone = v <= 25 ? 'Traders are scared. Extreme fear has often come near bottoms, because most sellers have already sold.'
      : v >= 75 ? 'Traders are greedy. Extreme greed has often come near tops, because most buyers have already bought.'
        : 'Mood is middling, so it is not a strong signal either way.'
    parts.push(line(`Crypto mood: ${fg.label} (${v} out of 100). ${tone}`, v <= 25 ? 'up' : v >= 75 ? 'down' : ''))
  }
  const d = ctx.derivs
  if (d) {
    const rate = d.liveFunding ?? d.funding[d.funding.length - 1]?.v ?? null
    if (rate !== null) {
      const pct = (rate * 100).toFixed(4)
      parts.push(rate > 0.0003
        ? line(`Borrowed bets are heavily on prices rising: they pay ${pct}% every 8 hours to keep them open. Crowded bets like this often get flushed out with a sharp drop.`, 'down')
        : rate > 0
          ? line(`Borrowed bets lean slightly towards prices rising (funding ${pct}% per 8 hours). Nothing extreme.`)
          : rate < -0.0001
            ? line(`More borrowed bets are on prices falling, and they are paying to hold them (funding ${pct}%). If price rises they can be forced to buy back, which can spark a fast jump.`, 'up')
            : line(`Borrowed bets lean slightly towards prices falling (funding ${pct}% per 8 hours). Nothing extreme.`))
    }
    const oi = changeOver(d.openInterest, 24 * HOUR)
    const px = priceChangeOver(bars, 24 * HOUR)
    if (oi !== null && px !== null) {
      const oiWord = `${oi >= 0 ? 'up' : 'down'} ${Math.abs(oi * 100).toFixed(1)}%`
      const text = oi > 0.01 && px < -0.005 ? `Open bets are ${oiWord} in a day while price fell: new sellers are piling in, not just old buyers leaving.`
        : oi > 0.01 && px > 0.005 ? `Open bets are ${oiWord} in a day while price rose: new money is backing the move up.`
          : oi < -0.01 && px < -0.005 ? `Open bets are ${oiWord} in a day while price fell: traders are closing positions. That is more of a clear-out than fresh selling.`
            : oi < -0.01 && px > 0.005 ? `Open bets are ${oiWord} in a day while price rose: the rise is mostly sellers being forced out, which can fade once they are gone.`
              : `Open bets are ${oiWord} in a day, so positioning has not changed much.`
      parts.push(line(text))
    }
    const long = d.longShare[d.longShare.length - 1]?.v
    if (long != null) {
      const p = Math.round(long * 100)
      parts.push(line(`${p}% of trader accounts are betting on a rise.${p >= 70 ? ' That is a crowded side, and crowds tend to be wrong at turning points.' : p <= 35 ? ' Most are betting on a fall, which leaves room for a squeeze up.' : ''}`, p >= 70 ? 'down' : p <= 35 ? 'up' : ''))
    }
    const taker = d.takerRatio[d.takerRatio.length - 1]?.v
    if (taker != null) {
      const net = Math.round((taker - 1) * 100)
      if (Math.abs(net) >= 5) {
        const who = net > 0 ? 'Traders buying at any price outweigh those selling at any price' : 'Traders selling at any price outweigh those buying at any price'
        parts.push(line(`${who} by ${Math.abs(net)}% in the latest period.`, net > 0 ? 'up' : 'down'))
      }
    }
  }
  const since = Date.now() - 24 * HOUR
  const recent = ctx.liquidations.filter(l => l.t >= since)
  if (recent.length > 0) {
    const longs = recent.filter(l => l.side === 'long').reduce((s, l) => s + l.usd, 0)
    const shorts = recent.filter(l => l.side === 'short').reduce((s, l) => s + l.usd, 0)
    parts.push(line(`Forced closures seen recently: ${fmtUsd(longs)} of bets on a rise and ${fmtUsd(shorts)} of bets on a fall. ${longs > shorts * 2 ? 'Buyers are being squeezed out.' : shorts > longs * 2 ? 'Sellers are being squeezed out.' : 'Both sides are getting hit.'}`))
  }
  if (parts.length === 0) {
    parts.push(line('Turn on Funding rate, Open interest or Liquidations under Indicators to see how traders are positioned.', 'muted'))
  }
  return section('What traders are doing', ...parts)
}

// ------------------------------ order book ------------------------------

/** The biggest resting orders near price, as levels the outlook can use. */
export function wallsFrom(depth: Depth | null, price: number): ExtraLevel[] {
  if (!depth || !(price > 0)) return []
  const bucket = price * 0.0025
  const sum = (levels: Array<[number, number]>) => {
    const m = new Map<number, number>()
    for (const [p, q] of levels) {
      const k = Math.round(p / bucket)
      m.set(k, (m.get(k) ?? 0) + p * q)
    }
    return [...m].map(([k, usd]) => ({ price: k * bucket, usd })).sort((a, b) => b.usd - a.usd)
  }
  const bids = sum(depth.bids)
  const asks = sum(depth.asks)
  const all = [...bids, ...asks]
  const median = all.map(x => x.usd).sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0
  const big = (rows: typeof bids) => rows.filter(r => r.usd > median * 4).slice(0, 2)
  return [
    ...big(bids).map(r => ({ price: r.price, label: `Big buy orders waiting (${fmtUsd(r.usd)})` })),
    ...big(asks).map(r => ({ price: r.price, label: `Big sell orders waiting (${fmtUsd(r.usd)})` }))
  ]
}

// ------------------------------ news ------------------------------

function when(t: number): string {
  const ms = t - Date.now()
  const abs = Math.abs(ms)
  const span = abs < HOUR ? `${Math.max(1, Math.round(abs / 60_000))} min` : abs < 48 * HOUR ? `${Math.round(abs / HOUR)} h` : `${Math.round(abs / (24 * HOUR))} days`
  return ms >= 0 ? `in ${span}` : `${span} ago`
}

export function upcoming(events: CalendarEvent[]): CalendarEvent[] {
  const now = Date.now()
  return events.filter(e => e.t > now - 2 * HOUR)
}

export function eventsSection(events: CalendarEvent[]): HTMLElement | null {
  const next = upcoming(events).filter(e => e.impact === 'High').slice(0, 4)
  if (next.length === 0) return null
  const soon = next.find(e => e.t > Date.now() && e.t - Date.now() < 24 * HOUR)
  const parts = [
    ...(soon ? [line(`Big news ${when(soon.t)}: ${soon.country} ${soon.title}. Prices often jump around releases like this, so the outlook is less reliable until it has passed.`, 'down')] : []),
    ...next.filter(e => e !== soon).map(e => line(`${e.country} ${e.title}, ${when(e.t)}`, 'muted'))
  ]
  return section('News that can move this', ...parts)
}

// ------------------------------ markets tab ------------------------------

function corrWords(r: number): string {
  const a = Math.abs(r)
  if (a < 0.3) return 'no real link'
  const strength = a >= 0.7 ? 'strongly ' : ''
  return r > 0 ? `${strength}moving with it` : `${strength}moving against it`
}

export function renderMarkets(panel: HTMLElement, ctx: MarketContext, sym: Sym, format: (n: number) => string): void {
  const rows = ctx.markets
  const nodes: Node[] = []
  const linked = rows.filter(r => r.corr !== null && Math.abs(r.corr) >= 0.3).sort((a, b) => Math.abs(b.corr!) - Math.abs(a.corr!))
  const summary = el('div', 'outlook-card')
  summary.append(el('div', 'why', `How ${sym.ticker} relates to other markets`))
  if (rows.length === 0) summary.append(line('Loading other markets…', 'muted'))
  else if (linked.length === 0) summary.append(line(`Over the last 30 days ${sym.ticker} has moved on its own, with no strong link to stocks, the dollar, rates, gold or oil.`))
  else {
    const words = linked.slice(0, 3).map(r => `${r.corr! > 0 ? 'with' : 'against'} ${r.role}`)
    summary.append(line(`Over the last 30 days ${sym.ticker} has mostly moved ${words.join(', ')}. When those move, expect ${sym.ticker} to feel it.`))
  }
  nodes.push(summary)

  const head = el('div', 'section-head')
  head.append(el('span', '', 'Markets'), el('span', '', 'Link (30 days)'))
  nodes.push(head)
  for (const r of rows) {
    const row = el('div', 'row')
    row.style.cursor = 'default'
    const main = el('div', 'main')
    main.append(el('div', 'title', r.name), el('div', 'sub', r.corr === null ? 'same market' : `${corrWords(r.corr)} (${r.corr.toFixed(2)})`))
    const num = el('div', 'num')
    if (r.price !== null) num.append(el('div', '', format(r.price)))
    if (r.changePct !== null) {
      const chg = el('div', `chg ${r.changePct >= 0 ? 'up' : 'down'}`, `${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%`)
      num.append(chg)
    }
    row.append(main, num)
    nodes.push(row)
  }

  const events = upcoming(ctx.eventsFor(sym))
  const evHead = el('div', 'section-head')
  evHead.append(el('span', '', 'Economic calendar this week'))
  nodes.push(evHead)
  if (events.length === 0) nodes.push(el('div', 'empty', ctx.calendar.length ? 'Nothing important left this week for the currencies that move this market.' : 'Loading the calendar…'))
  for (const e of events) {
    const row = el('div', 'row')
    row.style.cursor = 'default'
    const dot = el('span', 'src')
    dot.style.background = e.impact === 'High' ? DOWN : '#f5a524'
    dot.title = `${e.impact} impact`
    const main = el('div', 'main')
    main.append(el('div', 'title', `${e.country} ${e.title}`), el('div', 'sub', [e.forecast && `Expected ${e.forecast}`, e.previous && `last ${e.previous}`].filter(Boolean).join(' · ') || `${e.impact} impact`))
    const num = el('div', 'num', when(e.t))
    num.style.color = e.t < Date.now() ? 'var(--muted)' : ''
    row.append(dot, main, num)
    nodes.push(row)
  }
  nodes.push(el('div', 'note', 'Link compares daily moves over the last 30 days: 1 means they move together exactly, -1 means opposite, 0 means no relation. Calendar from Forex Factory, red is high impact, orange medium.'))
  panel.replaceChildren(...nodes)
}
