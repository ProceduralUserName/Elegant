/**
 * Trains the inbox classifier in src/reader/learned.ts.
 *   npx tsx sim/train-classifier.ts            cross-check by leaving each author's emails out in turn, then write the weights
 *   npx tsx sim/train-classifier.ts --check    cross-check only
 * Training mail: test/corpus/train/*.json ({email, category}) plus the two classify tuning sets.
 * The frozen test set (classify-test.json) is never read here.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanBody } from '../src/reader/text.ts'
import { ruleEvidence } from '../src/reader/classify.ts'
import { CATEGORIES, features, score, type Weights } from '../src/reader/learned.ts'
import type { Category } from '../src/reader/types.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
interface Doc { feats: string[], y: number, group: string }

function load(): Doc[] {
  const docs: Doc[] = []
  const add = (email: string, category: string, group: string) => {
    const y = CATEGORIES.indexOf(category as Category)
    if (y < 0 || typeof email !== 'string' || email.trim().length < 3) return
    docs.push({ feats: features(email, ruleEvidence(email, cleanBody(email).body)), y, group })
  }
  const dir = join(root, 'test/corpus/train')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.json'))) {
    for (const x of JSON.parse(readFileSync(join(dir, f), 'utf8'))) add(x.email, x.category, f.split('-')[0]!)
  }
  for (const f of ['classify-dev.json', 'classify-dev2.json']) {
    for (const x of JSON.parse(readFileSync(join(root, 'test/corpus', f), 'utf8'))) add(x.email, x.expect.category, f)
  }
  return docs
}

function train(docs: Doc[], epochs = 40, l2 = 2e-4): Weights {
  const df = new Map<string, number>()
  for (const d of docs) for (const f of d.feats) df.set(f, (df.get(f) ?? 0) + 1)
  const K = CATEGORIES.length
  const w: Record<string, number[]> = {}
  const g2: Record<string, number[]> = {}
  for (const [f, n] of df) if (n >= 2 || f.startsWith('rule:')) { w[f] = new Array(K).fill(0); g2[f] = new Array(K).fill(1e-6) }
  const weights: Weights = { bias: new Array(K).fill(0), w }
  const bg2 = new Array(K).fill(1e-6)
  const order = docs.map((_, i) => i)
  let seed = 12345
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const lr = 0.5
  for (let e = 0; e < epochs; e++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!] }
    for (const i of order) {
      const d = docs[i]!
      const p = score(weights, d.feats)
      const scale = 1 / Math.sqrt(d.feats.length || 1)
      for (let k = 0; k < K; k++) {
        const err = p[k]! - (k === d.y ? 1 : 0)
        bg2[k] += err * err
        weights.bias[k]! -= lr * err / Math.sqrt(bg2[k])
        for (const f of d.feats) {
          const wf = w[f]
          if (!wf) continue
          const g = err * scale + l2 * wf[k]!
          g2[f]![k]! += g * g
          wf[k]! -= lr * g / Math.sqrt(g2[f]![k]!)
        }
      }
    }
  }
  return weights
}

const docs = load()
const groups = [...new Set(docs.map(d => d.group))]
console.log(`${docs.length} emails from ${groups.length} sources: ${CATEGORIES.map((c, k) => `${c} ${docs.filter(d => d.y === k).length}`).join(', ')}`)

// leave one source out: every email is scored by a model that never saw its author's writing
const held: { y: number, p: number[] }[] = []
for (const g of groups) {
  const model = train(docs.filter(d => d.group !== g))
  const test = docs.filter(d => d.group === g)
  let ok = 0
  for (const d of test) { const p = score(model, d.feats); held.push({ y: d.y, p }); if (p.indexOf(Math.max(...p)) === d.y) ok++ }
  console.log(`  left out ${g}: ${(100 * ok / test.length).toFixed(1)}% of ${test.length}`)
}
const acc = held.filter(h => h.p.indexOf(Math.max(...h.p)) === h.y).length / held.length
console.log(`held-out accuracy ${(100 * acc).toFixed(1)}%`)
for (const t of [0.5, 0.6, 0.7, 0.8, 0.9, 0.95]) {
  const sure = held.filter(h => Math.max(...h.p) >= t)
  const wrong = sure.filter(h => h.p.indexOf(Math.max(...h.p)) !== h.y)
  const answered = sure.filter(h => h.p.indexOf(Math.max(...h.p)) === 0 && h.y !== 0)
  const scams = answered.filter(h => h.y === 1)
  const deals = held.filter(h => h.y === 0)
  const dealsSure = deals.filter(h => h.p[0]! >= t)
  console.log(`  sure at ${t}: ${(100 * sure.length / held.length).toFixed(0)}% of mail, ${wrong.length} wrong (${(100 * wrong.length / (sure.length || 1)).toFixed(1)}%), junk taken for a deal ${answered.length} (scams ${scams.length}), real deals passed ${(100 * dealsSure.length / deals.length).toFixed(0)}%`)
}

if (!process.argv.includes('--check')) {
  const model = train(docs)
  // drop weights too small to matter and round the rest: the file stays small and diffs stay readable
  const w: Record<string, number[]> = {}
  for (const [f, v] of Object.entries(model.w)) if (v.some(x => Math.abs(x) >= 0.05)) w[f] = v.map(x => Math.round(x * 1000) / 1000)
  const out: Weights = { bias: model.bias.map(x => Math.round(x * 1000) / 1000), w }
  const file = join(root, 'src/reader/learned-weights.json')
  writeFileSync(file, JSON.stringify(out))
  console.log(`wrote ${Object.keys(w).length} features to ${file}`)
}
