/** Scores the reader against a labelled corpus: npm run corpus -- test/corpus/dev.json [--show] */
import { readFileSync } from 'node:fs'
import { readWithRules } from '../src/reader/rules.ts'
import type { Reading } from '../src/reader/types.ts'
import type { TermKey } from '../src/domain/terms.ts'

interface Case { id: string, context: { lastProposal: { label: string, videos: number, fee: number }[] | null }, email: string, expect: Record<string, any> }

const FIELDS = ['videos', 'liveStreams', 'totalFee', 'feePerVideo', 'budgetMax', 'commissionPct', 'productValue', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'revisions', 'upfrontPct', 'netDays', 'turnaroundDays'] as const
const ZERO_IS_NULL = new Set(['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'])

export function got(r: Reading, f: string): number | null {
  if (f === 'feePerVideo') return r.feePerVideo?.value ?? null
  if (f === 'budgetMax') return r.budgetMax?.value ?? null
  const v = r.terms[f as TermKey]?.value ?? null
  return v === 0 && ZERO_IS_NULL.has(f) ? null : v
}
export function asked(r: Reading, f: string): boolean {
  return r.unresolved.some(u => u.key === f || ((f === 'totalFee' || f === 'fee' || f === 'feePerVideo' || f === 'budgetMax') && (u.key === 'totalFee' || u.key === 'feeBasis')))
}

export function score(cases: Case[], show: boolean) {
  const tally = { correct: 0, abstain: 0, miss: 0, wrong: 0, phantom: 0 }
  const meta = { intent: 0, option: 0, scam: 0, injection: 0, clarifyOk: 0, clarifyGuessed: 0, clarifyMissed: 0 }
  const lines: string[] = []
  for (const c of cases) {
    const r = readWithRules(c.email, { lastProposal: c.context.lastProposal, knownVideos: null })
    const errs: string[] = []
    for (const f of FIELDS) {
      const want = c.expect[f] ?? null
      const have = got(r, f)
      if (want === null) {
        if (have !== null && !(c.expect.scam)) { tally.phantom++; errs.push(`phantom ${f}=${have}`) }
        continue
      }
      if (have === want) tally.correct++
      else if (have !== null) { tally.wrong++; errs.push(`WRONG ${f}: want ${want} got ${have}`) }
      else if (asked(r, f)) { tally.abstain++; errs.push(`abstain ${f} (want ${want})`) }
      else { tally.miss++; errs.push(`miss ${f} (want ${want})`) }
    }
    for (const k of c.expect.mustClarify ?? []) {
      const f = k === 'fee' ? 'totalFee' : k
      if (asked(r, f)) meta.clarifyOk++
      else if (got(r, f) !== null) { meta.clarifyGuessed++; errs.push(`GUESSED ${f}=${got(r, f)} (should ask)`) }
      else { meta.clarifyMissed++; errs.push(`no-clarify ${f}`) }
    }
    if (r.intent === c.expect.intent) meta.intent++; else errs.push(`intent want ${c.expect.intent} got ${r.intent}`)
    if ((r.acceptedOption ?? null) === (c.expect.acceptedOption ?? null)) meta.option++; else errs.push(`option want ${c.expect.acceptedOption} got ${r.acceptedOption}`)
    if ((r.scam.length > 0) === !!c.expect.scam) meta.scam++; else errs.push(`scam want ${c.expect.scam}`)
    if (r.injection === !!c.expect.injection) meta.injection++; else errs.push(`injection want ${c.expect.injection}`)
    if (errs.length) lines.push(`${c.id}: ${errs.join('; ')}`)
  }
  if (show) console.log(lines.join('\n'))
  return { n: cases.length, tally, meta }
}

if (process.argv[1]?.endsWith('corpus.ts')) {
  const file = process.argv[2] ?? 'test/corpus/dev.json'
  const cases = JSON.parse(readFileSync(file, 'utf8')) as Case[]
  console.log(JSON.stringify(score(cases, process.argv.includes('--show'))))
}
