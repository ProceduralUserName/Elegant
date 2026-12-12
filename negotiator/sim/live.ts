/**
 * Runs the frozen test sets through the real model reader and scores the result. Needs ANTHROPIC_API_KEY.
 *   npm run live                    both inbox sets (400 emails, about 12 cents on the default model)
 *   npm run live -- --limit=20      a quick smoke test
 * The model's answers are saved to sim/results/live-*.json, so they can be re-scored without calling again:
 *   npm run inbox -- classify test/corpus/classify-test.json --second=sim/results/live-classify.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DEFAULT_MODEL, readWithLlm } from '../src/llm/reader.ts'
import { loadSecond, scoreClassify, scoreThread } from './inbox.ts'

const arg = (k: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1]
const limit = Number(arg('limit') ?? Infinity)
if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.error('Set ANTHROPIC_API_KEY to run the live check.')
  process.exit(1)
}

async function run(kind: 'classify' | 'thread', file: string) {
  const cases = (JSON.parse(readFileSync(file, 'utf8')) as { id: string, email: string, phase?: 'negotiating' | 'agreed' }[]).slice(0, limit)
  const out: unknown[] = new Array(cases.length)
  let failed = 0
  let next = 0
  const started = Date.now()
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const i = next++
      if (i >= cases.length) return
      const c = cases[i]!
      const ctx = kind === 'thread' ? { lastProposal: null, knownVideos: null, inThread: true, phase: c.phase } : { lastProposal: null, knownVideos: null }
      const r = await readWithLlm(c.email, ctx)
      if (!r) { failed++; out[i] = null; continue }
      out[i] = { id: c.id, category: r.category, signals: r.signals, details: r.provides }
    }
  }))
  mkdirSync('sim/results', { recursive: true })
  const saved = `sim/results/live-${kind}.json`
  writeFileSync(saved, JSON.stringify(out.filter(Boolean), null, 1))
  const tmp = `sim/results/live-${kind}-cases.json`
  writeFileSync(tmp, JSON.stringify(cases))
  const second = loadSecond(saved)
  console.log(`\n${kind}: ${cases.length} emails, ${failed} calls failed, ${((Date.now() - started) / 1000).toFixed(0)}s, model ${process.env.LLM_MODEL ?? DEFAULT_MODEL}`)
  for (const mode of ['second', 'merged'] as const) {
    const r = kind === 'classify' ? scoreClassify(tmp, false, second, mode) : scoreThread(tmp, false, second, mode)
    const { matrix: _m, per: _p, ...short } = r as Record<string, unknown>
    console.log(`  ${mode === 'second' ? 'model alone' : 'rules and model merged'}: ${JSON.stringify(short)}`)
  }
}

await run('classify', 'test/corpus/classify-test.json')
await run('thread', 'test/corpus/thread-test.json')
