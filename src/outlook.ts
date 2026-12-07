// Draws the live outlook on the chart and in the side panel. Everything it adds is
// regenerated from the data on each update and is never saved with the user's drawings.
import type { Chart, OverlayCreate } from 'klinecharts'
import type { Bar, Timeframe } from './api'
import type { Drawing } from './drawings'
import { DOWN, UP } from './overlays'
import { analyse, type ExtraLevel, type LadderRow, type Outlook, type Scenario } from './structure'
import { choose, FEATURE_VERSION, type Learned, type Model } from './learn/model'

const GROUP = 'cd-auto'
const MIN = 60_000
const TF_MS: Record<Timeframe, number> = {
  '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN,
  '1h': 60 * MIN, '2h': 120 * MIN, '4h': 240 * MIN,
  '1D': 1440 * MIN, '1W': 7 * 1440 * MIN, '1M': 30 * 1440 * MIN
}
const NEUTRAL = '#8891a3'
const ROWS_EACH_SIDE = 7

export interface OutlookOptions {
  panel: HTMLElement
  drawings: () => Drawing[]
  timeframe: () => Timeframe
  ticker: () => string
  format: (price: number) => string
  onPickDrawing: (id: string) => void
  /** One-line plain-English summary shown over the chart. */
  banner: HTMLElement
  /** Levels from outside the bars, such as order book walls. */
  extraLevels?: (price: number) => ExtraLevel[]
  /** Extra panel sections shown under the main card. */
  sections?: (o: Outlook, bars: Bar[]) => Array<HTMLElement | null>
  /** Small extra line for the banner, such as the timeframe arrows. */
  bannerNote?: () => string
  /** Called after every recalculation, for alerts and the call log. */
  onUpdate?: (o: Outlook, bars: Bar[]) => void
}

export class OutlookView {
  enabled = true
  private signature = ''
  private last: Outlook | null = null
  private lastBars: Bar[] = []
  private story: Story | null = null
  private model: Model | null = null
  /** The learned model's pick for the current bars, if a model is in use. */
  learned: Learned | null = null
  /** When the outlook was last recalculated from fresh bars. */
  updatedAt = 0

  constructor(private chart: Chart, private opts: OutlookOptions) {}

  /** Use a newly adopted model, or none. */
  setModel(model: Model | null): void {
    const usable = model && model.featureVersion === FEATURE_VERSION ? model : null
    if (usable?.version === this.model?.version) return
    this.model = usable
    this.refresh(true)
  }

  get modelVersion(): number | null {
    return this.model?.version ?? null
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    this.signature = ''
    this.refresh(true)
  }

  /** Recompute from the current bars and drawings. `force` redraws even if nothing moved. */
  refresh(force = false): void {
    if (!this.enabled) {
      this.chart.removeOverlay({ groupId: GROUP })
      this.last = null
      this.story = null
      this.renderPanel()
      return
    }
    const bars = this.chart.getDataList() as unknown as Bar[]
    const periodMs = TF_MS[this.opts.timeframe()]
    const lastClose = bars[bars.length - 1]?.close ?? 0
    const outlook = analyse(bars, this.opts.drawings(), periodMs, this.opts.extraLevels?.(lastClose) ?? [])
    this.learned = outlook && this.model ? choose(this.model, outlook, periodMs) : null
    if (outlook && this.learned) {
      // The learned pick replaces the plain bias: its side, or no call at all without an edge.
      outlook.target = this.learned.side?.target ?? null
      outlook.invalidation = this.learned.side?.stop ?? null
    }
    this.last = outlook
    this.lastBars = bars
    if (outlook) this.updatedAt = Date.now()
    this.story = outlook ? tellStory(outlook, bars, periodMs, this.opts.ticker(), this.opts.format, this.learned) : null
    this.renderPanel()
    if (outlook) this.opts.onUpdate?.(outlook, bars)
    if (!outlook) {
      this.chart.removeOverlay({ groupId: GROUP })
      this.signature = ''
      return
    }
    // Only touch the chart when the picture actually changed, not on every tick.
    const step = outlook.atr / 10
    const round = (v: number) => Math.round(v / step)
    const signature = JSON.stringify([
      bars.length, round(outlook.price), outlook.biasLabel, this.learned?.dir ?? 'none',
      outlook.levels.map(l => [round(l.price), l.touches]),
      outlook.lines.map(l => [l.i1, round(l.valueNow)]),
      outlook.target && [round(outlook.target.price), outlook.target.bars],
      outlook.invalidation && [round(outlook.invalidation.price), outlook.invalidation.bars]
    ])
    if (!force && signature === this.signature) return
    this.signature = signature
    this.draw(outlook, bars, periodMs)
  }

  private draw(o: Outlook, bars: Bar[], periodMs: number): void {
    const last = bars[bars.length - 1]
    const future = (n: number) => last.timestamp + n * periodMs
    const base = { groupId: GROUP, lock: true, zLevel: -10 }
    const overlays: OverlayCreate[] = []

    o.levels.forEach((l, i) => {
      overlays.push({
        ...base,
        name: 'cdAutoLevel',
        id: `auto_level_${i}`,
        points: [{ timestamp: bars[l.firstIndex].timestamp, value: l.price }],
        extendData: { text: `${this.opts.format(l.price)}  ${l.touches}×`, color: l.price > o.price ? DOWN : UP }
      })
    })

    o.lines.forEach((l, i) => {
      const ahead = 40
      overlays.push({
        ...base,
        name: 'segment',
        id: `auto_line_${i}`,
        points: [
          { timestamp: bars[l.i1].timestamp, value: l.p1 },
          { timestamp: future(ahead), value: l.valueNow + l.slope * ahead }
        ],
        styles: { line: { color: l.kind === 'support' ? UP : DOWN, size: 1, style: 'dashed', dashedValue: [8, 5] } }
      })
    })

    const path = (id: string, s: Scenario, color: string, text: string) => {
      overlays.push({
        ...base,
        zLevel: -5,
        name: 'cdProjection',
        id,
        points: [{ timestamp: last.timestamp, value: o.price }, { timestamp: future(s.bars), value: s.price }],
        extendData: { text, color }
      })
    }
    const move = (s: Scenario) => `${this.opts.format(s.price)} (${pct(o.price, s.price)})`
    if (o.target) path('auto_target', o.target, o.target.price > o.price ? UP : DOWN, `Next ${move(o.target)} · ~${o.target.bars} bars`)
    if (o.invalidation) path('auto_invalid', o.invalidation, NEUTRAL, `Wrong beyond ${this.opts.format(o.invalidation.price)}`)

    this.chart.removeOverlay({ groupId: GROUP })
    if (overlays.length > 0) this.chart.createOverlay(overlays)
  }

  private renderPanel(): void {
    const panel = this.opts.panel
    const o = this.last
    const banner = this.opts.banner
    banner.hidden = !this.enabled || !this.story
    if (this.story) {
      const head = el('b', '', this.story.headline)
      head.style.color = this.story.color
      const note = this.opts.bannerNote?.() ?? ''
      banner.replaceChildren(head, el('span', '', this.story.short), ...(note ? [el('span', 'frames-note', note)] : []))
    }
    if (!this.enabled) {
      panel.replaceChildren(el('div', 'empty', 'Outlook is off. Turn it on with the Outlook button above the chart.'))
      return
    }
    if (!o) {
      panel.replaceChildren(el('div', 'empty', 'Not enough bars loaded yet to read the structure.'))
      return
    }
    const fmt = this.opts.format
    const color = o.biasLabel === 'Bullish' ? UP : o.biasLabel === 'Bearish' ? DOWN : NEUTRAL

    const card = el('div', 'outlook-card')
    const bias = el('div', 'bias', `${o.biasLabel} on ${this.opts.ticker()} ${this.opts.timeframe()}`)
    bias.style.color = color
    const meter = el('div', 'meter')
    const marker = document.createElement('i')
    marker.style.left = `calc(${((o.bias + 1) / 2) * 100}% - 2px)`
    meter.append(marker)
    const plain = el('div', 'story')
    if (this.story) {
      const head = el('div', 'headline', this.story.headline)
      head.style.color = color
      plain.append(head, ...this.story.lines.map(line => el('p', '', line)))
    }
    bias.className = 'muted'
    bias.textContent = `Reading: ${o.biasLabel.toLowerCase()} on the ${this.opts.timeframe()} chart`
    bias.style.color = ''
    card.append(plain, bias, meter)
    const kv = (k: string, v: string) => {
      const row = el('div', 'kv')
      row.append(el('span', 'muted', k), el('span', '', v))
      card.append(row)
    }
    if (o.target) {
      kv('Heading to', `${fmt(o.target.price)} (${pct(o.price, o.target.price)})`)
      kv('Which is', o.target.label)
      kv('At this pace', `about ${o.target.bars} bars`)
    } else {
      kv('Heading to', 'No clear direction yet')
    }
    if (o.invalidation) kv('Wrong if it reaches', `${fmt(o.invalidation.price)} (${pct(o.price, o.invalidation.price)})`)
    const side = o.target && (o.target.price > o.price ? o.sides.up : o.sides.down)
    if (this.learned?.side) kv('Gets there first', `${inTen(this.learned.p)} in 10 similar past cases (chance: ${inTen(this.learned.chance)})`)
    else if (side) kv('Chance odds', `${inTen(side.chance)} in 10 of getting there first`)
    card.append(el('div', 'why', 'Why it reads this way'))
    const list = document.createElement('ul')
    for (const r of o.reasons) list.append(el('li', '', r))
    card.append(list)

    const above = o.ladder.filter(r => r.price > o.price).slice(-ROWS_EACH_SIDE)
    const below = o.ladder.filter(r => r.price <= o.price).slice(0, ROWS_EACH_SIDE)
    const row = (r: LadderRow) => {
      const node = el('div', 'row')
      const dot = el('span', `src ${r.source}`)
      dot.title = r.source === 'yours' ? 'From your drawings' : 'Detected automatically'
      const main = el('div', 'main')
      main.append(el('div', 'title', r.label))
      const num = el('div', 'num')
      num.append(el('div', '', fmt(r.price)), el('div', `chg ${r.price > o.price ? 'up' : 'down'}`, pct(o.price, r.price)))
      node.append(dot, main, num)
      if (r.drawingId) node.addEventListener('click', () => this.opts.onPickDrawing(r.drawingId!))
      else node.style.cursor = 'default'
      return node
    }
    const now = el('div', 'row now')
    const nowMain = el('div', 'main')
    nowMain.append(el('div', 'title', 'Price now'))
    const nowNum = el('div', 'num', fmt(o.price))
    now.append(el('span', 'src'), nowMain, nowNum)

    const head = el('div', 'section-head')
    head.append(el('span', '', 'Levels around price'))
    const extra = (this.opts.sections?.(o, this.lastBars) ?? []).filter((x): x is HTMLElement => !!x)
    const scroll = panel.scrollTop
    panel.replaceChildren(
      card, ...extra, head, ...above.map(row), now, ...below.map(row),
      el('div', 'note', 'A floor is a price where falls have stopped before. A ceiling is a price where rises have stopped before. Orange dots are your own lines; grey dots are found automatically. Everything here is recalculated as the price moves. It describes the most likely next stop from the pattern so far, and patterns do break.'))
    panel.scrollTop = scroll
  }

  /** Re-render the panel without recalculating, for when side data arrives. */
  repaint(): void {
    this.renderPanel()
  }

  get current(): Outlook | null {
    return this.last
  }
}

const inTen = (p: number) => String(Math.round(p * 10))

function pct(from: number, to: number): string {
  const v = ((to - from) / from) * 100
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
}

function el(tag: string, className = '', text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

interface Story {
  headline: string
  short: string
  lines: string[]
  color: string
}

function span(bars: number, periodMs: number): string {
  const ms = bars * periodMs
  const say = (n: number, unit: string) => `about ${n} ${unit}${n === 1 ? '' : 's'}`
  if (ms < 90 * MIN) return say(Math.max(1, Math.round(ms / MIN)), 'minute')
  if (ms < 48 * 60 * MIN) return say(Math.round(ms / (60 * MIN)), 'hour')
  if (ms < 21 * 1440 * MIN) return say(Math.round(ms / (1440 * MIN)), 'day')
  if (ms < 90 * 1440 * MIN) return say(Math.round(ms / (7 * 1440 * MIN)), 'week')
  return say(Math.round(ms / (30 * 1440 * MIN)), 'month')
}

/** Turn the numbers into a few sentences anyone can follow. */
function tellStory(o: Outlook, bars: Bar[], periodMs: number, ticker: string, exact: (n: number) => string, learned: Learned | null): Story {
  const lines: string[] = []
  // Targets are zones, not exact ticks, so say them as round numbers.
  const fmt = (n: number): string => {
    if (n === o.price) return exact(n)
    const digits = Math.max(0, 2 - Math.floor(Math.log10(Math.abs(n))))
    const rounded = Number(n.toPrecision(3))
    return rounded.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  }
  const back = Math.min(30, bars.length - 1)
  const then = bars[bars.length - 1 - back].close
  const change = ((o.price - then) / then) * 100
  const moved = Math.abs(change) < 1 ? 'is roughly where it was' : `has ${change > 0 ? 'risen' : 'fallen'} ${Math.abs(change).toFixed(0)}%`
  lines.push(`${ticker} is at ${fmt(o.price)}. It ${moved} over the last ${span(back, periodMs).replace('about ', '')}.`)

  const far = (to: number) => `${Math.abs(((to - o.price) / o.price) * 100).toFixed(0)}% ${to > o.price ? 'higher' : 'lower'}`
  const above = o.ladder.filter(r => r.price > o.price).at(-1)
  const below = o.ladder.find(r => r.price <= o.price)
  let headline: string
  let short: string
  let color = NEUTRAL

  if (learned && !learned.side) {
    headline = 'No clear read right now'
    lines.push('In past cases that looked like this one, neither direction did better than chance. Chartdesk would rather say so than guess.')
    if (above && below) {
      lines.push(`The nearest levels are about ${fmt(below.price)} below and ${fmt(above.price)} above. A clean break of either is worth watching.`)
      short = `Between ${fmt(below.price)} and ${fmt(above.price)}, no edge either way.`
    } else {
      short = 'No edge either way.'
    }
  } else if ((!learned && o.biasLabel === 'Neutral') || !o.target) {
    headline = 'Moving sideways'
    lines.push('There is no clear direction right now. Buyers and sellers are roughly balanced.')
    if (above && below) {
      lines.push(`Expect it to wander between about ${fmt(below.price)} and ${fmt(above.price)} until it breaks out of one side. A break above points up; a break below points down.`)
      short = `Stuck between ${fmt(below.price)} and ${fmt(above.price)}.`
    } else {
      short = 'No clear direction yet.'
    }
  } else {
    const down = o.target.price < o.price
    color = down ? DOWN : UP
    const againstTrend = learned && o.biasLabel !== 'Neutral' && (o.biasLabel === 'Bearish') !== down
    headline = `${down ? 'Falling' : 'Rising'}, next stop around ${fmt(o.target.price)}`
    if (againstTrend) {
      headline = `${down ? 'Likely to dip' : 'Likely to bounce'} to around ${fmt(o.target.price)}`
      lines.push(`The trend is ${down ? 'up' : 'down'}, but past cases like this have more often moved against it from here.`)
    } else {
      lines.push(down
        ? 'The trend is down. Sellers are in control: each bounce runs out of steam sooner than the last.'
        : 'The trend is up. Buyers are in control: each dip gets bought sooner than the last.')
    }
    lines.push(`If that carries on, the next place it is likely to ${down ? 'find a floor and pause or bounce' : 'hit a ceiling and pause or pull back'} is around ${fmt(o.target.price)}, which is ${far(o.target.price)}. At the current speed that is ${span(o.target.bars, periodMs)} away.`)
    if (down && o.rsi < 30) lines.push('It has dropped a long way very quickly, so a short bounce upward before any further fall would be normal.')
    if (!down && o.rsi > 70) lines.push('It has climbed a long way very quickly, so a short dip before any further rise would be normal.')
    if (o.invalidation) {
      lines.push(`This view stops being right if price ${down ? 'climbs back above' : 'drops back below'} ${fmt(o.invalidation.price)} (${far(o.invalidation.price)}). That would mean the ${down ? 'fall' : 'rise'} has probably run its course.`)
    }
    const side = down ? o.sides.down : o.sides.up
    if (learned?.side) {
      lines.push(`In similar past cases, price got there before the "wrong if" level about ${inTen(learned.p)} times in 10. Pure chance would give about ${inTen(learned.chance)} in 10.`)
    } else if (side) {
      lines.push(`By pure chance, price gets there before the "wrong if" level about ${inTen(side.chance)} times in 10. Chartdesk has not yet learned anything that reliably beats that, so treat this as a map of levels, not a forecast.`)
    }
    short = `${far(o.target.price)}, ${span(o.target.bars, periodMs)} at this pace.`
  }
  return { headline, short, lines, color }
}
