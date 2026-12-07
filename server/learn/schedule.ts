// Keeps the learning loop turning while the server runs: hourly calls and settling,
// and a fresh training run once a day.
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { runLive } from './live'
import { readStatus, ROOT } from './store'

const HOUR = 3_600_000
let child: ChildProcess | null = null

export async function startTraining(): Promise<boolean> {
  if (child) return false
  const status = await readStatus()
  // A run marked as running that this server did not start is left over from a crash.
  if (status.running && status.startedAt && Date.now() - status.startedAt < HOUR) return false
  child = spawn(process.execPath, [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), 'server/learn/train.ts'], {
    cwd: ROOT,
    env: process.env,
    stdio: 'ignore'
  })
  child.on('exit', code => {
    console.log(`  learn: training finished${code ? ` with error code ${code}` : ''}`)
    child = null
  })
  return true
}

export const trainingRunning = () => child !== null

async function tick(): Promise<void> {
  try {
    await runLive(msg => console.log(`  ${msg}`))
    const status = await readStatus()
    if (!status.finishedAt || Date.now() - status.finishedAt > 23 * HOUR) await startTraining()
  } catch (err) {
    console.log(`  learn: ${(err as Error).message}`)
  }
}

export function startSchedule(): void {
  setTimeout(() => void tick(), 30_000)
  setInterval(() => void tick(), HOUR)
}
