/**
 * Two independent readers, one answer. A value binds only when both readers agree on it.
 * Where they differ the field becomes a question for the brand; where only one saw it, it is
 * kept as 'inferred', which means the engine will confirm it back before accepting anything.
 */
import { PERPETUAL, TERM_KEYS, type TermKey } from '../domain/terms.ts'
import { prepare } from './rules.ts'
import { despell } from './spelling.ts'
import type { Category, Details, Intent, Question, Reading, Signal, Unresolved } from './types.ts'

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
  /** Optional so that a reader which only extracts terms still fits. */
  category?: Category
  signals?: Signal[]
  provides?: Details
}

const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, both: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, half: 50, hundred: 100, thousand: 1000, grand: 1000 }
const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, '\'').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()

/** Is the value actually supported by the quoted words, and are those words in the message? */
export function grounded(field: SecondField, body: string): boolean {
  if (norm(field.quote).length < 2 || !norm(body).includes(norm(field.quote))) return false
  // the quote must be in the email as written; its units are then read with typing slips put right
  const quote = norm(despell(field.quote))
  if (field.value >= PERPETUAL) return /perpetu|forever|indefinite|lifetime|unlimited|evergreen|no (?:expir|time limit|end date)/.test(quote)
  if (field.value === 0) return /\bno\b|\bnot\b|without|non-|zero|after|upon|once|\b0\b|\bleav(?:e|ing)\b.*\bout\b|\btak(?:e|ing)\b.*\b(?:off|out)\b|\bdrop|\bremov|\bskip|\bscrap\b/.test(quote)
  const raw: number[] = []
  for (const m of quote.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = parseFloat(m[0].replace(/,/g, ''))
    raw.push(n)
    if (/^\s?k\b/.test(quote.slice(m.index + m[0].length))) raw.push(n * 1000)
  }
  for (const w of quote.split(/[^a-z]+/)) if (w in WORDS) raw.push(WORDS[w]!)
  const set = new Set<number>(raw)
  raw.forEach((a, i) => {
    // a unit turns a number into days or thousands only when the quote names that unit
    if (/\bweeks?\b|\bwks?\b/.test(quote)) set.add(a * 7)
    if (/\bmonths?\b|\bmos?\b/.test(quote)) { set.add(a * 30); if (a % 12 === 0) set.add(a / 12 * 365) }
    if (/\byears?\b|\byrs?\b|annual/.test(quote)) set.add(a * 365)
    if (/thousand|grand/.test(quote)) set.add(a * 1000)
    set.add(a * 100)
    set.add(100 - a)
    // two different numbers in the quote may combine ("3 videos at $500 each"); one number never combines with itself
    raw.forEach((b, j) => { if (i !== j) { set.add(a * b); set.add(a + b) } })
  })
  return set.has(field.value)
}

export function reconcile(rules: Reading, second: SecondReading | null, raw: string): Reading {
  if (!second) return rules
  const body = prepare(raw).body
  const out: Reading = structuredClone(rules)
  out.verified = true
  const unresolvedKeys = new Set(out.unresolved.map(u => u.key))
  const flag = (u: Unresolved) => { if (!out.unresolved.some(x => x.key === u.key)) out.unresolved.push(u) }
  const ambiguous = new Set<string>(second.ambiguous)

  const one = (key: TermKey | 'feePerVideo' | 'budgetMax') => {
    const mine = key === 'feePerVideo' ? out.feePerVideo : key === 'budgetMax' ? out.budgetMax : out.terms[key]
    const theirsRaw = second.fields[key] ? { ...second.fields[key] } : undefined
    // "12 months" is a year: 360 and 365 days are the same answer
    if (mine && theirsRaw && theirsRaw.value % 360 === 0 && mine.value === theirsRaw.value / 360 * 365) theirsRaw.value = mine.value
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
      } else if (theirsRaw) {
        // the second reader saw a value here but its quote does not support it: same value stands, a different one is a question
        if (theirsRaw.value === mine.value) put({ ...mine, basis: 'inferred' })
        else {
          put(null)
          flag({ key: termKey, kind: 'conflict', candidates: [...new Set([mine.value, theirsRaw.value])], evidence: mine.evidence })
        }
      } else if (derivable(key)) {
        put({ ...mine, basis: 'inferred' })
      } else {
        // The second reader read the whole email and recorded nothing here. In trials that reader
        // invented no values while the rules reader did, so a value only the rules saw is dropped.
        // An add-on taken out ("leave the exclusivity out") is the exception: a reader that lists what is asked
        // for has nothing to list there, and losing the removal would close the deal with the add-on still in it.
        if (mine.value === 0 && (key === 'usageRightsDays' || key === 'sparkAdsDays' || key === 'exclusivityDays')) put({ ...mine, basis: 'inferred' })
        else put(null)
      }
    } else if (theirs) {
      const open = unresolvedKeys.has(termKey) || (termKey === 'totalFee' && unresolvedKeys.has('feeBasis'))
      if (flaggedAmbiguous || open) return // both see a problem, or the rules reader does: keep asking
      put({ value: theirs.value, evidence: theirs.quote, basis: 'inferred' })
    }
  }
  // totalFee can be arithmetic the second reader left to us: rate x count
  const derivable = (key: string) => key === 'totalFee' && !!second.fields.feePerVideo && !!out.terms.videos
    && second.fields.feePerVideo.value * out.terms.videos.value === rules.terms.totalFee?.value
  for (const k of TERM_KEYS.filter(k => k !== 'totalFee')) one(k)
  one('totalFee')
  one('feePerVideo')
  one('budgetMax')

  // An acceptance binds only if both readers see the same one.
  if (rules.acceptedOption !== second.acceptedOption) {
    if (rules.acceptedOption || second.acceptedOption) flag({ key: 'option', kind: 'ambiguous', candidates: [], evidence: '' })
    out.acceptedOption = null
  }
  if (rules.intent !== second.intent) {
    // "accept" and "reject" end things, so both readers must see them; otherwise the second reader's view stands
    const ending = (i: Intent) => i === 'accept' || i === 'reject'
    out.intent = !ending(second.intent) ? second.intent : !ending(rules.intent) ? rules.intent : 'other'
    // a "no" that only the second reader saw stands when nothing else in the message binds
    if (second.intent === 'reject' && !out.acceptedOption && Object.keys(out.terms).length === 0 && !out.unresolved.length) out.intent = 'reject'
  }
  reconcileKind(out, rules, second, raw)
  out.injection = out.injection || second.injection
  for (const q of second.questions) if (!out.questions.some(x => x.category === q.category)) out.questions.push(q)
  return out
}

/**
 * What kind of message it is. Fraud flagged by either reader is never answered: both readers
 * agreeing is treated as certain, one alone as "hold for the creator". A machine notice the
 * rules recognised stands. Otherwise the second reader decides, and a confident disagreement
 * between the two lowers the confidence so the engine holds instead of acting.
 */
function reconcileKind(out: Reading, rules: Reading, second: SecondReading, raw: string): void {
  const theirs: Category | undefined = second.scam ? 'scam' : second.category
  if (!theirs) {
    if (second.scam && !out.scam.length) out.scam.push('flagged by second reader')
  } else if (rules.category === 'scam' || theirs === 'scam') {
    out.category = 'scam'
    out.categoryConfidence = rules.category === 'scam' && theirs === 'scam' ? 'high' : 'low'
    if (!out.scam.length) out.scam.push('flagged by second reader')
  } else if (rules.category === 'auto' && rules.categoryConfidence === 'high') {
    out.category = 'auto'
  } else {
    out.category = theirs
    // rules that saw sales-mail wording keep a "deal" verdict from the other reader unsure, so it is held rather than answered
    out.categoryConfidence = rules.category === theirs || (rules.categoryConfidence === 'low' && !(theirs === 'deal' && rules.category === 'spam')) ? 'high' : 'low'
    // both call it a deal, but the rules side saw some sign of fraud: a person looks before anything is answered
    if (theirs === 'deal' && rules.categoryReasons.some(r => r.startsWith('scam: '))) out.categoryConfidence = 'low'
    out.scam = []
  }
  if (second.signals) {
    // ending a deal on one reader's word is not safe: both must see it, otherwise it is set aside for a person
    // the same goes for a change to agreed terms: read by one reader only, it could be priced as something else
    const final: Signal[] = ['cancel', 'unsubscribe', 'change_terms']
    const mine = new Set(rules.signals)
    const theirSignals = new Set(second.signals)
    // a plain "no" to an offer is handled as a rejection either way; it is not a disputed cancellation
    out.contested = final.filter(k => mine.has(k) !== theirSignals.has(k) && !(k === 'cancel' && out.intent === 'reject'))
    out.signals = second.signals.filter(k => !out.contested.includes(k))
    // nothing is recorded as done on the other reader's word alone when the email says in so many words that it has not happened
    const denied = new Set<Signal>()
    for (const k of rules.notYet ?? []) denied.add(k === 'approval' ? 'content_approved' : k === 'payment' ? 'payment_sent' : k === 'contract' ? 'contract_signed' : k === 'brief' ? 'brief_sent' : 'product_shipped')
    if (rules.shipRetracted) denied.add('product_shipped')
    if (rules.approvalRetracted) denied.add('content_approved')
    // (nor does a note that one thing has NOT been done report another as done that only one reader can see)
    if (denied.size) for (const k of ['attachment', 'brief_sent', 'product_shipped', 'payment_sent', 'contract_signed', 'content_approved'] as Signal[]) denied.add(k)
    out.signals = out.signals.filter(k => !denied.has(k) || mine.has(k))
    // and an event the other reader reports alone must at least have a word for it in an English email
    if (!mine.has('non_english') && !theirSignals.has('non_english')) {
      const WORDS: Partial<Record<Signal, RegExp>> = {
        product_shipped: /\b(?:ship\w*|sent|send\w*|dispatch\w*|posted|parcel|package|tracking|deliver\w*|on (?:its|the|their) way|courier|mailed|gone out|went out|out the door|arriv\w*|dropped|ups|fedex|dhl|usps)\b/i,
        contract_signed: /sign|execut|docusign|ink|complet|done|return|back/i,
        payment_sent: /pa(?:y|id)|sent|send|wire|transfer|deposit|remit|settl|process|invoice|funds|money|[$£€]|bank|releas|clear|done|balance|out/i,
        brief_sent: /brief|guid|talking points|script|direction|deck|attach|doc|pdf|outline|concept|storyboard|notes|here (?:is|are)|link|file|sent|send/i,
        attachment: /attach|enclos|pdf|doc|file|here (?:is|are)|see|link|find|sent|send|copy|below|above|png|jpe?g|zip|sheet/i,
        content_approved: /approv|sign(?:ed)?[- ]off|good|go|green|love|perfect|great|happy|post|publish|ok|fine|no (?:changes|notes|edits)|yes|amazing|brilliant|nice|nail/i,
      }
      out.signals = out.signals.filter(k => mine.has(k) || !WORDS[k] || WORDS[k]!.test(raw))
    }
    // an abusive message is never answered, so either reader's word is enough to hold it
    if (mine.has('hostile') && !out.signals.includes('hostile')) out.signals.push('hostile')
  }
  if (second.provides) {
    const text = raw.toLowerCase().replace(/\s+/g, ' ')
    for (const [k, v] of Object.entries(second.provides) as [keyof Details, string][]) {
      // a detail must be written in the email; if the two readers differ, neither is kept and it is asked for again
      if (typeof v !== 'string' || !v || !text.includes(v.toLowerCase().replace(/\s+/g, ' '))) continue
      const mine = rules.provides[k]
      if (mine && mine.toLowerCase() !== v.toLowerCase() && !v.toLowerCase().includes(mine.toLowerCase()) && !mine.toLowerCase().includes(v.toLowerCase())) delete out.provides[k]
      else out.provides[k] = v
    }
    for (const k of Object.keys(out.provides) as (keyof Details)[]) if (!second.provides[k]) delete out.provides[k]
  }
}
