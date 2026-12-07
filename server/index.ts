import express from 'express'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import * as providers from './providers'
import * as context from './context'
import * as learn from './learn/store'
import type { LiveCall } from './learn/store'
import { runLive } from './learn/live'
import { startSchedule, startTraining, trainingRunning } from './learn/schedule'
import { FEATURE_VERSION } from '../src/learn/model'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA = process.env.CHARTDESK_DATA ?? path.join(ROOT, 'data')
const DRAWINGS = path.join(DATA, 'drawings')
const BACKUPS = path.join(DATA, 'backups')
const STATE_FILE = path.join(DATA, 'state.json')
const PORT = Number(process.env.PORT ?? 5180)
const KEEP_BACKUPS = 30

// ------------------------------- storage -------------------------------

function fileForKey(key: string): string {
  // Readable, filesystem-safe name. The real key lives inside the file.
  const safe = key.replace(/[^A-Za-z0-9._-]/g, c => `~${c.charCodeAt(0).toString(16)}`)
  return path.join(DRAWINGS, `${safe}.json`)
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch (err: any) {
    if (err?.code === 'ENOENT') return fallback
    throw err
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 1))
  await fs.rename(tmp, file)
}

interface DrawingFile {
  key: string
  symbol?: unknown
  updatedAt: number
  drawings: Array<{ id: string } & Record<string, unknown>>
}

async function allDrawingFiles(): Promise<DrawingFile[]> {
  const names = (await fs.readdir(DRAWINGS)).filter(n => n.endsWith('.json'))
  const files = await Promise.all(names.map(n => readJson<DrawingFile | null>(path.join(DRAWINGS, n), null)))
  return files.filter((f): f is DrawingFile => !!f && typeof f.key === 'string' && Array.isArray(f.drawings))
}

/** One dated snapshot of everything per day the app is started. */
async function dailyBackup(): Promise<void> {
  const day = new Date().toISOString().slice(0, 10)
  const dest = path.join(BACKUPS, day)
  if (existsSync(dest)) return
  const hasDrawings = (await fs.readdir(DRAWINGS)).length > 0
  if (!hasDrawings && !existsSync(STATE_FILE)) return
  await fs.mkdir(dest, { recursive: true })
  await fs.cp(DRAWINGS, path.join(dest, 'drawings'), { recursive: true })
  if (existsSync(STATE_FILE)) await fs.copyFile(STATE_FILE, path.join(dest, 'state.json'))
  const old = (await fs.readdir(BACKUPS)).sort().slice(0, -KEEP_BACKUPS)
  await Promise.all(old.map(d => fs.rm(path.join(BACKUPS, d), { recursive: true, force: true })))
}

// --------------------------------- app ---------------------------------

await fs.mkdir(DRAWINGS, { recursive: true })
await fs.mkdir(BACKUPS, { recursive: true })
await dailyBackup().catch(err => console.warn('Backup skipped:', err.message))

const app = express()
app.use(express.json({ limit: '50mb' }))

const wrap = (fn: (req: express.Request, res: express.Response) => Promise<void>) =>
  (req: express.Request, res: express.Response) => {
    fn(req, res).catch(err => {
      res.status(502).json({ error: String(err?.message ?? err) })
    })
  }

app.get('/api/search', wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim()
  res.json(q ? await providers.search(q) : [])
}))

app.get('/api/symbol', wrap(async (req, res) => {
  res.json(await providers.symbolInfo(String(req.query.source), String(req.query.ticker)))
}))

app.get('/api/bars', wrap(async (req, res) => {
  const tf = req.query.tf
  if (!providers.isTimeframe(tf)) {
    res.status(400).json({ error: `Unsupported timeframe ${String(tf)}` })
    return
  }
  const to = req.query.to ? Number(req.query.to) : null
  const limit = Math.max(1, Math.min(20000, Number(req.query.limit ?? 1000)))
  res.json(await providers.bars(String(req.query.source), String(req.query.ticker), tf, to, limit, req.query.tail === '1'))
}))

app.get('/api/quotes', wrap(async (req, res) => {
  const keys = String(req.query.keys ?? '').split(',').filter(Boolean)
  res.json(await providers.quotes(keys))
}))

// ------------------------------ market context ------------------------------

app.get('/api/derivatives', wrap(async (req, res) => {
  const tf = req.query.tf
  if (!providers.isTimeframe(tf)) {
    res.status(400).json({ error: `Unsupported timeframe ${String(tf)}` })
    return
  }
  res.json(await context.derivatives(String(req.query.ticker), tf))
}))

app.get('/api/fear-greed', wrap(async (_req, res) => {
  res.json(await context.fearGreed())
}))

app.get('/api/depth', wrap(async (req, res) => {
  res.json(await context.depth(String(req.query.ticker)))
}))

app.get('/api/liquidations', wrap(async (req, res) => {
  res.json(await context.liquidations(String(req.query.base)))
}))

app.get('/api/calendar', wrap(async (_req, res) => {
  res.json(await context.calendar())
}))

// ------------------------------ learning loop ------------------------------

app.get('/api/learn/model', wrap(async (_req, res) => {
  const model = await learn.readCurrent()
  res.json(model && model.featureVersion === FEATURE_VERSION ? model : null)
}))

interface Tally { hits: number; misses: number; expired: number; open: number; chance: number }
const tally = (calls: LiveCall[]): Tally => {
  const t = { hits: 0, misses: 0, expired: 0, open: 0, chance: 0 }
  for (const c of calls) {
    if (c.outcome === 'hit') t.hits++
    else if (c.outcome === 'miss') t.misses++
    else if (c.outcome === 'expired') t.expired++
    else t.open++
    if (c.outcome === 'hit' || c.outcome === 'miss') t.chance += c.chance
  }
  const decided = t.hits + t.misses
  t.chance = decided ? t.chance / decided : 0
  return t
}

app.get('/api/learn/series', wrap(async (req, res) => {
  const key = String(req.query.key ?? '')
  const tf = String(req.query.tf ?? '')
  const calls = (await learn.readLive()).filter(c => c.key === key && c.tf === tf && c.chosen)
  res.json(tally(calls))
}))

app.get('/api/learn/summary', wrap(async (_req, res) => {
  const [models, current, status, live] = await Promise.all([learn.readModels(), learn.readCurrent(), learn.readStatus(), learn.readLive()])
  const shown = live.filter(c => c.chosen)
  const series = new Map<string, LiveCall[]>()
  for (const c of shown) {
    const k = `${c.key}|${c.tf}`
    if (!series.has(k)) series.set(k, [])
    series.get(k)!.push(c)
  }
  const WEEK = 7 * 86_400_000
  const weeks = new Map<number, LiveCall[]>()
  for (const c of shown) {
    if (c.outcome !== 'hit' && c.outcome !== 'miss') continue
    const w = Math.floor((c.resolvedAt ?? c.madeAt) / WEEK) * WEEK
    if (!weeks.has(w)) weeks.set(w, [])
    weeks.get(w)!.push(c)
  }
  res.json({
    current: current?.version ?? null,
    status: { ...status, running: trainingRunning() || status.running },
    models: models.map(({ mean: _m, std: _s, weights: _w, ...rest }) => rest).reverse(),
    live: {
      all: tally(shown),
      yours: tally(live.filter(c => c.targetKind === 'yours')),
      total: live.length,
      firstAt: live.reduce((m, c) => Math.min(m, c.madeAt), Infinity),
      series: [...series].map(([k, calls]) => ({ key: k.split('|')[0], tf: k.split('|')[1], ...tally(calls) }))
        .sort((a, b) => a.key.localeCompare(b.key) || a.tf.localeCompare(b.tf)),
      weekly: [...weeks].sort((a, b) => a[0] - b[0]).slice(-26).map(([week, calls]) => ({ week, ...tally(calls) }))
    }
  })
}))

app.post('/api/learn/train', wrap(async (_req, res) => {
  res.json({ started: await startTraining() })
}))

app.post('/api/learn/run', wrap(async (_req, res) => {
  res.json(await runLive())
}))

app.get('/api/state', wrap(async (_req, res) => {
  res.json(await readJson<Record<string, unknown>>(STATE_FILE, {}))
}))

app.put('/api/state', wrap(async (req, res) => {
  await writeJsonAtomic(STATE_FILE, req.body ?? {})
  res.json({ ok: true })
}))

app.get('/api/drawings', wrap(async (_req, res) => {
  const files = await allDrawingFiles()
  res.json(
    files
      .filter(f => f.drawings.length > 0)
      .map(f => ({ key: f.key, symbol: f.symbol ?? null, count: f.drawings.length, updatedAt: f.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  )
}))

app.get('/api/drawings/:key', wrap(async (req, res) => {
  const key = String(req.params.key)
  const file = await readJson<DrawingFile | null>(fileForKey(key), null)
  res.json(file?.drawings ?? [])
}))

app.put('/api/drawings/:key', wrap(async (req, res) => {
  const key = String(req.params.key)
  const drawings = req.body?.drawings
  if (!Array.isArray(drawings)) {
    res.status(400).json({ error: 'drawings must be an array' })
    return
  }
  const file: DrawingFile = { key, symbol: req.body.symbol, updatedAt: Date.now(), drawings }
  await writeJsonAtomic(fileForKey(key), file)
  res.json({ ok: true, count: drawings.length })
}))

app.get('/api/export', wrap(async (_req, res) => {
  const files = await allDrawingFiles()
  res.json({
    app: 'chartdesk',
    version: 1,
    exportedAt: new Date().toISOString(),
    state: await readJson<Record<string, unknown>>(STATE_FILE, {}),
    drawings: files
  })
}))

app.post('/api/import', wrap(async (req, res) => {
  const incoming = req.body?.drawings
  if (!Array.isArray(incoming)) {
    res.status(400).json({ error: 'Not a Chartdesk export: missing drawings array' })
    return
  }
  let added = 0
  for (const inc of incoming as DrawingFile[]) {
    if (!inc || typeof inc.key !== 'string' || !Array.isArray(inc.drawings)) continue
    const file = fileForKey(inc.key)
    const current = await readJson<DrawingFile | null>(file, null)
    const merged = current?.drawings ?? []
    const ids = new Set(merged.map(d => d.id))
    for (const d of inc.drawings) {
      if (!d || typeof d.id !== 'string' || ids.has(d.id)) continue
      merged.push(d)
      ids.add(d.id)
      added++
    }
    await writeJsonAtomic(file, { key: inc.key, symbol: inc.symbol ?? current?.symbol, updatedAt: Date.now(), drawings: merged })
  }
  res.json({ ok: true, added })
}))

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

const vite = await createViteServer({
  root: ROOT,
  server: { middlewareMode: true },
  appType: 'spa',
  logLevel: 'warn'
})
app.use(vite.middlewares)

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Chartdesk is running at http://localhost:${PORT}\n  Drawings are saved in ${DRAWINGS}\n`)
  if (process.env.CHARTDESK_LEARN !== 'off') startSchedule()
})
