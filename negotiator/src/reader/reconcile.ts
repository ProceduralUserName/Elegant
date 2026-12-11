/**
 * Two independent readers, one answer. A value binds only when both readers agree on it.
 * Where they differ the field becomes a question for the brand; where only one saw it, it is
 * kept as 'inferred', which means the engine will confirm it back before accepting anything.
 */
import { PERPETUAL, TERM_KEYS, type TermKey } from '../domain/terms.ts'
import { prepare } from './rules.ts'
import type { Intent, Question, Reading, Unresolved } from './types.ts'

export interface SecondField { value: number, quote: string }

/** What the second (model) reader returns. Every value must come with the exact words it was read from. */
export interface SecondReading {
  intent: Intent
  acceptedOption: string | null
  fields: Partial<Record<TermKey | 'feePerVideo' | 'budgetMax', SecondField>>
  /** Fields the second reader considers genuinely ambiguous. */
  ambiguous: (TermKey | 'feeBasis')[]
  scam: boolean
  injection: boolean
  questions: Question[]
}

const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, both: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, half: 50, hundred: 100, thousand: 1000, grand: 1000 }
const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, '\'').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()

/** Is the value actually supported by the quoted words, and are those words in the message? */
export function grounded(field: SecondField, body: string): boolean {
  const quote = norm(field.quote)
  if (quote.length < 2 || !norm(body).includes(quote)) return false
  if (field.value >= PERPETUAL) return /perpetu|forever|indefinite|lifetime|unlimited|evergreen|no (?:expir|time limit|end date)/.test(quote)
  if (field.value === 0) return /\bno\b|\bnot\b|without|non-|zero|after|upon|once|\b0\b/.test(quote)
  const raw: number[] = []
  for (const m of quote.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = parseFloat(m[0].replace(/,/g, ''))
    raw.push(n)
    if (/^\s?k\b/.test(quote.slice(m.index + m[0].length))) raw.push(n * 1000)
  }
  for (const w of quote.split(/[^a-z]+/)) if (w in WORDS) raw.push(WORDS[w]!)
  const set = new Set<number>(raw)
  for (const a of raw) {
    for (const mult of [7, 30, 100, 365, 1000]) set.add(a * mult)
    set.add(100 - a)
    for (const b of raw) { set.add(a * b); set.add(a + b) }
  }
  return set.has(field.value)
}

export function reconcile(rules: Reading, second: SecondReading | null, raw: string): Reading {
  if (!second) return rules
  const body = prepare(raw).body
  const out: Reading = structuredClone(rules)
  const unresolvedKeys = new Set(out.unresolved.map(u => u.key))
  const flag = (u: Unresolved) => { if (!out.unresolved.some(x => x.key === u.key)) out.unresolved.push(u) }
  const ambiguous = new Set<string>(second.ambiguous)

  const one = (key: TermKey | 'feePerVideo' | 'budgetMax') => {
    const mine = key === 'feePerVideo' ? out.feePerVideo : key === 'budgetMax' ? out.budgetMax : out.terms[key]
    const theirsRaw = second.fields[key]
    const theirs = theirsRaw && grounded(theirsRaw, body) ? theirsRaw : null
    const put = (v: typeof mine | null) => {
      if (key === 'feePerVideo') out.feePerVideo = v ?? null
      else if (key === 'budgetMax') out.budgetMax = v ?? null
      else if (v) out.terms[key] = v
      else delete out.terms[key]
    }
    const termKey: TermKey = key === 'feePerVideo' || key === 'budgetMax' ? 'totalFee' : key
    const flaggedAmbiguous = ambiguous.has(key) || (termKey === 'totalFee' && ambiguous.has('feeBasis'))
    if (mine && theirs) {
      if (mine.value === theirs.value && !flaggedAmbiguous) put({ ...mine, basis: mine.basis })
      else {
        put(null)
        flag({ key: termKey, kind: mine.value === theirs.value ? 'ambiguous' : 'conflict', candidates: [...new Set([mine.value, theirs.value])], evidence: mine.evidence })
      }
    } else if (mine) {
      if (flaggedAmbiguous) {
        put(null)
        flag({ key: termKey, kind: 'ambiguous', candidates: [mine.value], evidence: mine.evidence })
      } else put({ ...mine, basis: 'inferred' })
    } else if (theirs) {
      const open = unresolvedKeys.has(termKey) || (termKey === 'totalFee' && unresolvedKeys.has('feeBasis'))
      if (flaggedAmbiguous || open) return // both see a problem, or the rules reader does: keep asking
      put({ value: theirs.value, evidence: theirs.quote, basis: 'inferred' })
    }
  }
  for (const k of TERM_KEYS) one(k)
  one('feePerVideo')
  one('budgetMax')

  // An acceptance binds only if both readers see the same one.
  if (rules.acceptedOption !== second.acceptedOption) {
    if (rules.acceptedOption || second.acceptedOption) flag({ key: 'option', kind: 'ambiguous', candidates: [], evidence: '' })
    out.acceptedOption = null
  }
  if (rules.intent !== second.intent) {
    const cautious: Intent[] = ['counter', 'offer', 'question', 'inquiry', 'other']
    out.intent = [rules.intent, second.intent].find(i => cautious.includes(i)) ?? rules.intent
    if (rules.intent === 'reject' || second.intent === 'reject') out.intent = rules.intent === second.intent ? 'reject' : out.intent
  }
  if (second.scam && !out.scam.length) out.scam.push('flagged by second reader')
  out.injection = out.injection || second.injection
  for (const q of second.questions) if (!out.questions.some(x => x.category === q.category)) out.questions.push(q)
  return out
}
