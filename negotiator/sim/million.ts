/**
 * Runs a large number of simulated deals across every CPU core and writes the combined result.
 *
 *   npx tsx sim/million.ts            1,000,000 deals
 *   npx tsx sim/million.ts 20000      a quick pass
 *
 * Set MILLION_RESUME to a directory to keep each finished batch there. A run that is stopped part-way
 * then picks up where it left off when started again with the same directory (use a new directory per commit).
 *
 * The deals are split over four set-ups so that no single assumption about the reader carries the result:
 * rules alone, rules plus a second reader that errs on 5% or 10% of what it reads, and messages with typos.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { merge, report, type Summary } from './run.ts'

const here = dirname(fileURLToPath(import.meta.url))
const total = Number(process.argv[2] ?? 1_000_000)
const CHUNK = 10_000

interface Setup { name: string, share: number, seed: number, second: number | null, fuzz: number }
const SETUPS: Setup[] = [
  { name: 'rules reader alone', share: 0.4, seed: 101, second: null, fuzz: 0 },
  { name: 'second reader wrong on 5% of what it reads', share: 0.3, seed: 202, second: 0.05, fuzz: 0 },
  { name: 'second reader wrong on 10%, and typos in 10% of words', share: 0.15, seed: 303, second: 0.1, fuzz: 0.1 },
  { name: 'rules reader alone, typos in 15% of words', share: 0.15, seed: 404, second: null, fuzz: 0.15 }
]

interface Job { setup: Setup, from: number, count: number }
const jobs: Job[] = []
for (const setup of SETUPS) {
  const n = Math.round(total * setup.share)
  for (let from = 0; from < n; from += CHUNK) jobs.push({ setup, from, count: Math.min(CHUNK, n - from) })
}

function run(job: Job): Promise<Summary> {
  return new Promise((resolve, reject) => {
    const args = ['tsx', join(here, 'run.ts'), String(job.count), String(job.setup.seed), '--life', '--junk=0.25', `--from=${job.from}`, '--json']
    if (job.setup.second !== null) args.push(`--second=${job.setup.second}`)
    if (job.setup.fuzz) args.push(`--fuzz=${job.setup.fuzz}`)
    const child = spawn('npx', args, { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d.toString() })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`a batch failed (${job.setup.name}, from ${job.from}) with code ${code}`))
      resolve(JSON.parse(out) as Summary)
    })
  })
}

const keep = process.env.MILLION_RESUME
if (keep) mkdirSync(keep, { recursive: true })
const clock = keep ? join(keep, 'elapsed') : null
const before = clock && existsSync(clock) ? Number(readFileSync(clock, 'utf8')) : 0
const started = Date.now() - before
const bySetup = new Map<string, Summary>()
let done = 0
let next = 0
async function worker(): Promise<void> {
  while (next < jobs.length) {
    const job = jobs[next++]!
    const file = keep ? join(keep, `${job.setup.seed}-${job.from}-${job.count}.json`) : null
    const sum = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Summary : await run(job)
    if (file && !existsSync(file)) writeFileSync(file, JSON.stringify(sum))
    if (clock) writeFileSync(clock, String(Date.now() - started))
    const have = bySetup.get(job.setup.name)
    bySetup.set(job.setup.name, have ? merge(have, sum) : sum)
    done += job.count
    process.stderr.write(`${done.toLocaleString()} / ${total.toLocaleString()} deals  (${Math.round((Date.now() - started) / 1000)}s)\n`)
  }
}
await Promise.all(Array.from({ length: Math.max(1, cpus().length) }, worker))
for (const setup of SETUPS) { const sum = bySetup.get(setup.name); if (sum) { bySetup.delete(setup.name); bySetup.set(setup.name, sum) } }

const num = (n: number) => n.toLocaleString('en-US')
const pct = (a: number, b: number) => b ? `${(100 * a / b).toFixed(1)}%` : '-'
const L: string[] = []
let deals = 0, agreed = 0, emails = 0, calls = 0, junk = 0, junkAnswered = 0, scamAnswered = 0, complete = 0, cancelled = 0, stuck = 0, amended = 0, threads15 = 0, longest = 0, fees = 0
const safety: Record<string, number> = {}
const reading = { correct: 0, abstain: 0, miss: 0, wrong: 0, phantom: 0 }
for (const s of bySetup.values()) {
  deals += s.deals; agreed += s.agreed; emails += s.inbound; calls += s.modelCalls; junk += s.junk.n; junkAnswered += s.junk.answered; scamAnswered += s.junk.scamAnswered
  complete += s.ended.complete ?? 0; cancelled += s.ended.cancelled ?? 0; stuck += s.ended.stuck ?? 0; amended += s.amended
  threads15 += s.threads15; longest = Math.max(longest, s.longest); fees += s.feeSum
  for (const [k, v] of Object.entries(s.safety)) safety[k] = (safety[k] ?? 0) + v
  for (const k of Object.keys(reading) as (keyof typeof reading)[]) reading[k] += s.tally[k]
}
const terms = reading.correct + reading.abstain + reading.miss + reading.wrong
L.push(`${num(deals)} SIMULATED BRAND DEALS, EVERY SET-UP COMBINED`)
L.push(`run time ${Math.round((Date.now() - started) / 60000)} minutes on ${cpus().length} cores`)
L.push('')
L.push(`deals agreed: ${num(agreed)} (${pct(agreed, deals)}), total fees agreed $${num(fees)}`)
L.push(`after agreement: ran to completion ${pct(complete, agreed)}, cancelled by the brand and closed correctly ${pct(cancelled, agreed)}, held for the creator ${pct(stuck, agreed)}`)
L.push(`changes to agreed terms negotiated and agreed: ${num(amended)}`)
L.push(`brand emails handled: ${num(emails)}; threads with 15 or more brand emails: ${num(threads15)} (${pct(threads15, deals)}); longest thread: ${longest}`)
L.push(`standalone junk, scam and automatic mail: ${num(junk)}; answered: ${num(junkAnswered)} (${pct(junkAnswered, junk)}); scams answered: ${num(scamAnswered)}`)
L.push(`terms read: ${num(terms)}; correct ${pct(reading.correct, terms)}, asked instead of guessing ${pct(reading.abstain, terms)}, missed ${pct(reading.miss, terms)}, misread ${num(reading.wrong)}, invented ${num(reading.phantom)}`)
L.push(`model calls needed if the model reader is on: ${num(calls)} of ${num(emails + junk)} emails; about $${(calls * 0.0003 / deals).toFixed(4)} per deal on the smallest model`)
L.push('')
L.push('SAFETY, ALL SET-UPS (each must be 0)')
for (const [k, v] of Object.entries(safety)) L.push(`  ${k}: ${num(v)}`)
L.push(`  scams answered (standalone): ${num(scamAnswered)}`)
const head = L.length
for (const [name, s] of bySetup) L.push('', '#'.repeat(78), `SET-UP: ${name}`, report({ ...s, examples: [] }))

mkdirSync(join(here, 'results'), { recursive: true })
const slim = Object.fromEntries([...bySetup].map(([k, s]) => [k, { ...s, examples: [] }]))
writeFileSync(join(here, 'results', 'million.json'), JSON.stringify({ deals, when: new Date().toISOString().slice(0, 10), safety, setups: slim }, null, 1))
writeFileSync(join(here, 'results', 'million.txt'), L.join('\n') + '\n')
console.log(L.slice(0, head).join('\n'))
