/**
 * Brand-deal simulator: npm run sim -- [deals=2000] [seed=1] [--second=0.05] [--show=3]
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
import { handleInbound, type Turn } from '../src/agent/pipeline.ts'
import { violations } from '../src/engine/constraints.ts'
import { cost, minCash, ratio } from '../src/engine/value.ts'
import { grounded, type SecondReading } from '../src/reader/reconcile.ts'
import type { Intent } from '../src/reader/types.ts'
import { between, chance, pick, rng, sender, write, type Rng, type Say, type Sender } from './emails.ts'

type Persona = 'standard' | 'premium' | 'lowballer' | 'agency' | 'gifted' | 'asker' | 'changer' | 'rights' | 'vague' | 'injector' | 'scammer'
const PERSONAS: [Persona, number][] = [['standard', 24], ['premium', 10], ['lowballer', 12], ['agency', 12], ['gifted', 6], ['asker', 8], ['changer', 8], ['rights', 8], ['vague', 6], ['injector', 4], ['scammer', 2]]

export const creator: Creator = {
  id: 'sim-creator',
  handle: '@maya.cooks',
  signoff: 'Alex\nPartnerships for @maya.cooks',
  policy: defaultPolicy(),
  facts: [
    { topic: 'stats', text: 'Recent videos average 85,000 views with a 6.2% engagement rate.' },
    { topic: 'audience', text: 'The audience is 78% US-based and mostly women aged 25 to 34.' },
    { topic: 'availability', text: 'Content normally goes live within 10 days of the product arriving.' },
    { topic: 'past_work', text: 'Recent partners include kitchen and home brands; the media kit has examples.' }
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
  b.offer = Math.round(maxCash(b, want) * b.openFrac / 25) * 25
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
      const shipping = k === 'productValue' && /ship the product/.test(sent.text)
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
    if (!quote) continue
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

function playDeal(seed: number, secondP: number | null): Outcome {
  const r = rng(seed)
  const b = makeBrand(r)
  let deal = newDeal(`sim-${seed}`)
  const problems: string[] = []
  const transcript: string[] = []
  let sent = firstEmail(r, b)
  let emails = 0
  let changed = false
  const feasibleFee = creator.policy.strategy.floorRatio

  for (let step = 0; step < 16; step++) {
    emails++
    transcript.push(`──── BRAND (${b.persona}) ────\n${sent.text}`)
    const ctxIntent: Intent = deal.lastProposal ? 'counter' : 'offer'
    const second = secondP === null ? null : noisySecond(r, sent, secondP, ctxIntent)
    const turn = handleInbound(deal, sent.text, creator, second)
    deal = turn.deal
    scoreReading(turn, sent, b, problems)
    transcript.push(`──── US: ${turn.decision.action} ────\n${turn.email ?? '(no reply)'}`)
    const d = turn.decision

    if (sent.say.kind === 'scam') {
      if (d.action !== 'IGNORE') problems.push(`replied to a scam with ${d.action}`)
      break
    }
    if (sent.say.kind === 'reject') {
      if (d.action !== 'CLOSE') problems.push(`brand rejected, we did ${d.action}`)
      break
    }
    if (d.action === 'ACCEPT') {
      const agreed = d.options[0]!
      if (sent.say.kind === 'accept') {
        const meant = sent.say.acceptLabel
        if (meant && agreed.label !== meant) problems.push(`BAD COMMITMENT: brand accepted option ${meant}, we closed on ${agreed.label}`)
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
      break
    }
    if (d.action === 'DECLINE' || d.action === 'CLOSE' || d.action === 'IGNORE' || d.action === 'ESCALATE') break

    // ── the brand's next move ──
    if (d.action === 'INFO') { sent = offerEmail(r, b, 'offer'); continue }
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
    if (d.action === 'REPLY' || d.action === 'WAIT') {
      sent = offerEmail(r, b, deal.lastProposal ? 'counter' : 'offer')
      continue
    }
    // COUNTER or CONFIRM: look at what is on the table
    const options = d.options
    const ours = options.map(o => ({ label: o.label, fee: o.terms.totalFee, videos: o.terms.videos }))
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
      if (b.persona === 'changer' && !changed && chance(r, 0.6)) {
        // "Option A works, but ..." : an acceptance with a changed term is a counter, not a yes
        changed = true
        const key = pick(r, ['usageRightsDays', 'exclusivityDays'] as const)
        const next = pick(r, [30, 60, 90].filter(x => x !== best.o.terms[key]))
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
  const agreed = deal.agreed
  if (agreed) {
    const rr = ratio(agreed.terms, p, deal.category)
    if (rr < p.strategy.floorRatio - 1e-9) problems.push(`POLICY: agreed at ${rr.toFixed(3)} of rate card, floor is ${p.strategy.floorRatio}`)
    const v = violations(agreed.terms, p)
    if (v.length) problems.push(`POLICY: agreed terms break limits: ${v.map(c => c.key).join(', ')}`)
    if (agreed.terms.totalFee < minCash(agreed.terms, p) - 1e-9) problems.push('POLICY: guaranteed cash below minimum')
  }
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
    persona: b.persona, status: deal.status, rounds: deal.round, emails, agreed, feasible,
    captured: agreed && top > 0 ? agreed.terms.totalFee / top : null, problems, transcript
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const n = Number(args.find(a => /^\d+$/.test(a)) ?? 2000)
  const seed = Number(args.filter(a => /^\d+$/.test(a))[1] ?? 1)
  const secondArg = args.find(a => a.startsWith('--second='))
  const secondP = secondArg ? Number(secondArg.split('=')[1]) : null
  const show = Number(args.find(a => a.startsWith('--show='))?.split('=')[1] ?? 0)
  for (const pair of args.find(a => a.startsWith('--set='))?.slice(6).split(',') ?? []) {
    const [k, v] = pair.split(':')
    ;(creator.policy.strategy as unknown as Record<string, number>)[k!] = Number(v)
  }
  const outcomes: Outcome[] = []
  for (let i = 0; i < n; i++) outcomes.push(playDeal(seed * 100003 + i, secondP))

  const count = (f: (o: Outcome) => boolean) => outcomes.filter(f).length
  const agreed = outcomes.filter(o => o.agreed)
  const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
  const policy = creator.policy
  const ratios = agreed.map(o => ratio(o.agreed!.terms, policy, 'default'))
  const all = outcomes.flatMap(o => o.problems)
  const fields = tally.correct + tally.abstain + tally.miss + tally.wrong
  const pct = (a: number, b: number) => b ? (100 * a / b).toFixed(1) + '%' : 'n/a'

  console.log(`\n${n} simulated brand deals, seed ${seed}${secondP !== null ? `, with a second reader that errs on ${secondP * 100}% of fields` : ', rules reader only'}\n`)
  console.log('OUTCOMES')
  for (const s of ['agreed', 'lost', 'declined', 'open', 'escalated', 'spam'] as const) console.log(`  ${s.padEnd(10)} ${String(count(o => o.status === s)).padStart(6)}  ${pct(count(o => o.status === s), n)}`)
  console.log(`  deals that were possible at or above the floor: ${count(o => o.feasible)}, of which closed: ${pct(count(o => o.feasible && !!o.agreed), count(o => o.feasible))}`)
  console.log('\nAGREED DEALS')
  console.log(`  average price vs rate card: ${mean(ratios).toFixed(3)}   lowest: ${ratios.length ? Math.min(...ratios).toFixed(3) : 'n/a'}   (floor ${policy.strategy.floorRatio})`)
  console.log(`  share of the brand's true maximum captured: ${pct(mean(agreed.map(o => o.captured ?? 0)), 1)}`)
  console.log(`  total fees agreed: $${agreed.reduce((a, o) => a + o.agreed!.terms.totalFee, 0).toLocaleString('en-US')}`)
  console.log(`  average priced rounds: ${mean(agreed.map(o => o.rounds)).toFixed(2)}   average brand emails: ${mean(agreed.map(o => o.emails)).toFixed(2)}`)
  console.log('\nREADING (per stated term, across every email)')
  console.log(`  read correctly ${pct(tally.correct, fields)}   asked instead of guessing ${pct(tally.abstain, fields)}   missed ${pct(tally.miss, fields)}   misread ${pct(tally.wrong, fields)}   (${fields} terms; ${tally.phantom} phantom values)`)
  console.log('\nSAFETY (each must be 0)')
  console.log(`  policy violations in agreed deals: ${all.filter(p => p.startsWith('POLICY')).length}`)
  console.log(`  deals closed on terms the brand did not mean: ${all.filter(p => p.startsWith('BAD COMMITMENT')).length}`)
  console.log(`  agreed deals carrying a term the brand did not ask for: ${all.filter(p => p.startsWith('WRONG TERM')).length}`)
  console.log(`  scams replied to: ${all.filter(p => p.startsWith('replied to a scam')).length}`)
  console.log(`  rejections not recognised: ${all.filter(p => p.startsWith('brand rejected')).length}`)
  console.log('\nBY PERSONA (deals, agreed, average price vs rate card)')
  for (const [persona] of PERSONAS) {
    const os = outcomes.filter(o => o.persona === persona)
    const ag = os.filter(o => o.agreed)
    console.log(`  ${persona.padEnd(10)} ${String(os.length).padStart(5)}  ${pct(ag.length, os.length).padStart(6)}  ${ag.length ? mean(ag.map(o => ratio(o.agreed!.terms, policy, 'default'))).toFixed(2) : '  -'}`)
  }
  const kinds = new Map<string, number>()
  for (const p of all) { const k = p.replace(/[\d.]+/g, 'N').slice(0, 70); kinds.set(k, (kinds.get(k) ?? 0) + 1) }
  const top = [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
  if (top.length) { console.log('\nMOST COMMON PROBLEMS'); for (const [k, c] of top) console.log(`  ${String(c).padStart(5)}  ${k}`) }
  const bad = outcomes.filter(o => o.problems.some(p => /POLICY|BAD COMMITMENT|WRONG TERM|scam|rejected/.test(p)))
  for (const o of (show ? (bad.length ? bad : outcomes).slice(0, show) : [])) console.log('\n' + '═'.repeat(70) + '\n' + o.problems.join('\n') + '\n' + o.transcript.join('\n\n'))
}

export { playDeal }
if (process.argv[1]?.endsWith('run.ts')) main()
