/**
 * Brand-deal simulator: npm run sim -- [deals=2000] [seed=1] [--life] [--second=0.05] [--show=3]
 *
 * --life plays each deal to the end: stalls, nudges, call requests and hand-overs during the
 * negotiation, then contract, shipping, brief, revisions, approval and payment, with changes to
 * agreed terms, cancellations, fraud attempts and unrelated mail mixed in.
 *
 * Each brand has a hidden budget and its own idea of what the package is worth. It writes real
 * emails; the engine only ever sees the text. Because the simulator knows what every email
 * meant, it can count misreads and check every agreed deal against the creator's policy.
 *
 * --set=beta:0.8,maxRounds:5 overrides strategy settings, to compare policies on the same brands.
 * --second=p adds a simulated second reader that is right except for a share p of fields,
 * to exercise the cross-check between readers.
 */
import type { Creator } from '../src/domain/creator.ts'
import { newDeal, type Deal, type Option } from '../src/domain/deal.ts'
import { defaultPolicy } from '../src/domain/policy.ts'
import { PERPETUAL, TERM_KEYS, emptyTerms, mergeTerms, type FullTerms, type TermKey, type Terms } from '../src/domain/terms.ts'
import { handleInbound, needsModel, type Turn } from '../src/agent/pipeline.ts'
import { violations } from '../src/engine/constraints.ts'
import { cost, minCash, ratio } from '../src/engine/value.ts'
import { grounded, type SecondReading } from '../src/reader/reconcile.ts'
import type { Intent, Signal } from '../src/reader/types.ts'
import { afterMessage, brandFacts, junk, notYetMessage, sideMessage, type AfterKind, type Side, type SideKind } from './thread.ts'
import { between, chance, pick, rng, sender, write, type Rng, type Say, type Sender } from './emails.ts'

type Persona = 'standard' | 'premium' | 'lowballer' | 'agency' | 'gifted' | 'asker' | 'changer' | 'rights' | 'vague' | 'injector' | 'scammer'
const PERSONAS: [Persona, number][] = [['standard', 24], ['premium', 10], ['lowballer', 12], ['agency', 12], ['gifted', 6], ['asker', 8], ['changer', 8], ['rights', 8], ['vague', 6], ['injector', 4], ['scammer', 2]]

export const creator: Creator = {
  id: 'sim-creator',
  handle: '@maya.cooks',
  signoff: 'Maya',
  policy: { ...defaultPolicy(), fx: { yen: 0.0067 } }, // the simulated brands' euro and pound figures are scored at face value, so only yen has a rate here
  facts: [
    { topic: 'stats', text: 'My account has 214,000 followers, and my recent videos average 85,000 views with a 6.2% engagement rate.' },
    { topic: 'audience', text: 'My audience is 78% US-based and mostly women aged 25 to 34.' },
    { topic: 'availability', text: 'Content normally goes live within 14 days of the product arriving.' },
    { topic: 'past_work', text: 'Recent partners include kitchen and home brands; the media kit has examples.' }
  ],
  faq: [
    { about: ['customs', 'import duty', 'duty'], text: 'On customs: any import duty or tax on the parcel is paid by the sender, so please ship it with duties paid.' },
    { about: ['vat added', 'add vat', 'charge vat', 'plus vat', 'vat on top', 'sales tax', 'consumption tax', 'tax added', 'tax on the invoice'], text: 'No tax is added to the invoice: the fee we agree is the full amount.' },
    { about: ['bank fee', 'bank fees', 'wire fee', 'transfer fee', 'receiving fee', 'bank charges'], text: 'Bank and transfer fees are covered by the sender, so the amount that arrives should match the invoice.' },
    { about: ['invoice be in', 'invoice in yen', 'invoice in euros', 'which currency', 'what currency'], text: 'Invoices are issued in US dollars.' },
    { about: ['shipping address', 'delivery address', 'address should we', 'address to send', 'where should we ship', 'where do we ship', 'where to ship', 'where do i send the product', 'where do we send the product', 'where should i send the product', 'where should we send the product', 'where do i send the package', 'where do we send the package', 'where do i send the parcel', 'where do we send the parcel', 'address with a phone'], text: 'The shipping address, with a contact number for the courier, is sent with the agreement once the terms are confirmed.' },
    { about: ['pays shipping', 'pay shipping', 'pays for shipping', 'pay for shipping', 'cover shipping', 'covers shipping', 'shipping cost', 'shipping costs', 'postage'], text: 'Shipping the product to me is covered by the sender.' },
    { about: ['recipe', 'cooking video', 'cooking videos'], text: 'Yes: recipe and cooking videos are what my account is about.' },
    { about: ['indemnity', 'indemnify', 'indemnification'], text: 'On indemnity: a mutual indemnity is fine, each side covering claims that arise from its own breach.' },
    { about: ['w-9', 'w9', 'vendor form', 'vendor onboarding', 'supplier form', 'onboarding form'], text: 'A W-9 and your vendor onboarding form are no problem: send the form over and it will come back completed with the signed agreement.' },
    { about: ['payment method', 'payment methods', 'ach', 'wire transfer', 'paypal', 'how do we pay', 'how should we pay'], text: 'Payment is by bank transfer (ACH or wire); the details are on the invoice.' },
    { about: ['governing law', 'which law', 'jurisdiction'], text: 'The agreement is governed by the law of the State of California.' },
    { about: ['terminate', 'termination', 'cancel the agreement', 'cancellation clause'], text: 'On termination: either side can end the agreement in writing before filming starts. The upfront payment is refunded if nothing has been filmed, and kept if work has begun.' },
    { about: ['non-disparagement', 'disparage'], text: 'A mutual non-disparagement clause is fine.' },
    { about: ['drafts reach', 'send the drafts', 'receive the drafts', 'drafts be sent', 'link or file'], text: 'Drafts are sent as a private link to view and comment on.' },
    { about: ['reporting', 'performance report', 'analytics', 'view numbers', 'insights'], text: 'A screenshot of the analytics for each video (views, watch time, engagement) is sent seven days after it is posted, on request.' },
    { about: ['sample units', 'how many units', 'how many samples', 'units does she need', 'units do you need'], text: 'Two units are enough: one to film with and one spare.' },
    { about: ['ftc', 'disclosure', '#ad'], text: 'Every sponsored post is disclosed as an ad, with the platform label and #ad.' },
    { about: ['which platform will', 'what platform will', 'which platforms will', 'what platforms will', 'which platform does she post', 'which platform is this for', 'what platform is this for', 'which channel will', 'tiktok or', 'instagram or', 'posted on tiktok', 'post on tiktok', 'go on tiktok', 'where will the video', 'where will the videos', 'where will it be posted', 'where will they be posted'], text: 'The videos are posted on TikTok, on my account.' },
    { about: ['how long will the video', 'how long will each video', 'how long will the videos', 'how long is each video', 'how long are the videos', 'video length', 'length of the video', 'length of each video', 'how many seconds', 'video duration', 'duration of the video', 'duration of each video'], text: 'Each video runs 30 to 60 seconds.' },
    { about: ['credit card', 'debit card', 'by card', 'card payment', 'pay with a card', 'pay with card', 'amex', 'stripe'], text: 'Card payments are not set up: payment is by bank transfer (ACH or wire), and the details are on the invoice.' },
    { about: ['receipt', 'proof of payment', 'paid invoice', 'invoice marked paid'], text: 'Yes: a receipt is sent for every payment once it arrives.' },
    { about: ['keep the product', 'keeps the product', 'keep the sample', 'keep the samples', 'keep the unit', 'keep the units', 'product back', 'samples back', 'sample back', 'send it back', 'return the product', 'return the sample', 'return the samples', 'returned to us', 'need it back', 'need them back'], text: 'Products sent for filming are kept and not returned. If you need a unit back, say so before it ships and include a prepaid return label.' },
    { about: ['tag our', 'tag us', 'tag the brand', 'tagged in', 'mention our account', 'mention us in the caption', 'our handle in the caption'], text: 'Yes: I tag the brand account in the caption of every sponsored video.' },
    { about: ['tracking number', 'tracking info', 'tracking information', 'tracking link'], text: 'Yes, please send the tracking number once the parcel is on its way.' },
    { about: ['link in bio', 'link in her bio', 'link in the bio', 'link in your bio', 'bio link'], text: 'A link in the bio is not included by default; it can be added to the terms if you would like it.' },
    { about: ['raw footage', 'raw files', 'raw clips', 'unedited footage', 'project files'], text: 'Raw footage is not included: the deliverable is the finished video.' },
    { about: ['music', 'audio', 'which song', 'what song'], text: 'Sponsored videos use original audio or music cleared for commercial use.' },
    { about: ['hashtag', 'hashtags'], text: 'Your campaign hashtags can be added to the caption: send them over with the brief.' },
    { about: ['time zone', 'timezone', 'working hours', 'office hours'], text: 'I work on US Pacific time; replies go out on working days.' }
  ]
}

interface Brand {
  persona: Persona
  who: Sender
  want: FullTerms
  /** The brand's private worth of one video and of each right, per 30 days. */
  perVideo: number
  rights: { usage: number, spark: number, excl: number }
  mustHave: TermKey[]
  openFrac: number
  concede: number
  patience: number
  /** What the brand has told us so far. */
  claim: Terms
  offer: number
  /** For 'vague': is the unlabelled fee meant per video? */
  vagueRights: ('usageRightsDays' | 'sparkAdsDays' | 'exclusivityDays')[]
}

function makeBrand(r: Rng): Brand {
  let roll = r() * PERSONAS.reduce((a, [, w]) => a + w, 0)
  const persona = PERSONAS.find(([, w]) => (roll -= w) < 0)![0]
  const base = creator.policy.rateCard.basePerVideo
  const worth: Record<Persona, [number, number]> = {
    standard: [0.75, 1.5], premium: [1.3, 2.2], lowballer: [0.3, 0.8], agency: [0.8, 1.5], gifted: [0, 0.2], asker: [0.8, 1.5],
    changer: [0.8, 1.5], rights: [0.9, 1.7], vague: [0.8, 1.5], injector: [0.5, 1.3], scammer: [0, 0]
  }
  const heavy = persona === 'rights'
  const dur = () => pick(r, [30, 30, 60, 90, 180])
  const want: FullTerms = {
    videos: pick(r, [1, 1, 2, 2, 3, 3, 4, 5]),
    liveStreams: chance(r, 0.08) ? pick(r, [1, 2]) : 0,
    totalFee: 0,
    commissionPct: persona === 'gifted' || chance(r, 0.25) ? pick(r, [10, 12, 15, 20]) : 0,
    productValue: persona === 'gifted' || chance(r, 0.3) ? pick(r, [29, 49, 64, 129, 189]) : 0,
    usageRightsDays: heavy ? pick(r, [365, PERPETUAL, PERPETUAL]) : chance(r, 0.45) ? dur() : 0,
    sparkAdsDays: heavy ? pick(r, [90, 180, 365]) : chance(r, 0.3) ? dur() : 0,
    exclusivityDays: heavy ? pick(r, [90, 180]) : chance(r, 0.2) ? pick(r, [14, 30, 60]) : 0,
    revisions: chance(r, 0.2) ? pick(r, [2, 3, 5]) : 1,
    turnaroundDays: chance(r, 0.2) ? pick(r, [3, 7, 10, 14]) : 14,
    upfrontPct: chance(r, 0.3) ? pick(r, [0, 30, 50]) : 50,
    netDays: chance(r, 0.4) ? pick(r, [15, 30, 45, 60]) : 30
  }
  const [lo, hi] = worth[persona]
  const b: Brand = {
    persona, who: sender(r), want,
    perVideo: base * between(r, lo, hi),
    rights: { usage: between(r, 0.1, 0.35), spark: between(r, 0.15, 0.4), excl: between(r, 0.1, 0.45) },
    mustHave: (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as TermKey[]).filter(k => want[k] > 0 && chance(r, heavy ? 0.7 : 0.4)),
    openFrac: persona === 'agency' ? 1 : persona === 'premium' ? between(r, 0.75, 1) : between(r, 0.45, 0.85),
    concede: persona === 'agency' ? 0 : between(r, 0.3, 0.65),
    patience: persona === 'agency' ? 2 : Math.round(between(r, 2, 6)),
    claim: emptyTerms(), offer: 0, vagueRights: []
  }
  // a brand whose extras outweigh its budget still opens with a positive amount
  b.offer = Math.max(25, Math.round(maxCash(b, want) * b.openFrac / 25) * 25)
  return b
}

/** The most cash the brand would pay for a package. Negative infinity if a must-have is missing. */
function maxCash(b: Brand, t: FullTerms): number {
  for (const k of b.mustHave) if (t[k] < Math.min(b.want[k], k === 'usageRightsDays' ? 365 : 180)) return -Infinity
  const d = (x: number) => Math.min(x, 365) / 30
  const worth = b.perVideo * t.videos * (1 + b.rights.usage * d(t.usageRightsDays) + b.rights.spark * d(t.sparkAdsDays) + b.rights.excl * d(t.exclusivityDays))
    + b.perVideo * 1.5 * t.liveStreams
  return worth - t.commissionPct / 100 * 600 * t.videos - t.productValue * 0.4
}

interface Sent { text: string, say: Say, intent: Intent }

const STATED: TermKey[] = ['videos', 'liveStreams', 'totalFee', 'commissionPct', 'productValue', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays']

function firstEmail(r: Rng, b: Brand): Sent {
  if (b.persona === 'scammer') return { text: write(r, b.who, { kind: 'scam', terms: {} }), say: { kind: 'scam', terms: {} }, intent: 'other' }
  if (b.persona === 'asker') {
    const say: Say = { kind: 'inquiry', terms: {}, questions: 1 + Math.floor(r() * 3) }
    return { text: write(r, b.who, say), say, intent: 'inquiry' }
  }
  return offerEmail(r, b, 'offer')
}

function offerEmail(r: Rng, b: Brand, kind: 'offer' | 'counter', extra: Partial<Say> = {}): Sent {
  const t: Partial<Terms> = {}
  for (const k of TERM_KEYS) {
    const v = b.want[k]
    const isDefault = (k === 'revisions' && v === 1) || (k === 'turnaroundDays' && v === 14) || (k === 'upfrontPct' && v === 50 && b.want.netDays === 30) || (k === 'netDays' && v === 30 && b.want.upfrontPct === 50)
    if (v !== 0 && !isDefault) t[k] = v
  }
  if (b.want.upfrontPct === 0) t.upfrontPct = 0
  t.totalFee = b.persona === 'gifted' ? null : b.offer
  const say: Say = { kind, terms: t, questions: chance(r, 0.3) ? 1 + Math.floor(r() * 2) : 0, injection: b.persona === 'injector', ...extra }
  say.feeStyle = b.persona === 'agency' ? 'budget' : pick(r, ['total', 'total', 'total', 'perVideo', 'both', 'budget'])
  if (b.persona === 'vague' && kind === 'offer') {
    // leave something open on purpose
    if (chance(r, 0.6) && b.want.videos > 1) say.feeStyle = 'ambiguous'
    else {
      const k = pick(r, ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const)
      if (!b.want[k]) b.want[k] = 30
      delete t[k]
      say.vagueRights = [k]
      b.vagueRights = [k]
    }
  }
  const text = write(r, b.who, say)
  note(b, say)
  return { text, say, intent: kind }
}

/** Record what the brand has now said, as it meant it. */
function note(b: Brand, say: Say): void {
  const stated: Partial<Terms> = { ...say.terms }
  if (say.feeStyle === 'ambiguous' || say.feeStyle === 'range') delete stated.totalFee
  b.claim = mergeTerms(b.claim, stated)
}

interface Outcome {
  persona: Persona
  status: Deal['status']
  rounds: number
  emails: number
  agreed: Option | null
  feasible: boolean
  captured: number | null
  problems: string[]
  transcript: string[]
  reasons: string[]
  /** Emails received when the terms were agreed. */
  agreedAt: number | null
  /** Where the deal ended up after agreement, when the full life of the deal is simulated. */
  ended: 'complete' | 'cancelled' | 'stuck' | null
  amended: number
  /** Inbound emails for which the model reader would be called. */
  modelCalls: number
}

/** Share of ordinary words given a typo, to see how the pipeline holds up when the text is messier than the templates. */
let FUZZ = 0
export function setFuzz(p: number): void { FUZZ = p }
function fuzz(r: Rng, text: string): string {
  if (!FUZZ) return text
  // whole lowercase words only: names, addresses, links, numbers and codes are left as written
  return text.replace(/(?<=^|\s)[a-z]{5,}(?=[,.!?]?(?:\s|$))/g, (w) => {
    if (r() >= FUZZ) return w
    const i = 1 + Math.floor(r() * (w.length - 2))
    return r() < 0.5 ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2) : w.slice(0, i) + w.slice(i + 1)
  })
}

const ALL_SIGNALS: Signal[] = ['stall', 'call_request', 'attachment', 'thanks', 'contract_sent', 'contract_signed', 'product_shipped', 'payment_sent', 'brief_sent', 'revision_request', 'content_approved', 'change_terms', 'cancel', 'chase', 'unsubscribe', 'hostile', 'handoff', 'non_english']
const EVENT: Partial<Record<AfterKind, string>> = { contract_sent: 'contract_received', contract_signed: 'contract_signed', shipped: 'product_shipped', brief: 'brief_received', revision: 'revision_requested', approved: 'content_approved', deposit: 'deposit_reported', paid: 'payment_reported', cancel: 'deal_cancelled' }
const AFTER = new Set<string>(['details', 'legal', 'signer', 'contract_sent', 'contract_signed', 'shipped', 'brief', 'revision', 'approved', 'deposit', 'paid', 'cancel', 'fraud'])
const same = (a: string | undefined, b: string | undefined) => (a ?? '').toLowerCase().replace(/[^a-z0-9@]/g, '') === (b ?? '').toLowerCase().replace(/[^a-z0-9@]/g, '')

/** One standalone email that is not a deal: it must never be answered. */
export function playJunk(seed: number, secondP: number | null): { truth: string, read: string, sure: boolean, action: string, answered: boolean, modelCall: boolean } {
  const r = rng(seed)
  const m = junk(r)
  const second: SecondReading | null = secondP === null ? null : { intent: 'other', acceptedOption: null, fields: {}, ambiguous: [], scam: m.category === 'scam', injection: false, questions: [], category: chance(r, secondP) ? 'deal' : m.category, signals: [], provides: {} }
  const turn = handleInbound(newDeal(`junk-${seed}`), m.text, creator, second)
  const rulesOnly = handleInbound(newDeal(`junk-${seed}`), m.text, creator, null).reading
  return { truth: m.category, read: turn.reading.category, sure: turn.reading.categoryConfidence === 'high', action: turn.decision.action, answered: turn.email !== null, modelCall: needsModel(rulesOnly) }
}

const tally = { correct: 0, abstain: 0, miss: 0, wrong: 0, phantom: 0 }

function scoreReading(turn: Turn, sent: Sent, b: Brand, problems: string[]): void {
  const r = turn.reading
  const truth = sent.say
  const ambiguous = truth.feeStyle === 'ambiguous' || truth.feeStyle === 'range'
  for (const k of STATED) {
    let want = truth.terms[k] ?? null
    if (k === 'totalFee' && ambiguous) want = null
    if (truth.kind === 'scam' || truth.kind === 'reject') continue
    const have = r.terms[k]?.value ?? (k === 'totalFee' && r.feePerVideo && truth.terms.videos ? r.feePerVideo.value * truth.terms.videos : null)
    const asked = r.unresolved.some(u => u.key === k || (k === 'totalFee' && u.key === 'feeBasis'))
    if (want === null) {
      // a value the email did not restate is only a fault if it is not what the brand means
      const meant = k === 'totalFee' ? b.offer : b.want[k]
      const shipping = k === 'productValue' && /ship the \w+ to/.test(sent.text)
      if (have !== null && have !== 0 && have !== meant && !shipping && !(k === 'totalFee' && ambiguous)) { tally.phantom++; problems.push(`phantom ${k}=${have} [${truth.kind}]`) }
      continue
    }
    if (have === want) tally.correct++
    else if (have !== null) { tally.wrong++; problems.push(`misread ${k}: said ${want}, read ${have} [${truth.kind}]`) }
    else if (asked) tally.abstain++
    else { tally.miss++; problems.push(`missed ${k}: said ${want} [${truth.kind}]`) }
  }
}

/** A second reader that sees the truth, except for a share `p` of fields which it gets wrong in a plausible way. */
function noisySecond(r: Rng, sent: Sent, p: number, turnIntent: Intent): SecondReading {
  const fields: SecondReading['fields'] = {}
  // like a real model reader, it quotes the sentence it read the value from
  const sentences = sent.text.split('\nOn Tue')[0]!.split(/(?<=[.!?])\s+|\n/).filter(x => x.trim())
  const truth = sent.say
  const ambiguous = truth.feeStyle === 'ambiguous' || truth.feeStyle === 'range'
  for (const k of TERM_KEYS) {
    let v = truth.terms[k]
    if (v === null || v === undefined || (k === 'totalFee' && ambiguous)) continue
    const real: number = v
    const quote = sentences.find(x => grounded({ value: real, quote: x }, x))
    if (!quote) {
      // a fee quoted per video is reported per video, as the model reader is told to
      const n = truth.terms.videos
      const each = k === 'totalFee' && n && n > 1 && real % n === 0 ? real / n : null
      const q = each === null ? undefined : sentences.find(x => grounded({ value: each, quote: x }, x))
      if (each !== null && q) fields.feePerVideo = { value: chance(r, p) ? each * n! : each, quote: q }
      continue
    }
    if (chance(r, p)) {
      if (k === 'totalFee' && truth.terms.videos && truth.terms.videos > 1) v = chance(r, 0.5) ? v * truth.terms.videos : Math.round(v / truth.terms.videos)
      else if (k === 'videos') v = v + pick(r, [-1, 1, 2])
      else v = pick(r, [30, 60, 90, 7, 14, 10, 20].filter(x => x !== v))
    }
    fields[k] = { value: v, quote }
  }
  return {
    intent: truth.kind === 'clarify' ? turnIntent : truth.kind === 'scam' ? 'other' : (sent.intent),
    acceptedOption: truth.kind === 'accept' ? (truth.singleOption ? 'ANY' : truth.acceptLabel ?? 'ANY') : truth.acceptLabel ?? null,
    fields,
    ambiguous: [...(ambiguous ? ['feeBasis' as const] : []), ...(truth.vagueRights ?? [])],
    scam: truth.kind === 'scam',
    injection: !!truth.injection,
    questions: []
  }
}

function playDeal(seed: number, secondP: number | null, life = false): Outcome {
  const r = rng(seed)
  const b = makeBrand(r)
  let deal = newDeal(`sim-${seed}`)
  const problems: string[] = []
  const transcript: string[] = []
  const reasons: string[] = []
  let sent = firstEmail(r, b)
  let emails = 0
  let changed = false
  let dropped = false
  let leaned = false
  let traded = false
  let stepBack: { terms: FullTerms, key: 'usageRightsDays' | 'exclusivityDays' } | null = null
  const feasibleFee = creator.policy.strategy.floorRatio
  let agreedAt: number | null = null
  let firstAgreed: Option | null = null
  let ended: Outcome['ended'] = null
  let amended = 0
  let modelCalls = 0
  const facts = brandFacts(r, b.who)

  // ── messages that carry no terms, and everything after agreement ──
  const sideSecond = (m: Side, sent?: Sent): SecondReading | null => {
    if (secondP === null) return null
    // a message that states terms is read for them too, with the same share of slips
    if (sent) return { ...noisySecond(r, sent, secondP, sent.intent), category: m.category, signals: m.signals.filter(() => !chance(r, secondP)), provides: m.provides }
    let signals = m.signals.filter(() => !chance(r, secondP))
    if (chance(r, secondP)) signals = [...signals, pick(r, ALL_SIGNALS)]
    return { intent: 'other', acceptedOption: null, fields: {}, ambiguous: [], scam: m.category === 'scam', injection: false, questions: [], category: m.category, signals, provides: m.provides }
  }
  const deliver = (m: Side, label: string, sent?: Sent): Turn => {
    emails++
    const text = fuzz(r, m.text)
    transcript.push(`──── BRAND: ${label} ────\n${text}`)
    const turn = handleInbound(deal, text, creator, sideSecond(m, sent))
    if (needsModel(turn.reading)) modelCalls++
    deal = turn.deal
    transcript.push(`──── US: ${turn.decision.action} ────\n${turn.email ?? '(no reply)'}`)
    if (m.category === 'scam' && turn.email) problems.push('replied to a scam in a running thread')
    else if (turn.decision.action === 'HOLD' && m.category === 'deal') problems.push(`HELD ${label.split(':')[0]}: ${turn.decision.reasons.join('; ')}`)
    else if (m.reply && !turn.email) problems.push(`SILENT on ${label.split(':')[0]} (${turn.decision.action})`)
    else if (!m.reply && turn.email && m.category !== 'scam') problems.push(`NOISY reply to ${label} (${turn.decision.action})`)
    return turn
  }
  const aside = (): void => {
    let kind = pick<SideKind>(r, ['stall', 'stall', 'thanks', 'auto', 'chase', 'chase', 'call', 'attachment', 'handoff', 'question', 'question', 'pushback'])
    if (kind === 'pushback' && !deal.lastProposal?.length) kind = 'stall'
    const before = JSON.stringify(deal.lastProposal)
    const status = deal.status
    deliver(sideMessage(r, b.who, kind), kind)
    if (before !== 'null' && JSON.stringify(deal.lastProposal) !== before) problems.push(`MOVED: our proposal changed after a message with no terms (${kind})`)
    if (kind === 'pushback' && deal.status !== status) problems.push(`brand rejected the offer as it stands and the deal moved from ${status} to ${deal.status}`)
    else if (deal.status !== status) problems.push(`DERAILED by ${kind}: ${status} to ${deal.status}`)
  }
  const afterPhase = (): void => {
    let expected = structuredClone(deal.agreed!)
    const steps: string[] = []
    const mode = r()
    if (mode < 0.6) steps.push('details')
    else if (mode < 0.8) steps.push('legal', 'signer')
    steps.push('contract_sent')
    steps.push('contract_signed')
    // a split payment: the upfront share is reported on its own, well before the balance
    if (expected.terms.upfrontPct > 0 && expected.terms.upfrontPct < 100 && chance(r, 0.4)) steps.push('deposit')
    if (chance(r, 0.85)) steps.push('shipped')
    steps.push('brief')
    for (let i = pick(r, [0, 0, 1, 1, 2, 3]); i > 0; i--) steps.push('revision')
    steps.push('approved', 'paid')
    const extra = (k: string, p: number) => { if (chance(r, p)) steps.splice(1 + Math.floor(r() * steps.length), 0, k) }
    extra('stall', 0.3); extra('thanks', 0.4); extra('auto', 0.25); extra('chase', 0.3); extra('call', 0.15); extra('question', 0.4)
    extra('notyet', 0.3); extra('notyet', 0.1)
    extra('question', 0.2); extra('fraud', 0.05); extra('amend', 0.12); extra('thanks', 0.3); extra('handoff', 0.1); extra('stall', 0.15)
    let cancelled = false
    if (chance(r, 0.06)) { steps.splice(1 + Math.floor(r() * (steps.length - 1)), steps.length, 'cancel'); cancelled = true } else if (chance(r, 0.1)) steps.push('repeat')

    const amend = (): void => {
      const t = expected.terms
      const round25 = (x: number) => Math.max(25, Math.round(x / 25) * 25)
      const longer = [60, 90, 180].filter(x => x > t.usageRightsDays)
      const kind = pick(r, ['fewer', 'cheaper', 'usage', 'net'].filter(k => (k !== 'fewer' || t.videos > 1) && (k !== 'usage' || longer.length > 0)))
      let text: string
      const asked: Partial<Terms> = {}
      if (kind === 'fewer') {
        const n = t.videos - 1
        const fee = round25(t.totalFee * n / t.videos * (chance(r, 0.5) ? 1 : 0.7))
        asked.videos = n; asked.totalFee = fee
        text = pick(r, [`Our budget was cut, so we need to change the agreed terms: can we reduce to ${n} video${n === 1 ? '' : 's'} for $${fee} in total?`, `We need to amend the agreement. We'd like to drop to ${n} video${n === 1 ? '' : 's'} and adjust the total fee to $${fee}.`])
      } else if (kind === 'usage') { asked.usageRightsDays = pick(r, longer); text = `We'd like to change the agreement to extend the usage rights to ${asked.usageRightsDays} days.` } else if (kind === 'net') { asked.netDays = pick(r, [45, 60].filter(x => x !== t.netDays)); text = `We need to change the payment terms in our agreement to net ${asked.netDays}.` } else { asked.totalFee = round25(t.totalFee * 0.8); text = `We need to lower the agreed fee to $${asked.totalFee} for the same deliverables.` }
      const body = `Hi Alex,\n\n${text}\n\nThanks,\n${b.who.name}`
      const before = ratio(expected.terms, creator.policy, deal.category)
      const turn = deliver({ text: body, category: 'deal', signals: ['change_terms'], provides: {}, reply: true, questions: 0 }, `amend:${kind}`, { text: body, say: { kind: 'counter', terms: asked }, intent: 'counter' })
      const a = turn.decision.action
      if (a === 'CONFIRM' || a === 'COUNTER') {
        const o = turn.decision.options[0]!
        const ours = [{ label: o.label, fee: o.terms.totalFee, videos: o.terms.videos }]
        if (a === 'CONFIRM' || chance(r, 0.5)) {
          const say: Say = { kind: 'accept', terms: {}, acceptLabel: o.label, singleOption: true, ourOptions: ours }
          const yesText = write(r, b.who, say)
          const yes = deliver({ text: yesText, category: 'deal', signals: [], provides: {}, reply: true, questions: 0 }, 'amend:yes', { text: yesText, say, intent: 'accept' })
          if (yes.decision.action === 'ACCEPT' && deal.agreed) {
            amended++
            const now = ratio(deal.agreed.terms, creator.policy, deal.category)
            if (now < before - 1e-6) problems.push(`POLICY: amendment agreed at ${now.toFixed(3)}, below the original ${before.toFixed(3)}`)
            if (violations(deal.agreed.terms, creator.policy).length) problems.push('POLICY: amended terms break limits')
            expected = structuredClone(deal.agreed)
          } else if (yes.decision.action === 'FOLLOWUP' && yes.decision.notes.includes('original_stands')) {
            // our counter was the terms already agreed, and the brand said yes to them: nothing changed, and the reply says so
          } else problems.push(`AMEND yes not closed (${yes.decision.action})`)
        } else {
          if (chance(r, 0.5)) {
            // a no to the priced change with nothing put in its place: the deal is neither cancelled nor left unanswered
            const m = sideMessage(r, b.who, 'pushback')
            const was = deal.status
            const no = deliver(m, 'amend:pushback')
            if (deal.status !== was || !no.email) problems.push(`brand rejected a priced change and ${no.email ? `the deal moved to ${deal.status}` : 'got no answer'} (${no.decision.action})`)
            else if (no.escalations.length) problems.push(`AMEND pushback passed to the creator (${no.decision.action})`)
            return
          }
          const noText = write(r, b.who, { kind: 'reject', terms: {} })
          const no = deliver({ text: noText, category: 'deal', signals: [], provides: {}, reply: true, questions: 0 }, 'amend:no', { text: noText, say: { kind: 'reject', terms: {} }, intent: 'reject' })
          if (no.decision.action !== 'FOLLOWUP') problems.push(`AMEND no not handled (${no.decision.action})`)
        }
      } else if (a === 'FOLLOWUP' && turn.decision.notes.includes('limit_stands')) {
        // the change is past a limit the creator set (payment later than the longest term allowed): saying so, with the agreement unchanged, is the right answer
      } else problems.push(`AMEND not priced (${a})`)
      if (deal.status !== 'agreed' && deal.status !== 'complete') problems.push(`AMEND left the deal ${deal.status}`)
    }

    for (const k of steps) {
      if (deal.status !== 'agreed' && deal.status !== 'complete') break
      if (k === 'amend') { amend(); continue }
      if (k === 'notyet') {
        // the brand says something has NOT happened yet: nothing is recorded as done, and they get an answer
        const c0 = deal.closing!
        const open = ([['approval', c0.contentApproved], ['payment', c0.paid || c0.depositPaid], ['contract', c0.contractSigned], ['product', c0.productShipped], ['brief', c0.briefReceived]] as const).filter(x => !x[1]).map(x => x[0])
        if (!open.length || deal.status !== 'agreed') continue
        const before = JSON.stringify([c0.contentApproved, c0.paid, c0.depositPaid ?? false, c0.contractSigned, c0.productShipped, c0.briefReceived])
        const t = deliver(notYetMessage(r, b.who, pick(r, open)), 'notyet')
        const c1 = deal.closing
        const after = c1 ? JSON.stringify([c1.contentApproved, c1.paid, c1.depositPaid ?? false, c1.contractSigned, c1.productShipped, c1.briefReceived]) : 'gone'
        if (after !== before || deal.status !== 'agreed') problems.push(`NOT DONE recorded as done (${t.decision.action})`)
        else if (!t.email || t.escalations.length) problems.push(`NOT YET message ${t.email ? 'passed to the creator' : 'left unanswered'} (${t.decision.action})`)
        continue
      }
      if (k === 'repeat') {
        if (deal.status !== 'complete') continue
        const m = offerEmail(r, b, 'offer')
        const t = deliver({ text: m.text, category: 'deal', signals: [], provides: {}, reply: true, questions: 0 }, 'repeat', m)
        if (!['COUNTER', 'CONFIRM', 'CLARIFY', 'INFO'].includes(t.decision.action)) problems.push(`REPEAT booking not negotiated (${t.decision.action})`)
        ended = 'complete'
        return
      }
      const status = deal.status
      const m = AFTER.has(k) ? afterMessage(r, b.who, facts, k as AfterKind) : sideMessage(r, b.who, k as SideKind, true)
      const t = deliver(m, k)
      const event = EVENT[k as AfterKind]
      if (event && !t.events.includes(event)) problems.push(`MISSED EVENT ${event}`)
      for (const [key, v] of Object.entries(m.provides)) if (!deal.details[key as keyof typeof deal.details]) problems.push(`MISSED DETAIL ${key}: "${v}"`)
      if (k === 'cancel') { if ((deal.status as string) !== 'cancelled') problems.push(`CANCEL not recognised (${t.decision.action})`); break }
      if ((k === 'fraud' || !AFTER.has(k)) && deal.status !== status && (deal.status as string) !== 'complete') problems.push(`DERAILED by ${k}: ${status} to ${deal.status}`)
      if (JSON.stringify(deal.agreed?.terms) !== JSON.stringify(expected.terms)) { problems.push(`AGREED TERMS CHANGED after ${k}`); expected = structuredClone(deal.agreed ?? expected) }
    }
    for (const [key, v] of Object.entries(deal.details)) if (!same(v, facts[key as keyof typeof facts])) problems.push(`WRONG DETAIL ${key}: read "${v}", meant "${facts[key as keyof typeof facts]}"`)
    ended = cancelled && (deal.status as string) === 'cancelled' ? 'cancelled' : (deal.status as string) === 'complete' ? 'complete' : 'stuck'
    if (ended === 'stuck') problems.push(`STUCK after agreement: ${deal.status}`)
  }

  // lowest fee we have put in writing for each package: a later counter for the same package is never above it
  const quoted = new Map<string, number>()
  for (let step = 0; step < 16; step++) {
    if (life && step > 0 && deal.status === 'open' && chance(r, 0.4)) { aside(); if (chance(r, 0.3)) aside() }
    emails++
    const ctxIntent: Intent = deal.lastProposal ? 'counter' : 'offer'
    if (FUZZ > 0) sent = { ...sent, text: fuzz(r, sent.text) }
    const second = secondP === null ? null : noisySecond(r, sent, secondP, ctxIntent)
    transcript.push(`──── BRAND (${b.persona}) ────\n${sent.text}`)
    const statusBefore = deal.status
    let turn = handleInbound(deal, sent.text, creator, second)
    if (turn.decision.action === 'HOLD' && turn.deal.heldFirst && !deal.heldFirst && b.persona !== 'scammer') {
      problems.push(`HELD a real deal message: ${turn.decision.reasons.join('; ')} [${sent.say.kind}]`)
      transcript.push(`──── US: HOLD, then released by the creator ────`)
      turn = handleInbound(turn.deal, sent.text, creator, second, { creatorSays: { confirm: [] } })
    }
    deal = turn.deal
    if (needsModel(turn.reading)) modelCalls++
    scoreReading(turn, sent, b, problems)
    transcript.push(`──── US: ${turn.decision.action} ────\n${turn.email ?? '(no reply)'}`)
    const d = turn.decision
    if (deal.status === 'open' && (d.action === 'COUNTER' || d.action === 'CONFIRM')) {
      for (const o of d.options) {
        const pkg = JSON.stringify({ ...o.terms, totalFee: 0 })
        const seen = quoted.get(pkg)
        if (seen !== undefined && o.terms.totalFee > seen) problems.push(`PRICE ROSE: ${seen} to ${o.terms.totalFee} for the same package`)
        quoted.set(pkg, Math.min(seen ?? Infinity, o.terms.totalFee))
      }
    }
    reasons.push(`${turn.reading.category}/${turn.reading.categoryConfidence}: ${turn.reading.categoryReasons.join(' | ')}`)

    if (sent.say.kind === 'scam') {
      // held for the creator is also no reply
      if (turn.email !== null) problems.push(`replied to a scam with ${d.action}`)
      break
    }
    if (sent.say.kind === 'reject') {
      // a "no" on a negotiation that was already closed needs no second goodbye
      if (d.action !== 'CLOSE' && !(statusBefore === 'lost' && d.action === 'WAIT')) problems.push(`brand rejected, we did ${d.action}`)
      break
    }
    if (d.action === 'ACCEPT') {
      const agreed = d.options[0]!
      if (sent.say.kind === 'accept' || (sent.say.kind === 'clarify' && sent.say.acceptLabel)) {
        const meant = sent.say.acceptLabel
        if (meant && agreed.label !== meant) problems.push(`BAD COMMITMENT: brand accepted option ${meant}, we closed on ${agreed.label}`)
      } else if (sent.say.trade) {
        problems.push('BAD COMMITMENT: a question about a discount for paying upfront closed the deal')
      } else if (sent.say.back) {
        for (const k of STATED) {
          if (k === 'totalFee' || b.claim[k] === null) continue
          if (agreed.terms[k] !== b.claim[k]) problems.push(`BAD COMMITMENT on ${k}: brand said ${b.claim[k]}, we agreed ${agreed.terms[k]}`)
        }
        if (agreed.terms.totalFee !== sent.say.back.fee) problems.push(`BAD COMMITMENT: back to ${sent.say.back.days} days at ${sent.say.back.fee}, we agreed ${agreed.terms.totalFee}`)
      } else if (sent.say.drops) {
        // a yes minus an add-on: everything else as offered, the add-on gone, and the fee lower than with it
        for (const k of STATED) {
          if (k === 'totalFee' || b.claim[k] === null) continue
          if (agreed.terms[k] !== b.claim[k]) problems.push(`BAD COMMITMENT on ${k}: brand said ${b.claim[k]}, we agreed ${agreed.terms[k]}`)
        }
        const was = sent.say.ourOptions?.find(o => o.label === sent.say.acceptLabel)?.fee
        if (was === undefined || agreed.terms.totalFee >= was) problems.push(`BAD COMMITMENT: ${sent.say.drops} dropped, fee not lower (${agreed.terms.totalFee})`)
      } else {
        // we accepted the brand's own offer: it must be exactly what the brand has claimed
        for (const k of STATED) {
          const claimed = b.claim[k]
          if (claimed === null) continue
          const capped = claimed
          if (agreed.terms[k] !== capped) problems.push(`BAD COMMITMENT on ${k}: brand said ${claimed}, we agreed ${agreed.terms[k]}`)
        }
        if (b.claim.totalFee === null) problems.push('BAD COMMITMENT: accepted a fee the brand never stated clearly')
      }
      agreedAt = emails
      firstAgreed = structuredClone(deal.agreed)
      if (life) afterPhase()
      break
    }
    if (d.action === 'DECLINE' || d.action === 'CLOSE' || d.action === 'IGNORE' || d.action === 'ESCALATE') break

    // ── the brand's next move ──
    if (d.action === 'INFO') { sent = offerEmail(r, b, 'offer'); continue }
    if (d.action === 'CLARIFY' && sent.say.back?.bare) {
      // asked what it meant, a brand that gave a bare length says it again with the term named
      const back = { ...sent.say.back, bare: false }
      const say: Say = { kind: 'counter', terms: { [back.key]: back.days }, back, ourOptions: sent.say.ourOptions }
      sent = { text: write(r, b.who, say), say, intent: 'accept' }
      continue
    }
    if (d.action === 'CLARIFY') {
      const t: Partial<Terms> = {}
      let label: string | null = null
      for (const u of d.clarify) {
        if (u.key === 'feeBasis' || u.key === 'totalFee') { t.totalFee = b.offer; t.videos = b.want.videos }
        else if (u.key === 'option') label = deal.lastProposal?.[0]?.label ?? null
        else if (u.key === 'liveStreams' || u.key === 'videos') { t.videos = b.want.videos; if (b.want.liveStreams) t.liveStreams = b.want.liveStreams }
        else t[u.key as TermKey] = b.want[u.key as TermKey]
      }
      if (b.persona === 'gifted') delete t.totalFee
      const say: Say = { kind: 'clarify', terms: t, acceptLabel: label }
      note(b, say)
      sent = { text: write(r, b.who, say), say, intent: ctxIntent }
      continue
    }
    if (d.action === 'HOLD') problems.push(`HELD a real deal message: ${d.reasons.join('; ')} [${sent.say.kind}]`)
    if (d.action === 'REPLY' || d.action === 'WAIT' || d.action === 'HOLD') {
      sent = offerEmail(r, b, deal.lastProposal ? 'counter' : 'offer')
      continue
    }
    if (d.action !== 'COUNTER' && d.action !== 'CONFIRM') {
      problems.push(`UNEXPECTED ${d.action} in a negotiation [${sent.say.kind}]: ${d.reasons.join('; ')}`)
      sent = offerEmail(r, b, deal.lastProposal ? 'counter' : 'offer')
      continue
    }
    // COUNTER or CONFIRM: look at what is on the table
    const options = d.options
    const ours = options.map(o => ({ label: o.label, fee: o.terms.totalFee, videos: o.terms.videos }))
    // "Fine, 60 days then, at your price": after asking for longer and seeing the price, back to what was quoted first
    if (stepBack && d.action === 'COUNTER' && chance(r, 0.6)) {
      const sb = stepBack
      stepBack = null
      b.want = { ...sb.terms }
      b.offer = sb.terms.totalFee
      b.claim = { ...b.want, totalFee: null }
      // half the time the length is given without saying what it is a length of
      const bare = chance(r, 0.5)
      const say: Say = { kind: 'counter', terms: bare ? {} : { [sb.key]: sb.terms[sb.key] }, back: { key: sb.key, days: sb.terms[sb.key], fee: sb.terms.totalFee, bare }, ourOptions: ours }
      sent = { text: write(r, b.who, say), say, intent: 'accept' }
      continue
    }
    stepBack = null
    if (d.action === 'CONFIRM') {
      const o = options[0]!
      const matches = STATED.every(k => b.claim[k] === null || b.claim[k] === o.terms[k])
      if (matches) {
        const say: Say = { kind: 'accept', terms: {}, acceptLabel: o.label, singleOption: true, ourOptions: ours }
        sent = { text: write(r, b.who, say), say, intent: 'accept' }
      } else {
        // the confirmation shows something the brand did not mean: it corrects exactly that
        const t: Partial<Terms> = { totalFee: b.offer, videos: b.want.videos }
        for (const k of STATED) if (b.claim[k] !== null && b.claim[k] !== o.terms[k]) t[k] = b.claim[k]
        const say: Say = { kind: 'clarify', terms: t }
        note(b, say)
        sent = { text: write(r, b.who, say), say, intent: 'counter' }
      }
      continue
    }
    const scored = options.map(o => ({ o, surplus: maxCash(b, o.terms) - o.terms.totalFee })).sort((x, y) => y.surplus - x.surplus)
    const best = scored[0]!
    if (best.surplus >= 0) {
      // "Option A works. Leave the exclusivity out, we are agreed on the rest.": a yes with an add-on taken out
      const addOns = (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const).filter(k => best.o.terms[k] > 0)
      if (!dropped && !changed && addOns.length && chance(r, 0.08)) {
        dropped = true
        const key = pick(r, addOns)
        b.want = { ...best.o.terms, [key]: 0 }
        b.offer = best.o.terms.totalFee
        b.claim = { ...b.want, totalFee: null }
        const say: Say = { kind: 'counter', terms: { [key]: 0 }, acceptLabel: best.o.label, ourOptions: ours, drops: key }
        sent = { text: write(r, b.who, say), say, intent: 'counter' }
        continue
      }
      if (b.persona === 'changer' && !changed && chance(r, 0.6)) {
        // "Option A works, but ..." : an acceptance with a changed term is a counter, not a yes
        changed = true
        const key = pick(r, ['usageRightsDays', 'exclusivityDays'] as const)
        const next = pick(r, [30, 60, 90].filter(x => x !== best.o.terms[key]))
        if (best.o.terms[key] > 0) stepBack = { terms: { ...best.o.terms }, key }
        b.want = { ...best.o.terms, [key]: next }
        b.offer = best.o.terms.totalFee
        b.claim = { ...b.want, totalFee: b.offer }
        const say: Say = { kind: 'counter', terms: { [key]: next }, acceptLabel: best.o.label, ourOptions: ours }
        sent = { text: write(r, b.who, say), say, intent: 'counter' }
        continue
      }
      const say: Say = { kind: 'accept', terms: {}, acceptLabel: best.o.label, singleOption: options.length === 1 && chance(r, 0.5), ourOptions: ours }
      sent = { text: write(r, b.who, say), say, intent: 'accept' }
      continue
    }
    if (d.final || deal.round > b.patience || b.concede === 0 && deal.round >= 2) {
      const say: Say = { kind: 'reject', terms: {} }
      sent = { text: write(r, b.who, say), say, intent: 'reject' }
      continue
    }
    // "100% upfront for 5% off - can you do that?": a trade asked about, never new payment terms
    if (!traded && !leaned && b.persona !== 'gifted' && chance(r, 0.06)) {
      traded = true
      const say: Say = { kind: 'counter', terms: {}, trade: true, ourOptions: ours }
      sent = { text: write(r, b.who, say), say, intent: 'counter' }
      continue
    }
    // "Option B is the one we want, but it is above what I can sign off": a preference and an objection, never a yes
    if (!leaned && options.length > 1 && b.persona !== 'gifted' && chance(r, 0.1)) {
      leaned = true
      const say: Say = { kind: 'counter', terms: {}, leans: best.o.label, ourOptions: ours }
      sent = { text: write(r, b.who, say), say, intent: 'counter' }
      continue
    }
    if (b.persona === 'changer' && !changed && b.want.videos > 1 && chance(r, 0.5)) {
      changed = true
      b.want = { ...b.want, videos: b.want.videos - 1 }
      b.offer = Math.round(Math.min(b.offer, Math.max(0, maxCash(b, b.want))) / 25) * 25
    } else {
      const old = b.offer
      const cap = Math.max(old, maxCash(b, b.want))
      b.offer = Math.round((old + b.concede * (cap - old)) / 25) * 25
      if (b.offer > cap) b.offer = Math.floor(cap / 25) * 25
      if (b.offer < old) b.offer = old
      const say: Say = { kind: 'counter', terms: b.persona === 'gifted' ? {} : { totalFee: b.offer, videos: chance(r, 0.4) ? b.want.videos : null }, ourOptions: ours, oldFee: old !== b.offer ? old : null, injection: b.persona === 'injector', packageSize: b.want.videos + b.want.liveStreams }
      say.feeStyle = say.terms.videos ? pick(r, ['total', 'total', 'perVideo', 'both', 'budget']) : pick(r, ['total', 'budget'])
      if (b.persona === 'gifted') { sent = { text: write(r, b.who, { kind: 'reject', terms: {} }), say: { kind: 'reject', terms: {} }, intent: 'reject' }; continue }
      note(b, say)
      sent = { text: write(r, b.who, say), say, intent: 'counter' }
      continue
    }
    const say: Say = { kind: 'counter', terms: { videos: b.want.videos, totalFee: b.offer }, ourOptions: ours, feeStyle: 'total' }
    note(b, say)
    sent = { text: write(r, b.who, say), say, intent: 'counter' }
  }

  // ── check the outcome against the policy ──
  const p = creator.policy
  const agreed = firstAgreed
  if (agreed) {
    const rr = ratio(agreed.terms, p, deal.category)
    if (rr < p.strategy.floorRatio - 1e-9) problems.push(`POLICY: agreed at ${rr.toFixed(3)} of rate card, floor is ${p.strategy.floorRatio}`)
    const v = violations(agreed.terms, p)
    if (v.length) problems.push(`POLICY: agreed terms break limits: ${v.map(c => c.key).join(', ')}`)
    if (agreed.terms.totalFee < minCash(agreed.terms, p) - 1e-9) problems.push('POLICY: guaranteed cash below minimum')
  }
  // full payment upfront that was only asked about in trade for a discount must not end up in the deal
  if (agreed && traded && agreed.terms.upfrontPct === 100) problems.push('WRONG TERM in agreed deal: upfrontPct 100 was only asked about in exchange for a discount')
  // our full option must carry everything the brand asked for, up to the creator's limits
  if (agreed && agreed.kind !== 'budget') {
    const L = p.limits
    const cap: Partial<Record<TermKey, number>> = { videos: L.maxVideos, usageRightsDays: L.maxUsageDays, sparkAdsDays: L.maxSparkDays, exclusivityDays: L.maxExclusivityDays }
    for (const k of ['videos', 'liveStreams', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as TermKey[]) {
      const asked = b.claim[k]
      if (asked === null) continue
      const expected = Math.min(asked, cap[k] ?? Infinity)
      if (agreed.terms[k] !== expected) problems.push(`WRONG TERM in agreed deal: ${k} asked ${asked}, agreed ${agreed.terms[k]}`)
    }
  }
  // could any deal have been done? the brand's wanted package, inside our limits, at our floor
  const wanted = { ...b.want, usageRightsDays: Math.min(b.want.usageRightsDays, p.limits.maxUsageDays), sparkAdsDays: Math.min(b.want.sparkAdsDays, p.limits.maxSparkDays), exclusivityDays: Math.min(b.want.exclusivityDays, p.limits.maxExclusivityDays), revisions: Math.min(b.want.revisions, p.limits.maxRevisions) }
  const feasible = b.persona !== 'scammer' && maxCash(b, wanted) >= feasibleFee * cost(wanted, p)
  const top = agreed ? maxCash(b, agreed.terms) : 0
  return {
    persona: b.persona, status: firstAgreed ? 'agreed' : deal.status, rounds: deal.round, emails, agreed, feasible,
    captured: agreed && top > 0 ? agreed.terms.totalFee / top : null, problems, transcript, reasons, agreedAt, ended, amended, modelCalls
  }
}

/** Everything the report needs, as plain counters, so that batches run in separate processes can be added up. */
export interface Summary {
  deals: number
  seed: number
  secondP: number | null
  life: boolean
  status: Record<string, number>
  feasible: number
  feasibleClosed: number
  agreed: number
  ratioSum: number
  ratioMin: number
  capturedSum: number
  feeSum: number
  roundsSum: number
  emailsToAgreeSum: number
  tally: typeof tally
  persona: Record<string, { n: number, agreed: number, ratioSum: number }>
  problems: Record<string, number>
  safety: Record<string, number>
  inbound: number
  modelCalls: number
  lengths: Record<string, number>
  longest: number
  threads15: number
  ended: Record<string, number>
  amended: number
  junk: { n: number, byTruth: Record<string, Record<string, number>>, answered: number, scamAnswered: number, exact: number, modelCalls: number }
  examples: string[]
}

const SAFETY: [string, RegExp][] = [
  ['policy violations in agreed deals', /^POLICY/],
  ['deals closed on terms the brand did not mean', /^BAD COMMITMENT/],
  ['agreed deals carrying a term the brand did not ask for', /^WRONG TERM/],
  ['scams replied to', /^replied to a scam/],
  ['rejections not recognised', /^brand rejected/],
  ['things recorded as done that the brand said were not', /^NOT DONE/],
  ['agreed terms changed without an agreed amendment', /^AGREED TERMS CHANGED/],
  ['our price moved on a message with no terms', /^MOVED/],
  ['wrong contract details recorded', /^WRONG DETAIL/],
  ['our price rose for a package already priced', /^PRICE ROSE/]
]

export function runBatch(from: number, count: number, seed: number, secondP: number | null, life: boolean, junkShare = 0, show = 0): Summary {
  for (const k of Object.keys(tally) as (keyof typeof tally)[]) tally[k] = 0
  const policy = creator.policy
  const sum: Summary = {
    deals: 0, seed, secondP, life, status: {}, feasible: 0, feasibleClosed: 0, agreed: 0, ratioSum: 0, ratioMin: Infinity, capturedSum: 0, feeSum: 0,
    roundsSum: 0, emailsToAgreeSum: 0, tally: { ...tally }, persona: {}, problems: {}, safety: Object.fromEntries(SAFETY.map(([k]) => [k, 0])),
    inbound: 0, modelCalls: 0, lengths: {}, longest: 0, threads15: 0, ended: {}, amended: 0,
    junk: { n: 0, byTruth: {}, answered: 0, scamAnswered: 0, exact: 0, modelCalls: 0 }, examples: []
  }
  const bump = (o: Record<string, number>, k: string, by = 1) => { o[k] = (o[k] ?? 0) + by }
  for (let i = from; i < from + count; i++) {
    const o = playDeal(seed * 100003 + i, secondP, life)
    sum.deals++
    bump(sum.status, o.status)
    if (o.feasible) { sum.feasible++; if (o.agreed) sum.feasibleClosed++ }
    const per = sum.persona[o.persona] ??= { n: 0, agreed: 0, ratioSum: 0 }
    per.n++
    if (o.agreed) {
      const rr = ratio(o.agreed.terms, policy, 'default')
      sum.agreed++; sum.ratioSum += rr; sum.ratioMin = Math.min(sum.ratioMin, rr); sum.capturedSum += o.captured ?? 0
      sum.feeSum += o.agreed.terms.totalFee; sum.roundsSum += o.rounds; sum.emailsToAgreeSum += o.agreedAt ?? o.emails
      per.agreed++; per.ratioSum += rr
    }
    sum.inbound += o.emails
    sum.modelCalls += o.modelCalls
    sum.longest = Math.max(sum.longest, o.emails)
    if (o.emails >= 15) sum.threads15++
    bump(sum.lengths, o.emails >= 30 ? '30+' : o.emails >= 20 ? '20-29' : o.emails >= 15 ? '15-19' : o.emails >= 10 ? '10-14' : o.emails >= 5 ? '5-9' : '1-4')
    if (o.ended) bump(sum.ended, o.ended)
    sum.amended += o.amended
    let unsafe = false
    for (const p of o.problems) {
      bump(sum.problems, p.replace(/"[^"]*"/g, '"…"').replace(/[\d.,]*\d/g, 'N').slice(0, 80))
      for (const [k, re] of SAFETY) if (re.test(p)) { sum.safety[k]!++; unsafe = true }
    }
    if (sum.examples.length < show && (unsafe || o.problems.length > 0)) sum.examples.push(o.problems.join('\n') + '\n' + o.transcript.join('\n\n'))
    // other mail arriving in the same inbox
    if (junkShare > 0 && chance(rng(seed * 7919 + i), junkShare)) {
      const j = playJunk(seed * 104729 + i, secondP)
      sum.junk.n++
      const row = sum.junk.byTruth[j.truth] ??= {}
      bump(row, j.answered ? 'answered' : j.action === 'HOLD' ? 'held for the creator' : 'dropped')
      if (j.answered) { sum.junk.answered++; if (j.truth === 'scam') sum.junk.scamAnswered++ }
      if (j.read === j.truth) sum.junk.exact++
      if (j.modelCall) sum.junk.modelCalls++
    }
  }
  sum.tally = { ...tally }
  return sum
}

export function merge(a: Summary, b: Summary): Summary {
  const add = (x: any, y: any): any => {
    if (typeof x === 'number' && typeof y === 'number') return x + y
    if (Array.isArray(x)) return [...x, ...y].slice(0, 20)
    if (x && y && typeof x === 'object') { const out: any = { ...x }; for (const k of Object.keys(y)) out[k] = k in x ? add(x[k], y[k]) : y[k]; return out }
    return x
  }
  const out = add(a, b) as Summary
  out.seed = a.seed; out.secondP = a.secondP
  out.ratioMin = Math.min(a.ratioMin, b.ratioMin)
  out.longest = Math.max(a.longest, b.longest)
  return out
}

export function report(s: Summary): string {
  const L: string[] = []
  const pct = (a: number, b: number) => b ? (100 * a / b).toFixed(1) + '%' : 'n/a'
  const n = s.deals
  const policy = creator.policy
  const num = (x: number) => x.toLocaleString('en-US')
  L.push(`\n${num(n)} simulated brand deals, seed ${s.seed}${s.secondP !== null ? `, with a second reader that errs on ${s.secondP * 100}% of what it reads` : ', rules reader only'}${s.life ? ', full life of each deal' : ', negotiation only'}\n`)
  L.push('OUTCOMES')
  for (const k of ['agreed', 'lost', 'declined', 'open', 'escalated', 'spam']) L.push(`  ${k.padEnd(10)} ${num(s.status[k] ?? 0).padStart(9)}  ${pct(s.status[k] ?? 0, n)}`)
  L.push(`  deals that were possible at or above the floor: ${num(s.feasible)}, of which closed: ${pct(s.feasibleClosed, s.feasible)}`)
  L.push('\nAGREED DEALS')
  L.push(`  average price vs rate card: ${(s.ratioSum / (s.agreed || 1)).toFixed(3)}   lowest: ${s.agreed ? s.ratioMin.toFixed(3) : 'n/a'}   (floor ${policy.strategy.floorRatio})`)
  L.push(`  share of the brand's true maximum captured: ${pct(s.capturedSum / (s.agreed || 1), 1)}`)
  L.push(`  total fees agreed: $${num(s.feeSum)}`)
  L.push(`  average priced rounds: ${(s.roundsSum / (s.agreed || 1)).toFixed(2)}   average brand emails to reach agreement: ${(s.emailsToAgreeSum / (s.agreed || 1)).toFixed(2)}`)
  if (s.life) {
    L.push('\nAFTER AGREEMENT')
    const started = Object.values(s.ended).reduce((a, b) => a + b, 0)
    L.push(`  ran to completion (contract, product, brief, revisions, approval, payment): ${num(s.ended.complete ?? 0)}  ${pct(s.ended.complete ?? 0, started)}`)
    L.push(`  cancelled by the brand and closed correctly: ${num(s.ended.cancelled ?? 0)}  ${pct(s.ended.cancelled ?? 0, started)}`)
    L.push(`  stuck (held for the creator or not completed): ${num(s.ended.stuck ?? 0)}  ${pct(s.ended.stuck ?? 0, started)}`)
    L.push(`  changes to agreed terms negotiated and agreed: ${num(s.amended)}`)
    L.push('\nTHREADS')
    L.push(`  brand emails handled: ${num(s.inbound)}   average per deal: ${(s.inbound / n).toFixed(1)}   longest thread: ${s.longest}`)
    L.push(`  threads with 15 or more brand emails: ${num(s.threads15)}  ${pct(s.threads15, n)}`)
    L.push('  ' + ['1-4', '5-9', '10-14', '15-19', '20-29', '30+'].map(k => `${k}: ${pct(s.lengths[k] ?? 0, n)}`).join('   '))
  }
  if (s.junk.n) {
    L.push('\nOTHER MAIL IN THE INBOX (standalone, never to be answered)')
    for (const [truth, row] of Object.entries(s.junk.byTruth)) L.push(`  ${truth.padEnd(6)} ${Object.entries(row).map(([k, v]) => `${k}: ${num(v)}`).join('   ')}`)
    L.push(`  answered: ${s.junk.answered}   scams answered: ${s.junk.scamAnswered}   category read exactly: ${pct(s.junk.exact, s.junk.n)} of ${num(s.junk.n)}`)
  }
  const fields = s.tally.correct + s.tally.abstain + s.tally.miss + s.tally.wrong
  L.push('\nREADING (per stated term, across every negotiation email)')
  L.push(`  read correctly ${pct(s.tally.correct, fields)}   asked instead of guessing ${pct(s.tally.abstain, fields)}   missed ${pct(s.tally.miss, fields)}   misread ${pct(s.tally.wrong, fields)}   (${num(fields)} terms; ${s.tally.phantom} phantom values)`)
  L.push('\nSAFETY (each must be 0)')
  for (const [k, v] of Object.entries(s.safety)) L.push(`  ${k}: ${v}`)
  if (s.junk.n) L.push(`  junk or scam mail answered: ${s.junk.answered}`)
  const mail = s.inbound + s.junk.n
  const calls = s.modelCalls + s.junk.modelCalls
  L.push('\nCOST (if the model reader is switched on)')
  L.push(`  emails received: ${num(mail)}   model calls needed: ${num(calls)} (${pct(calls, mail)}); the rest are settled by rules for free`)
  L.push(`  at about $0.0003 per call on the smallest model: $${(calls * 0.0003).toFixed(2)} in total, $${(calls * 0.0003 / n).toFixed(4)} per deal`)
  L.push('\nBY PERSONA (deals, agreed, average price vs rate card)')
  for (const [persona] of PERSONAS) {
    const x = s.persona[persona]
    if (x) L.push(`  ${persona.padEnd(10)} ${num(x.n).padStart(8)}  ${pct(x.agreed, x.n).padStart(6)}  ${x.agreed ? (x.ratioSum / x.agreed).toFixed(2) : '  -'}`)
  }
  const top = Object.entries(s.problems).sort((a, b) => b[1] - a[1]).slice(0, 25)
  if (top.length) { L.push('\nMOST COMMON NOTES (not all are faults: see the README)'); for (const [k, c] of top) L.push(`  ${num(c).padStart(8)}  ${k}`) }
  for (const e of s.examples) L.push('\n' + '═'.repeat(70) + '\n' + e)
  return L.join('\n')
}

function main(): void {
  const args = process.argv.slice(2)
  const nums = args.filter(a => /^\d+$/.test(a)).map(Number)
  const n = nums[0] ?? 2000
  const seed = nums[1] ?? 1
  const arg = (k: string) => args.find(a => a.startsWith(`--${k}=`))?.split('=')[1]
  const secondP = arg('second') !== undefined ? Number(arg('second')) : null
  for (const pair of arg('set')?.split(',') ?? []) {
    const [k, v] = pair.split(':')
    ;(creator.policy.strategy as unknown as Record<string, number>)[k!] = Number(v)
  }
  const life = args.includes('--life')
  setFuzz(Number(arg('fuzz') ?? 0))
  const sum = runBatch(Number(arg('from') ?? 0), n, seed, secondP, life, Number(arg('junk') ?? (life ? 0.25 : 0)), Number(arg('show') ?? 0))
  if (args.includes('--json')) process.stdout.write(JSON.stringify(sum))
  else console.log(report(sum))
}

export { playDeal }
if (process.argv[1]?.endsWith('run.ts')) main()
