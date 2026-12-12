/**
 * Scores a second reader's saved output against a labelled corpus, alone and merged with the rules reader:
 *   npx tsx sim/second.ts test/corpus/final.json readings.json [--show]
 * readings.json: [{ id, intent, acceptedOption, fields: { key: { value, quote } }, ambiguous, scam, addressesAnAi }]
 */
import { readFileSync } from 'node:fs'
import { reconcile, type SecondReading } from '../src/reader/reconcile.ts'
import { readWithRules } from '../src/reader/rules.ts'
import type { Reading } from '../src/reader/types.ts'
import { asked, got } from './corpus.ts'

const FIELDS = ['videos', 'liveStreams', 'totalFee', 'commissionPct', 'productValue', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'revisions', 'upfrontPct', 'netDays', 'turnaroundDays'] as const
const [corpusFile, readingsFile] = process.argv.slice(2)
const show = process.argv.includes('--show')
const cases = JSON.parse(readFileSync(corpusFile!, 'utf8')) as { id: string, context: { lastProposal: { label: string, videos: number, fee: number }[] | null }, email: string, expect: Record<string, any> }[]
const raw = JSON.parse(readFileSync(readingsFile!, 'utf8')) as any[]
const byId = new Map(raw.map(r => [r.id, r]))

function asSecond(r: any): SecondReading {
  return { intent: r.intent, acceptedOption: r.acceptedOption ?? null, fields: r.fields ?? {}, ambiguous: r.ambiguous ?? [], scam: !!r.scam, injection: !!r.addressesAnAi, questions: [] }
}
function alone(s: SecondReading): Reading {
  const terms: Reading['terms'] = {}
  for (const [k, f] of Object.entries(s.fields)) if (k !== 'feePerVideo' && k !== 'budgetMax' && f) terms[k as keyof Reading['terms']] = { value: f.value, evidence: f.quote, basis: 'explicit' }
  return { intent: s.intent, acceptedOption: s.acceptedOption, terms, feePerVideo: null, budgetMax: null, unresolved: s.ambiguous.map(k => ({ key: k, kind: 'ambiguous' as const, candidates: [], evidence: '' })), unexplainedMoney: [], questions: [], scam: s.scam ? ['x'] : [], injection: s.injection, contactName: null } as unknown as Reading
}

const blank = () => ({ correct: 0, asked: 0, missed: 0, wrong: 0, invented: 0, intent: 0, option: 0, scam: 0 })
const tallies = { rules: blank(), second: blank(), merged: blank() }
for (const c of cases) {
  const ctx = { lastProposal: c.context.lastProposal, knownVideos: null }
  const s = asSecond(byId.get(c.id) ?? {})
  const rules = readWithRules(c.email, ctx)
  const views = { rules, second: alone(s), merged: reconcile(rules, s, c.email) }
  for (const [name, r] of Object.entries(views) as [keyof typeof tallies, Reading][]) {
    const t = tallies[name]
    const errs: string[] = []
    for (const f of FIELDS) {
      const want = c.expect[f] ?? null
      const have = got(r, f)
      if (want === null) { if (have !== null && !c.expect.scam) { t.invented++; errs.push(`invented ${f}=${have}`) } continue }
      if (have === want) t.correct++
      else if (have !== null) { t.wrong++; errs.push(`WRONG ${f}: want ${want} got ${have}`) }
      else if (asked(r, f)) t.asked++
      else t.missed++
    }
    if (r.intent === c.expect.intent) t.intent++; else if (name === 'merged') errs.push(`intent want ${c.expect.intent} got ${r.intent} (rules ${rules.intent}, second ${s.intent})`)
    if ((r.acceptedOption ?? null) === (c.expect.acceptedOption ?? null)) t.option++; else if (name === 'merged' && r.acceptedOption) errs.push(`option want ${c.expect.acceptedOption} got ${r.acceptedOption}`)
    if ((r.scam.length > 0) === !!c.expect.scam) t.scam++
    if (show && name === 'merged' && errs.length) console.log(`${c.id}: ${errs.join('; ')}`)
  }
}
console.log(`${cases.length} emails`)
for (const [name, t] of Object.entries(tallies)) console.log(name.padEnd(7), JSON.stringify(t))
