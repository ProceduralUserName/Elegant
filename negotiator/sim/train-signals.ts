/**
 * Trains the in-thread signal reader in src/reader/learned.ts: one yes/no model per signal.
 *   npx tsx sim/train-signals.ts            cross-check by leaving each author out in turn, then write the weights
 *   npx tsx sim/train-signals.ts --check    cross-check only
 * Training mail: test/corpus/train-thread/*.json ({email, phase, signals}) plus the two thread tuning sets.
 * The frozen test set (thread-test.json) is never read here.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LEARNED_SIGNALS, signalFeatures, type SignalWeights } from '../src/reader/learned.ts'
import { readSignalsByRules } from '../src/reader/signals.ts'
import { cleanBody } from '../src/reader/text.ts'
import type { Signal } from '../src/reader/types.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
interface Doc { feats: string[], y: Set<string>, rules: Set<string>, group: string }

function load(): Doc[] {
  const docs: Doc[] = []
  const add = (email: string, phase: string, signals: string[], group: string) => {
    if (typeof email !== 'string' || email.trim().length < 2 || !Array.isArray(signals)) return
    const ph = phase === 'negotiating' ? 'negotiating' : 'agreed'
    const rules = readSignalsByRules(cleanBody(email).body, email, ph).signals
    docs.push({ feats: signalFeatures(email, ph, rules), y: new Set(signals), rules: new Set(rules), group })
  }
  const dir = join(root, 'test/corpus/train-thread')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.json'))) for (const x of JSON.parse(readFileSync(join(dir, f), 'utf8'))) add(x.email, x.phase, x.signals, f.split('-')[0]!)
  for (const f of ['thread-dev.json', 'thread-dev2.json', 'thread-dev3.json']) for (const x of JSON.parse(readFileSync(join(root, 'test/corpus', f), 'utf8'))) add(x.email, x.phase, x.expect.signals, f)
  return docs
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z))
function prob(w: Record<string, number>, bias: number, feats: string[]): number {
  let z = bias
  const scale = 1 / Math.sqrt(feats.length || 1)
  for (const f of feats) { const v = w[f]; if (v) z += v * scale }
  return sigmoid(z)
}

function trainOne(docs: Doc[], signal: string, vocab: Set<string>, epochs = 30, l2 = 2e-4): { w: Record<string, number>, bias: number } {
  const w: Record<string, number> = {}
  const g2: Record<string, number> = {}
  let bias = 0
  let bg2 = 1e-6
  const order = docs.map((_, i) => i)
  let seed = 777
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  for (let e = 0; e < epochs; e++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!] }
    for (const i of order) {
      const d = docs[i]!
      const err = prob(w, bias, d.feats) - (d.y.has(signal) ? 1 : 0)
      const scale = 1 / Math.sqrt(d.feats.length || 1)
      bg2 += err * err
      bias -= 0.5 * err / Math.sqrt(bg2)
      for (const f of d.feats) {
        if (!vocab.has(f)) continue
        const g = err * scale + l2 * (w[f] ?? 0)
        g2[f] = (g2[f] ?? 1e-6) + g * g
        w[f] = (w[f] ?? 0) - 0.5 * g / Math.sqrt(g2[f]!)
      }
    }
  }
  return { w, bias }
}

function vocabOf(docs: Doc[]): Set<string> {
  const df = new Map<string, number>()
  for (const d of docs) for (const f of d.feats) df.set(f, (df.get(f) ?? 0) + 1)
  return new Set([...df].filter(([f, n]) => n >= 2 || f.startsWith('rule:')).map(([f]) => f))
}

const docs = load()
const groups = [...new Set(docs.map(d => d.group))]
console.log(`${docs.length} emails from ${groups.length} sources`)

// leave one source out
const heldP: Record<string, number>[] = docs.map(() => ({}))
for (const g of groups) {
  const train = docs.filter(d => d.group !== g)
  const vocab = vocabOf(train)
  for (const s of LEARNED_SIGNALS) {
    const m = trainOne(train, s, vocab)
    docs.forEach((d, i) => { if (d.group === g) heldP[i]![s] = prob(m.w, m.bias, d.feats) })
  }
}
const pr = (pred: (d: Doc, i: number, s: string) => boolean) => {
  let tp = 0, fp = 0, fn = 0
  docs.forEach((d, i) => { for (const s of LEARNED_SIGNALS) { const want = d.y.has(s), have = pred(d, i, s); if (want && have) tp++; else if (have) fp++; else if (want) fn++ } })
  return `precision ${(tp / (tp + fp)).toFixed(3)} recall ${(tp / (tp + fn)).toFixed(3)}`
}
console.log(`rules alone:                 ${pr((d, _i, s) => d.rules.has(s))}`)
for (const t of [0.5, 0.6, 0.7, 0.8]) console.log(`learned alone at ${t}:        ${pr((_d, i, s) => heldP[i]![s]! >= t)}`)
for (const [hi, lo] of [[0.6, 0.1], [0.7, 0.1], [0.7, 0.2], [0.8, 0.15], [0.8, 0.3]] as const) console.log(`add at ${hi}, drop below ${lo}:   ${pr((d, i, s) => heldP[i]![s]! >= hi || (d.rules.has(s) && heldP[i]![s]! >= lo))}`)
for (const s of LEARNED_SIGNALS) {
  let tp = 0, fp = 0, fn = 0
  docs.forEach((d, i) => { const want = d.y.has(s), have = heldP[i]![s]! >= 0.7 || (d.rules.has(s) && heldP[i]![s]! >= 0.2); if (want && have) tp++; else if (have) fp++; else if (want) fn++ })
  console.log(`  ${s.padEnd(18)} precision ${(tp / (tp + fp || 1)).toFixed(2)} recall ${(tp / (tp + fn || 1)).toFixed(2)} (${tp + fn} cases)`)
}

console.log('rule hits the trained reader would drop (below 0.1): right to drop / wrong to drop')
for (const s of LEARNED_SIGNALS) {
  let good = 0, bad = 0
  docs.forEach((d, i) => { if (d.rules.has(s) && heldP[i]![s]! < 0.1) { if (d.y.has(s)) bad++; else good++ } })
  console.log(`  ${s.padEnd(18)} ${good} / ${bad}`)
}

if (!process.argv.includes('--check')) {
  const vocab = vocabOf(docs)
  const out: SignalWeights = {}
  for (const s of LEARNED_SIGNALS) {
    const m = trainOne(docs, s, vocab)
    const w: Record<string, number> = {}
    for (const [f, v] of Object.entries(m.w)) if (Math.abs(v) >= 0.05) w[f] = Math.round(v * 1000) / 1000
    out[s as Signal] = { bias: Math.round(m.bias * 1000) / 1000, w }
  }
  const file = join(root, 'src/reader/learned-signals.json')
  writeFileSync(file, JSON.stringify(out))
  console.log(`wrote ${file}`)
}
