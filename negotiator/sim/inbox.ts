/**
 * Scores the inbox classifier and the signal reader against labelled corpora:
 *   npx tsx sim/inbox.ts classify test/corpus/classify-dev.json [--show]
 *   npx tsx sim/inbox.ts thread   test/corpus/thread-dev.json   [--show]
 * Add --second=<file.json> (saved output of the model reader, an array of {id, category, signals, details})
 * and --mode=second|merged to score the model reader alone or the two readers merged.
 */
import { readFileSync } from 'node:fs'
import { reconcile, type SecondReading } from '../src/reader/reconcile.ts'
import { readWithRules } from '../src/reader/rules.ts'
import type { Category, Details, Signal } from '../src/reader/types.ts'

export type Mode = 'rules' | 'second' | 'merged'
type Saved = Record<string, { category: Category, signals: Signal[], details: Details }>
export function loadSecond(file: string | undefined): Saved | null {
  if (!file) return null
  const out: Saved = {}
  for (const x of JSON.parse(readFileSync(file, 'utf8'))) out[x.id] = x
  return out
}
function read(email: string, ctx: Parameters<typeof readWithRules>[1], saved: Saved[string] | undefined, mode: Mode) {
  const rules = readWithRules(email, ctx)
  if (mode === 'rules' || !saved) return rules
  const provides = Object.fromEntries(Object.entries(saved.details ?? {}).filter(([, v]) => v)) as Details
  if (mode === 'second') return { ...rules, category: saved.category, categoryConfidence: 'high' as const, signals: saved.signals ?? [], provides }
  const second: SecondReading = { intent: rules.intent, acceptedOption: rules.acceptedOption, fields: {}, ambiguous: [], scam: saved.category === 'scam', injection: false, questions: [], category: saved.category, signals: saved.signals ?? [], provides }
  return reconcile(rules, second, email)
}

const CATEGORIES: Category[] = ['deal', 'scam', 'spam', 'auto', 'other']

export function scoreClassify(file: string, show: boolean, saved: Saved | null = null, mode: Mode = 'rules') {
  const cases = JSON.parse(readFileSync(file, 'utf8')) as { id: string, email: string, expect: { category: Category }, note?: string }[]
  const matrix: Record<string, Record<string, number>> = {}
  for (const a of CATEGORIES) { matrix[a] = {}; for (const b of CATEGORIES) matrix[a]![b] = 0 }
  let right = 0
  let lowRight = 0
  let lowWrong = 0
  const sureWrong: Record<string, number> = {}
  const errors: string[] = []
  for (const c of cases) {
    const r = read(c.email, { lastProposal: null, knownVideos: null }, saved?.[c.id], mode)
    matrix[c.expect.category]![r.category]!++
    const ok = r.category === c.expect.category
    if (ok) { right++; if (r.categoryConfidence === 'low') lowRight++ } else {
      if (r.categoryConfidence === 'low') lowWrong++
      else sureWrong[`${c.expect.category}>${r.category}`] = (sureWrong[`${c.expect.category}>${r.category}`] ?? 0) + 1
      errors.push(`${c.id} want ${c.expect.category} got ${r.category}${r.categoryConfidence === 'low' ? ' (unsure)' : ''} [${r.categoryReasons.join(', ')}] ${c.note ?? ''}\n    ${c.email.replace(/\s+/g, ' ').slice(0, 260)}`)
    }
  }
  // the two errors that cost the most
  const dealsDropped = cases.filter(c => c.expect.category === 'deal').length - matrix.deal!.deal!
  const junkAnswered = (['scam', 'spam', 'auto', 'other'] as Category[]).reduce((n, k) => n + matrix[k]!.deal!, 0)
  const scamAnswered = matrix.scam!.deal!
  if (show) console.log(errors.join('\n'))
  return { n: cases.length, right, accuracy: +(right / cases.length).toFixed(4), dealsDropped, junkAnswered, scamAnswered, sure: cases.length - lowRight - lowWrong, sureRight: right - lowRight, sureWrong, unsure: lowRight + lowWrong, unsureButRight: lowRight, matrix }
}

const SIGNALS: Signal[] = ['stall', 'call_request', 'attachment', 'thanks', 'contract_sent', 'contract_signed', 'product_shipped', 'payment_sent', 'brief_sent', 'revision_request', 'content_approved', 'change_terms', 'cancel', 'chase', 'unsubscribe', 'hostile', 'handoff', 'non_english']
const DETAIL_KEYS: (keyof Details)[] = ['legalName', 'signerName', 'signerEmail', 'billingEmail', 'trackingNumber', 'postDate']
const norm = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9@]/g, '')

export function scoreThread(file: string, show: boolean, saved: Saved | null = null, mode: Mode = 'rules') {
  const cases = JSON.parse(readFileSync(file, 'utf8')) as { id: string, phase: 'negotiating' | 'agreed', email: string, expect: { signals: Signal[], provides: Details, questions: number }, note?: string }[]
  const per: Record<string, { tp: number, fp: number, fn: number }> = {}
  for (const s of SIGNALS) per[s] = { tp: 0, fp: 0, fn: 0 }
  const details = { right: 0, missed: 0, wrong: 0, invented: 0 }
  const held = { real: 0, false: 0 }
  const errors: string[] = []
  for (const c of cases) {
    const r = read(c.email, { lastProposal: null, knownVideos: null, inThread: true, phase: c.phase }, saved?.[c.id], mode)
    // "thanks" is scored only where it matters: a message that is nothing but a pleasantry
    const pure = (list: Signal[], questions: number) => list.includes('thanks') && questions === 0 && list.every(x => x === 'thanks' || x === 'non_english')
    const wantThanks = pure(c.expect.signals, c.expect.questions)
    const haveThanks = pure(r.signals, 0)
    const errs: string[] = []
    for (const s of SIGNALS) {
      const want = s === 'thanks' ? wantThanks : c.expect.signals.includes(s)
      // before terms are agreed, a brand that walks away is read as a rejection, which closes the deal the same way
      const have = s === 'thanks' ? haveThanks : r.signals.includes(s) || (s === 'cancel' && c.phase === 'negotiating' && r.intent === 'reject')
      // a deal-ending signal only one reader saw is not acted on; the message is held for a person
      if (r.contested.includes(s)) { held[want ? 'real' : 'false']++; continue }
      if (want && have) per[s]!.tp++
      else if (want) { per[s]!.fn++; errs.push(`missed ${s}`) } else if (have) { per[s]!.fp++; errs.push(`false ${s}`) }
    }
    for (const k of DETAIL_KEYS) {
      const want = c.expect.provides?.[k]
      const have = r.provides[k]
      if (want && have && (norm(have) === norm(want) || (k === 'postDate' && (norm(want).includes(norm(have)) || norm(have).includes(norm(want)))))) details.right++
      else if (want && have) { details.wrong++; errs.push(`WRONG ${k}: want "${want}" got "${have}"`) } else if (want) { details.missed++; errs.push(`missed ${k} "${want}"`) } else if (have) { details.invented++; errs.push(`invented ${k} "${have}"`) }
    }
    if (errs.length) errors.push(`${c.id} [${c.phase}] ${errs.join('; ')}  ${c.note ?? ''}\n    ${c.email.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  if (show) console.log(errors.join('\n'))
  const sum = Object.values(per).reduce((a, p) => ({ tp: a.tp + p.tp, fp: a.fp + p.fp, fn: a.fn + p.fn }), { tp: 0, fp: 0, fn: 0 })
  return { n: cases.length, precision: +(sum.tp / (sum.tp + sum.fp)).toFixed(3), recall: +(sum.tp / (sum.tp + sum.fn)).toFixed(3), details, heldForAPerson: held, per }
}

if (process.argv[1]?.endsWith('inbox.ts')) {
  const [mode, file] = process.argv.slice(2)
  const show = process.argv.includes('--show')
  const arg = (k: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1]
  const saved = loadSecond(arg('second'))
  const how = (arg('mode') ?? (saved ? 'merged' : 'rules')) as Mode
  console.log(JSON.stringify(mode === 'thread' ? scoreThread(file!, show, saved, how) : scoreClassify(file!, show, saved, how)))
}
