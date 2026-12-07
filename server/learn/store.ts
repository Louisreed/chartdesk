// Files behind the learning loop, all under data/learn:
//   live/YYYY-MM.json  every call the server made, with its features and how it turned out
//   models/vN.json     every trained model with its test results, adopted or not
//   current.json       the adopted model the app uses
//   status.json        when training last ran and how it went
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Model, Outcome } from '../../src/learn/model'
import type { Source, Timeframe } from '../../src/api'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const DATA = process.env.CHARTDESK_DATA ?? path.join(ROOT, 'data')
export const LEARN = path.join(DATA, 'learn')
const LIVE = path.join(LEARN, 'live')
const MODELS = path.join(LEARN, 'models')
const CURRENT = path.join(LEARN, 'current.json')
const STATUS = path.join(LEARN, 'status.json')
const DRAWINGS = path.join(DATA, 'drawings')
const STATE = path.join(DATA, 'state.json')

/** Timeframes the loop watches and learns on. */
export const LEARN_TFS: Timeframe[] = ['1h', '4h', '1D']

export interface LiveCall {
  id: string
  key: string
  tf: Timeframe
  /** open time of the closed bar the call was made on */
  at: number
  madeAt: number
  dir: 1 | -1
  price: number
  target: number
  stop: number
  eta: number
  chance: number
  targetKind: string
  /** model odds at the time, if a model was adopted */
  p: number | null
  model: number | null
  /** true if this was the side the app showed (model pick, or the plain bias without a model) */
  chosen: boolean
  featureVersion: number
  x: number[]
  outcome: Outcome
  resolvedAt?: number
  barsTaken?: number
}

export interface TrainStatus {
  running: boolean
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  lastVersion: number | null
  progress: string
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch (err: any) {
    if (err?.code === 'ENOENT') return fallback
    throw err
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value))
  await fs.rename(tmp, file)
}

// ------------------------------ live calls ------------------------------

const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)

export async function readLive(): Promise<LiveCall[]> {
  let names: string[] = []
  try {
    names = (await fs.readdir(LIVE)).filter(n => /^\d{4}-\d{2}\.json$/.test(n)).sort()
  } catch { /* nothing logged yet */ }
  const parts = await Promise.all(names.map(n => readJson<LiveCall[]>(path.join(LIVE, n), [])))
  return parts.flat()
}

/** Write calls back, grouped into one file per month of the call. */
export async function writeLive(calls: LiveCall[]): Promise<void> {
  const byMonth = new Map<string, LiveCall[]>()
  for (const c of calls) {
    const m = monthOf(c.madeAt)
    if (!byMonth.has(m)) byMonth.set(m, [])
    byMonth.get(m)!.push(c)
  }
  for (const [m, list] of byMonth) await writeJson(path.join(LIVE, `${m}.json`), list)
}

// ------------------------------ models ------------------------------

export async function readModels(): Promise<Model[]> {
  let names: string[] = []
  try {
    names = (await fs.readdir(MODELS)).filter(n => /^v\d+\.json$/.test(n))
  } catch { /* none yet */ }
  const models = await Promise.all(names.map(n => readJson<Model | null>(path.join(MODELS, n), null)))
  return models.filter((m): m is Model => !!m).sort((a, b) => a.version - b.version)
}

export async function saveModel(model: Model): Promise<void> {
  await writeJson(path.join(MODELS, `v${model.version}.json`), model)
  if (model.adopted) await writeJson(CURRENT, model)
}

export const readCurrent = () => readJson<Model | null>(CURRENT, null)

export async function readStatus(): Promise<TrainStatus> {
  return readJson<TrainStatus>(STATUS, { running: false, startedAt: null, finishedAt: null, error: null, lastVersion: null, progress: '' })
}

export const writeStatus = (s: TrainStatus) => writeJson(STATUS, s)

// ------------------------------ universe ------------------------------

export interface Series {
  source: Source
  ticker: string
  key: string
}

/** The watchlist plus any symbol with drawings. */
export async function universe(): Promise<Series[]> {
  const state = await readJson<{ watchlist?: Array<{ source: Source; ticker: string }> }>(STATE, {})
  const out = new Map<string, Series>()
  for (const s of state.watchlist ?? []) out.set(`${s.source}:${s.ticker}`, { source: s.source, ticker: s.ticker, key: `${s.source}:${s.ticker}` })
  try {
    for (const n of await fs.readdir(DRAWINGS)) {
      if (!n.endsWith('.json')) continue
      const f = await readJson<{ key?: string; drawings?: unknown[] } | null>(path.join(DRAWINGS, n), null)
      if (!f?.key || !f.drawings?.length || out.has(f.key)) continue
      const i = f.key.indexOf(':')
      out.set(f.key, { source: f.key.slice(0, i) as Source, ticker: f.key.slice(i + 1), key: f.key })
    }
  } catch { /* no drawings */ }
  return [...out.values()]
}

export async function drawingsFor(key: string): Promise<any[]> {
  const safe = key.replace(/[^A-Za-z0-9._-]/g, c => `~${c.charCodeAt(0).toString(16)}`)
  const f = await readJson<{ drawings?: any[] } | null>(path.join(DRAWINGS, `${safe}.json`), null)
  return f?.drawings ?? []
}
