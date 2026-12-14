/**
 * The decision. Plain code, no model: given the deal so far, what the email said, and the
 * creator's policy, choose the action and every number in it.
 */
import { newClosing, type Deal, type Option } from '../domain/deal.ts'
import type { Policy } from '../domain/policy.ts'
import { TERM_KEYS, mergeTerms, type Terms } from '../domain/terms.ts'
import type { Details, Reading, Signal, Unresolved } from '../reader/types.ts'
import { clamp, type Change } from './constraints.ts'
import { buildOptions, priceOption } from './counter.ts'
import { nextAsk } from './strategy.ts'
import { TERM_LABEL } from '../domain/terms.ts'
import { cost, minCash, niceCeil, ratio, resolve } from './value.ts'

export type Action =
  | 'ACCEPT'    // the brand said yes to terms we wrote out: agreed on exactly `options[0]`
  | 'COUNTER'   // propose `options`
  | 'CONFIRM'   // their offer is acceptable: restate it in full and ask for a yes before anything is agreed
  | 'CLARIFY'   // ask the brand about `clarify`
  | 'INFO'      // no deliverables yet: quote rates, ask what they need
  | 'REPLY'     // nothing new on terms: answer questions only
  | 'WAIT'      // nothing to answer
  | 'DECLINE'   // we walk away
  | 'CLOSE'     // they walked away
  | 'ESCALATE'  // needs the creator
  | 'IGNORE'    // scam or spam: no reply
  | 'FOLLOWUP'  // after agreement: acknowledge what happened, answer, ask for what is still missing
  | 'HOLD'      // no reply; the creator is told why

/** A sentence the reply should contain. The words live in the renderer; none of them carries a number. */
export type Note =
  | 'balance' | 'call' | 'attachment' | 'chase' | 'nudge' | 'handoff' | 'english' | 'cancelled' | 'restate' | 'change_unclear'
  | 'date_check' | 'no_record' | 'leaving' | 'extension_go' | 'checking' | 'original_stands' | 'contract_received' | 'contract_signed' | 'shipped' | 'paid'
  | 'brief' | 'revision' | 'revision_extra' | 'approved' | 'status' | 'details_thanks' | 'details_done' | 'reminder'
  | 'agreed_ack' | 'deposit' | 'final_stands' | 'not_agreed' | 'parked' | 'passed_on' | 'signed' | 'refinal' | 'contract_differs' | 'misaddressed' | 'product_problem'
  | 'amend_firm' | 'not_approved' | 'wait_approval' | 'wait_payment' | 'wait_brief' | 'wait_contract' | 'wait_product' | 'paused' | 'limit_stands' | 'yes_check' | 'next_enquiry' | 'nothing_booked' | 'cancel_check' | 'reinstated' | 'resumed' | 'frustrated' | 'no_worries' | 'pending' | 'delivered' | 'payment_check' | 'what_if' | 'no_change' | 'part_product' | 'what_change' | 'no_equity' | 'equity_only' | 'flat_fee' | 'option_noted' | 'pay_stands' | 'pay_noted' | 'not_yet_agreed' | 'again_later' | 'price_ask' | 'usd_only' | 'farewell' | 'misquote' | 'our_price' | 'next_campaign' | 'terms_stand' | 'payment_terms' | 'part_paid' | 'not_shipped' | 'deposit_due' | 'good_news' | 'approved_part' | 'signed_unseen' | 'net_stands' | 'product_only' | 'condition' | 'fee_stands' | 'refund_ask' | 'fallback_kept'

/** What we need from the brand to write the agreement. */
export const REQUIRED_DETAILS: (keyof Details)[] = ['legalName', 'signerName', 'signerEmail']

export interface Decision {
  action: Action
  options: Option[]
  final: boolean
  clarify: Unresolved[]
  /** The options are our own suggestion: the brand named nothing to price after being asked. */
  suggested?: boolean
  /** A counter that repeats the options already on the table, price for price. */
  unchanged?: boolean
  /** Limits applied to what the brand asked for. */
  changes: Change[]
  ask: number | null
  rateQuote: { perVideo: number, perLive: number } | null
  reasons: string[]
  notes: Note[]
  /** Details to ask the brand for. */
  asks: (keyof Details)[]
  /** Things that happened, for the host application (contract received, product shipped, ...). */
  events: string[]
  /** Things only the creator can decide. */
  escalate: string[]
  /** This turn is about changing terms that were already agreed. */
  amendment: boolean
  /** An amendment that adds to the agreed deal: what it costs on top of the agreed fee. */
  addOn?: { extra: number, agreed: number }
  /** a change priced for information only; nothing agreed moves */
  whatIf?: Option
  /** Payments reported so far against the fee, for replies that state them. */
  money?: { paid: number, fee: number, due: number, dep: number, netDays: number }
  /** What this email said that the reply should acknowledge: a budget, a currency other than dollars, content already live. */
  heard?: { language?: 'de' | 'es' | 'fr' | 'it' | 'pt' | 'nl', annoyed?: 'repeat' | 'correction', offer?: number, dates?: string[], datesNew?: boolean, fx?: { amount: number, usd: number }, budget?: number, currency?: string, live?: boolean, spread?: number, spreadNew?: boolean, spreadOver?: number }
  /** Our own last figure, when the brand's yes quotes one that looks like a slip of it (two digits swapped). */
  slip?: number
  /** The fee the brand's yes named, when it is higher than the one we offered and agreed. */
  over?: number
}

const MATERIAL = new Set<Unresolved['key']>(['videos', 'liveStreams', 'totalFee', 'feeBasis', 'option', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'commissionPct'])
const MAX_CLARIFICATIONS = 2
const MAX_CONFIRMATIONS = 3
const MAX_UNKNOWN = 2
const MAX_AMENDMENTS = 2
const MAX_DETAIL_ASKS = 3
const MAX_FINAL_HOLDS = 2

/** A later, shorter mention ("signed by Priya") does not replace a fuller value already on file ("Priya Raman"). */
function mergeDetails(have: Details, got: Details): void {
  for (const k of Object.keys(got) as (keyof Details)[]) {
    const now = got[k]!, was = have[k]
    if (was && was.length > now.length && was.toLowerCase().includes(now.toLowerCase())) continue
    have[k] = now
  }
}

type Result = { decision: Decision, deal: Deal }

export function decide(dealIn: Deal, reading: Reading, policy: Policy): { decision: Decision, deal: Deal } {
  const deal = structuredClone(dealIn)
  const S = policy.strategy
  const out = (action: Action, extra: Partial<Decision> = {}): { decision: Decision, deal: Deal } => {
    const decision: Decision = { action, options: [], final: false, clarify: [], changes: [], ask: null, rateQuote: null, reasons: [], notes: [], asks: [], events: [], escalate: [], amendment: deal.amendFloor !== null, ...extra }
    // A change to agreed terms that goes nowhere leaves the original agreement in place.
    const settled = () => (deal.closing?.contentApproved && deal.closing.paid ? 'complete' : 'agreed') as Deal['status']
    if (deal.amendFloor !== null && deal.agreed && ['escalated', 'declined', 'lost'].includes(deal.status)) {
      deal.status = settled()
      deal.amendFloor = null
      deal.lastProposal = [deal.agreed]
      if (action === 'DECLINE' || action === 'CLOSE') {
        decision.action = 'FOLLOWUP'
        decision.notes = ['original_stands']
        decision.options = [deal.agreed]
      }
    }
    if (decision.amendment && action === 'COUNTER' && decision.options.length === 1 && deal.agreed && decision.options[0]!.terms.totalFee > deal.agreed.terms.totalFee) {
      decision.addOn = { extra: decision.options[0]!.terms.totalFee - deal.agreed.terms.totalFee, agreed: deal.agreed.terms.totalFee }
    }
    if (action === 'ACCEPT' && deal.agreed) {
      const amended = deal.amendFloor !== null
      deal.amendFloor = null
      deal.closing ??= newClosing()
      // the "change" lands exactly on what was already agreed: nothing changed, and we say so
      const same = amended && !!dealIn.agreed && !!decision.options[0] && JSON.stringify(dealIn.agreed.terms) === JSON.stringify(decision.options[0].terms) && JSON.stringify(dealIn.agreed.terms) === JSON.stringify(deal.agreed.terms)
      if (same) {
        deal.status = settled()
        deal.lastProposal = [deal.agreed]
        decision.action = 'FOLLOWUP'
        decision.notes = ['original_stands']
        decision.options = [deal.agreed]
      } else if (amended) {
        deal.status = settled()
        decision.events.push('amendment_agreed')
        if (deal.closing.contractSigned || deal.closing.contractSent) decision.escalate.push('Agreed terms were changed after the contract went out: the contract needs an addendum.')
      } else {
        decision.events.push('deal_agreed')
        const missing = REQUIRED_DETAILS.filter(k => !deal.details[k])
        if (missing.length) { decision.asks = missing; deal.closing.asked++ }
      }
    }
    deal.log.push(`${decision.action}${decision.reasons.length ? ': ' + decision.reasons.join(', ') : ''}`)
    return { decision, deal }
  }
  const hold = (why: string) => out('HOLD', { reasons: [why], escalate: [why] })

  // a repeat booking under discussion: "what would TWO more videos cost?" is a count for the new deal
  if (deal.past && deal.status === 'open' && !reading.terms.videos) {
    const m = reading.unresolved.find(u => u.key === 'videos' && u.kind === 'ambiguous' && u.candidates.length === 1 && /\b(?:more|new|additional|further)\b/i.test(u.evidence))
    if (m) {
      reading.terms.videos = { value: m.candidates[0]!, evidence: m.evidence, basis: 'explicit' }
      reading.unresolved = reading.unresolved.filter(u => u !== m)
    }
  }
  // a repeat booking that the brand sets aside: the finished deal it grew out of is the deal again
  const untouched = !deal.closing || !(deal.closing.contractSigned || deal.closing.productShipped || deal.closing.paid || deal.closing.depositPaid || deal.closing.contentApproved || deal.closing.paidSoFar)
  if (deal.past && (deal.status === 'open' || deal.status === 'agreed') && untouched && (reading.parks || reading.notAgreed) && reading.intent !== 'accept') {
    const wasAgreed = deal.status === 'agreed'
    Object.assign(deal, { status: 'complete', agreed: deal.past.agreed, closing: deal.past.closing, past: null, lastProposal: null, lastAsk: null, round: 0, finalSent: false, confirmCount: 0, clarifyCount: 0 })
    deal.position = { ...deal.agreed!.terms }
    deal.turns++
    deal.log.push('repeat booking set aside: back to the finished deal')
    return out('FOLLOWUP', { notes: ['parked'], events: wasAgreed ? ['agreement_withdrawn'] : [], escalate: wasAgreed ? ['The brand says it had not agreed to a second deal. It is withdrawn; any draft agreement for it should not be sent.'] : [] })
  }
  const fresh = dealIn.turns === 0 && !dealIn.lastProposal
  deal.nudges = 0
  if (deal.status === 'cancelled' && deal.agreed && deal.closing && reading.retractsCancel && deal.log.at(-1) !== 'cancellation closed') {
    // the brand takes its cancellation back: the agreed deal is the deal again, and the creator is told
    deal.status = 'agreed'
    deal.log.push('cancellation withdrawn by the brand: deal reinstated')
  }
  const running = deal.status === 'agreed' || deal.status === 'complete'
  const sig = new Set<Signal>(reading.signals)
  const sure = reading.categoryConfidence === 'high'
  deal.turns++

  // ── what kind of message is this? Only a deal message is ever negotiated with. ──
  if (deal.status === 'spam') return out('WAIT', { reasons: ['deal is spam'] })
  // the first email is still with the creator: whatever follows it waits as well, so nobody is answered before they have looked
  if (dealIn.heldFirst && reading.category !== 'auto') return hold('an earlier email in this thread is still waiting for you')
  if (reading.category === 'scam' || reading.scam.length) {
    const why = reading.scam.length ? reading.scam : reading.categoryReasons
    // a thread we are already in is closed as fraud only when a second reader agrees; the rules alone hold it
    if (sure && !running && (fresh || reading.verified)) {
      deal.status = 'spam'
      return out('IGNORE', { reasons: why.map(s => `scam: ${s}`), escalate: fresh ? [] : ['A message in a running thread was fraud; the thread is closed.'] })
    }
    return hold(`possible fraud, not answered (${why.join('; ')})`)
  }
  if (reading.category === 'auto') {
    if (reading.categoryReasons.some(r => r.includes('bounce'))) return hold('our last email could not be delivered')
    return out('WAIT', { reasons: ['automatic reply'] })
  }
  if (reading.category === 'spam') {
    if (fresh && sure) {
      deal.status = 'spam'
      return out('IGNORE', { reasons: ['bulk or sales mail'] })
    }
    if (fresh) deal.heldFirst = true
    return hold('looks like bulk or sales mail, not answered')
  }
  if (reading.category === 'other') { if (fresh) deal.heldFirst = true; return hold('not about a brand deal') }
  if (fresh && !sure && reading.categoryReasons.some(r => /^(?:scam|spam|other): /.test(r))) { deal.heldFirst = true; return hold('not sure this is a real deal') }
  if (deal.status === 'cancelled') return hold('message on a cancelled deal')

  // before agreement a new number is just a counter-offer, so a disputed "change of terms" means nothing there
  // "we're out." before anything is agreed is a plain no, whatever the second reader makes of it
  const contested = reading.contested.filter(k => (k !== 'change_terms' || (running && !(deal.status === 'complete' && reading.newWork))) && !(k === 'cancel' && !running && reading.intent === 'reject')
    // "budget got cut, we can only do 2 videos for $1500" before agreement states a new offer; it ends nothing
    && !(k === 'cancel' && !running && !!reading.terms.videos && (!!reading.terms.totalFee || !!reading.feePerVideo)))
  // "Marco, can you check the PO?": written to someone else and sent to us by mistake. Nothing in it is acted on.
  if (reading.misaddressed && reading.category === 'deal' && !fresh) return out(running ? 'FOLLOWUP' : 'REPLY', { notes: ['misaddressed'], options: running ? [] : (deal.lastProposal ?? []), reasons: ['addressed to someone else'] })
  if (contested.length) {
    const why = `may be ending or changing the deal (${contested.join(', ')}); the two readers disagree`
    // on a running deal the brand hears that a person is looking at it; nothing in that line commits to anything
    return out('HOLD', { reasons: [why], escalate: [why], notes: running ? ['checking'] : [] })
  }
  mergeDetails(deal.details, reading.provides)
  if (sig.has('unsubscribe')) {
    if (running) return hold('the brand asked not to be contacted, on an agreed deal')
    deal.status = 'lost'
    return out('WAIT', { reasons: ['asked not to be contacted'], events: ['do_not_contact'] })
  }
  // abuse is never answered; someone who is only exasperated in a negotiation still gets a reply
  const frustrated = sig.has('hostile') && reading.rude && !running && !sig.has('cancel')
  if (sig.has('hostile') && !frustrated) {
    if (sig.has('cancel') && !running) deal.status = 'lost'
    return hold('hostile message, not answered')
  }
  if (reading.dispute && running) return hold('the brand alleges a breach or threatens legal steps')
  if (sig.has('non_english') && !reading.verified) {
    // one reader alone is not trusted with another language
    if (deal.englishAsked) return hold('message is not in English')
    deal.englishAsked = true
    return out('REPLY', { notes: ['english'] })
  }

  // "I'm sure we said $1,800, not $2,000" disputes what was agreed; it does not say nothing was agreed
  const misstated = !!deal.agreed && TERM_KEYS.some(k => reading.terms[k] !== undefined && reading.terms[k]!.value !== deal.agreed!.terms[k])
  if (deal.status === 'agreed' && deal.agreed && deal.amendFloor === null && reading.notAgreed && !misstated && !reading.disputesFigure && reading.intent !== 'accept'
    && deal.closing && !deal.closing.contractSigned && !deal.closing.productShipped && !deal.closing.paid && !deal.closing.depositPaid && !deal.closing.contentApproved) {
    // We recorded a yes the brand says it did not give. Nothing has happened on the deal yet, so it goes back
    // to being an offer on the table, and the creator is told.
    const offer = deal.agreed
    deal.status = 'open'
    deal.agreed = null
    deal.closing = null
    deal.lastProposal = [offer]
    deal.confirmCount = 0
    deal.log.push('agreement withdrawn: the brand says it has not agreed yet')
    return out('REPLY', { options: [offer], notes: ['not_agreed'], events: ['agreement_withdrawn'], escalate: ['The brand says it had not agreed yet. The deal is back to an open offer; any draft agreement should not be sent.'] })
  }
  if (running && deal.amendFloor !== null && deal.agreed && !sig.has('change_terms')) {
    // "Approved!" about the video is not a yes to a pending change of terms. Once the brand is back to
    // contract, product, content or payment without restating terms, the pending change lapses and the
    // original agreement stands.
    const moved = (['content_approved', 'revision_request', 'payment_sent', 'product_shipped', 'brief_sent', 'contract_sent', 'contract_signed'] as const).some(k => sig.has(k))
    const statesTerms = Object.keys(reading.terms).length > 0 || reading.feePerVideo !== null || reading.budgetMax !== null
    const named = reading.acceptedOption !== null && reading.acceptedOption !== 'ANY'
    if (moved && !statesTerms && !named) {
      deal.amendFloor = null
      deal.lastProposal = [deal.agreed]
      deal.log.push('pending change lapsed, original terms stand')
    }
  }
  // "That won't work for us" to a priced change, with nothing put in its place: the change is off and the agreement
  // stands as it was. It is not a cancellation of the deal, and it is not left unanswered.
  if (running && deal.amendFloor !== null && deal.agreed && !sig.has('change_terms') && (reading.pushback || reading.priceObjection) && !sig.has('cancel')
    && Object.keys(reading.terms).length === 0 && reading.feePerVideo === null && reading.budgetMax === null && !reading.unresolved.length && !reading.questions.length) {
    deal.position = { ...deal.agreed.terms }
    deal.amendFloor = null
    deal.lastProposal = [deal.agreed]
    deal.finalSent = false
    return out('FOLLOWUP', { notes: ['original_stands'], options: [deal.agreed] })
  }
  if (running) {
    // while a change to agreed terms is being priced, only messages about terms go to the pricing logic
    const aboutTerms = Object.keys(reading.terms).length > 0 || reading.feePerVideo !== null || reading.budgetMax !== null || reading.acceptedOption !== null
      || reading.unresolved.length > 0 || reading.intent === 'reject' || reading.intent === 'accept'
    if (deal.amendFloor === null || !aboutTerms || sig.has('change_terms')) {
      const done = after(deal, dealIn, reading, policy, sig, out, hold)
      if (done) return done
    }
  }
  const blocked = policy.limits.blockedCategories.includes(deal.category)
    || (deal.brandName !== null && policy.limits.blockedBrands.some(b => b.toLowerCase() === deal.brandName!.toLowerCase()))
  if (blocked) {
    deal.status = 'declined'
    return out('DECLINE', { reasons: ['blocked brand or category'] })
  }
  if (deal.status === 'lost' || deal.status === 'declined') {
    // a closed negotiation reopens only when the brand comes back with something concrete
    const concrete = Object.keys(reading.terms).length > 0 || reading.feePerVideo !== null || reading.budgetMax !== null || reading.acceptedOption !== null
    if (!concrete || reading.intent === 'reject' || sig.has('cancel')) return out('WAIT', { reasons: [`deal is ${deal.status}`] })
    deal.log.push(`reopened from ${deal.status}`)
    deal.status = 'open'
  }
  if ((reading.intent === 'reject' && !sig.has('handoff') && !sig.has('stall')) || sig.has('cancel')) {
    deal.status = 'lost'
    return out('CLOSE', { reasons: ['brand withdrew'] })
  }

  // ── what is the brand's position now? ──
  const stated: Partial<Terms> = {}
  for (const k of TERM_KEYS) if (reading.terms[k]) stated[k] = reading.terms[k]!.value
  // "ok 90 days is fine" names no term: when exactly one length is under discussion, it is that one
  if (reading.bareDuration && deal.lastProposal && !deal.agreed) {
    const onTable = (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const).filter(k => stated[k] === undefined && deal.lastProposal!.some(o => o.terms[k] > 0))
    // with two lengths on the table, the one that is not already that long is the one meant; two such is not a yes
    const lengths = onTable.filter(k => !deal.lastProposal!.some(o => o.terms[k] === reading.bareDuration))
    if (lengths.length > 1) { reading.acceptedOption = null; reading.affirms = false }
    if (lengths.length === 1) {
      stated[lengths[0]!] = reading.bareDuration
      if (reading.acceptedOption === 'ANY') reading.acceptedOption = null
    }
  }
  const proposal = deal.lastProposal
  // "we'd like to license one of your existing videos for our ads": there is no new work to price, and what a
  // finished video is worth to license is the creator's to say
  if (reading.existingContent && !deal.agreed && !proposal) {
    deal.status = 'escalated'
    return out('ESCALATE', { reasons: ['a licence is asked for content that already exists'], escalate: ['The brand wants to license a video that already exists rather than book a new one. That price is yours to set.'] })
  }
  // "I can go to $3,400 for C": a figure put against one of our options is an offer for that package
  if (reading.prefersOption && proposal && proposal.length > 1 && stated.totalFee !== undefined && !reading.acceptedOption && !deal.agreed) {
    const o = proposal.find(p => p.label === reading.prefersOption)
    if (o) for (const k of ['videos', 'liveStreams', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const) if (stated[k] === undefined) stated[k] = o.terms[k]
  }
  const clarify = reading.unresolved.filter(u => MATERIAL.has(u.key))
    // "2 videos + whitelisting at 2,000": an add-on named again without its length keeps the length already on the table
    .filter(u => !(u.kind === 'missing' && !deal.agreed && (u.key === 'usageRightsDays' || u.key === 'sparkAdsDays' || u.key === 'exclusivityDays')
      && ((deal.position[u.key] ?? 0) > 0 || (deal.position[u.key] === null && !!proposal?.some(o => o.terms[u.key as 'usageRightsDays' | 'sparkAdsDays' | 'exclusivityDays'] > 0)))))
  // "what about 2 videos for $2,000?" after they offered $2,400 for three: read per video it would be more than
  // they have ever offered and more than we ask, so it is the total
  if (!deal.agreed && deal.status === 'open' && stated.totalFee === undefined && !reading.feePerVideo) {
    const i = clarify.findIndex(u => u.key === 'feeBasis' && u.candidates.length === 2)
    const theirs = Math.max(deal.position.totalFee ?? 0, deal.budgetMax ?? 0)
    const ours = Math.max(0, ...(proposal ?? []).map(o => o.terms.totalFee))
    if (i >= 0) {
      const lo = Math.min(...clarify[i]!.candidates), hi = Math.max(...clarify[i]!.candidates)
      if ((theirs > 0 && hi > theirs * 1.2 && lo <= theirs * 1.2) || (ours > 0 && hi > ours * 1.15 && lo <= ours)) {
        stated.totalFee = lo
        clarify.splice(i, 1)
      }
    }
  }
  const pending = deal.pendingClarify ?? null
  deal.pendingClarify = null
  // "thanks, will get back to you" answers nothing: a question about a figure waits for their next real message
  if (pending?.some(u => u.stray) && !reading.questions.length && Object.keys(stated).length === 0 && (sig.has('stall') || sig.has('thanks')) && !reading.acceptedOption && !reading.affirms) deal.pendingClarify = pending
  // "split the difference?": the midpoint between our price and their last figure is their offer
  if (reading.splitDifference && proposal && deal.position.totalFee !== null && stated.totalFee === undefined && !reading.feePerVideo && !reading.acceptedOption
    && proposal[0]!.terms.totalFee > deal.position.totalFee) {
    stated.totalFee = Math.round((proposal[0]!.terms.totalFee + deal.position.totalFee) / 10) * 5
  }

  // We asked "per video or in total?" and the reply says nothing about money. Ask once more;
  // after that the lower reading is taken as their total and put to them to confirm.
  const feeAsk = pending?.find(u => u.key === 'feeBasis' && u.candidates.length >= 2)
  if (feeAsk && deal.status === 'open' && !deal.agreed && stated.totalFee === undefined && !reading.feePerVideo && !reading.budgetMax && !reading.acceptedOption
    && !clarify.some(u => u.key === 'feeBasis' || u.key === 'totalFee')) {
    // "thanks, will come back to you" answers nothing: the question waits for their next real message
    if (!reading.questions.length && (sig.has('stall') || sig.has('thanks') || (reading.gratitude && Object.keys(stated).length === 0))) deal.pendingClarify = pending
    else if (!deal.feeBasisReasked) {
      deal.feeBasisReasked = true
      clarify.push({ key: 'feeBasis', kind: 'ambiguous', candidates: feeAsk.candidates, evidence: '' })
    // a figure asked about for three videos is not their offer for two
    } else if (stated.videos === undefined || stated.videos === deal.position.videos) stated.totalFee = Math.min(...feeAsk.candidates)
  }

  // We asked "per video or in total?" and the reply is a new figure with the same doubt ("k fine 1100 then").
  // Asking the same thing twice gets nowhere: the lower reading is taken as their total and put to them to confirm.
  const again = clarify.findIndex(u => u.key === 'feeBasis' && u.candidates.length >= 2 && u.evidence !== '' && !feeAsk?.candidates.includes(u.candidates[0]!))
  if (feeAsk && again >= 0 && deal.status === 'open' && !deal.agreed && stated.totalFee === undefined && !reading.feePerVideo && !reading.budgetMax && clarify.length === 1) {
    stated.totalFee = Math.min(...clarify[again]!.candidates)
    clarify.splice(again, 1)
  }

  let picked: Option | null = null
  if (reading.acceptedOption && proposal) {
    picked = proposal.find(o => o.label === reading.acceptedOption) ?? (proposal.length === 1 ? proposal[0]! : null)
    // "What if we do 30 days of ads?" - priced as option A next to a cheaper one of ours - "Deal. Let's go with that.": the yes is to what they asked for
    if (!picked && reading.acceptedOption === 'ANY' && proposal.length > 1 && !!deal.askedFor && deal.askedFor === packageKey(proposal[0]!.terms) && !reading.questions.length && !clarify.length) picked = proposal[0]!
    if (!picked && !clarify.some(u => u.key === 'option')) clarify.push({ key: 'option', kind: 'ambiguous', candidates: [], evidence: '' })
  }

  // "Yes, agreed: 1 video, $575, 50% upfront": a yes that repeats our own terms back is a yes to that option
  if (!picked && reading.affirms && proposal && Object.keys(stated).length > 0 && !reading.budgetMax && !clarify.length) {
    const same = proposal.filter(o => TERM_KEYS.every(k => stated[k] === undefined || stated[k] === o.terms[k])
      && (!reading.feePerVideo || reading.feePerVideo.value * o.terms.videos === o.terms.totalFee))
    if (same.length === 1 && (stated.totalFee !== undefined || proposal.length === 1)) picked = same[0]!
  }

  // a yes to terms we have just restated, quoting a higher figure than ours: the yes stands, at our figure
  // the same holds for our final offer when their figure is a little above it: it is not turned away as too low ("let's lock it in. $1,200 for the two right?" against $1,100)
  if (!picked && reading.affirms && proposal?.length === 1 && !reading.budgetMax && !clarify.length && !reading.feePerVideo
    && stated.totalFee != null && stated.totalFee > proposal[0]!.terms.totalFee
    && (proposal[0]!.kind === 'confirm' || (deal.finalSent && stated.totalFee <= proposal[0]!.terms.totalFee * 1.25 && !reading.pending && !reading.notAgreed && !reading.hypothetical && reading.intent !== 'reject'))
    && TERM_KEYS.every(k => k === 'totalFee' || stated[k] === undefined || stated[k] === proposal[0]!.terms[k])) {
    // unless they are correcting a slip back to the figure we offered: then that figure is the deal
    const fee = stated.totalFee === deal.confirmOver ? deal.confirmOver! : proposal[0]!.terms.totalFee
    const terms = { ...proposal[0]!.terms, totalFee: fee }
    picked = fee === proposal[0]!.terms.totalFee ? proposal[0]! : { ...proposal[0]!, terms, cost: cost(terms, policy), ratio: ratio(terms, policy, deal.category) }
    delete stated.totalFee
  }

  let base: Terms = deal.position
  if (picked) base = { ...picked.terms }
  else if (proposal) {
    // they are answering our proposal: anything they have never spoken to stands as we proposed it
    const ours = proposal[0]!.terms
    base = { ...deal.position }
    for (const k of TERM_KEYS) if (k !== 'totalFee' && base[k] === null) base[k] = ours[k]
  }
  const feeStated = stated.totalFee !== undefined || reading.feePerVideo !== null
  const deliverablesChanged = (stated.videos !== undefined && stated.videos !== base.videos)
    || (stated.liveStreams !== undefined && stated.liveStreams !== base.liveStreams)
  const offered = mergeTerms(base, stated)
  if (reading.feePerVideo && stated.totalFee === undefined && offered.videos) offered.totalFee = reading.feePerVideo.value * offered.videos
  // a fee quoted for a different number of deliverables no longer applies
  // "what if we drop the ads and just do the 2 videos?": a figure they named for more than this is not their offer for less
  const addonsCut = (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const).some(k => stated[k] !== undefined && base[k] !== null && stated[k]! < base[k]!)
  if ((deliverablesChanged || addonsCut) && !feeStated) offered.totalFee = null
  deal.position = offered
  if (reading.noCommission && stated.commissionPct === undefined) deal.noCommission = true
  if (reading.budgetMax) deal.budgetMax = reading.budgetMax.value
  // we greet whoever signed the last email: a colleague who takes the thread over is addressed by name
  if (reading.contactName && (!deal.contactName || !sig.has('handoff'))) deal.contactName = reading.contactName

  const anythingStated = Object.keys(stated).length > 0 || feeStated || reading.budgetMax !== null

  // packages the brand set out itself, each to be priced
  if (reading.packages && reading.packages.length >= 2 && !picked && !feeStated && !reading.budgetMax && deal.status === 'open' && deal.amendFloor === null) {
    const variants = reading.packages.map(p => resolve({ ...offered, totalFee: null, videos: p.videos ?? offered.videos, liveStreams: p.liveStreams ?? 0, usageRightsDays: p.usageRightsDays ?? 0, sparkAdsDays: p.sparkAdsDays ?? 0, exclusivityDays: p.exclusivityDays ?? 0 }, policy))
    if (variants.every(t => t && clamp(t, policy).changes.length === 0)) {
      const ask = deal.lastAsk ?? nextAsk(null, deal.round, 0, policy)
      const options = variants.map((t, i) => { const o = priceOption('full', t!, ask, policy, deal.category); o.label = 'ABCD'[i]!; return o })
      const quoted = deal.quoted ??= {}
      for (const o of options) {
        const key = packageKey(o.terms)
        if (quoted[key] !== undefined && o.terms.totalFee > quoted[key]!) { o.terms = { ...o.terms, totalFee: quoted[key]! }; o.cost = cost(o.terms, policy); o.ratio = ratio(o.terms, policy, deal.category) }
        quoted[key] = Math.min(quoted[key] ?? Infinity, o.terms.totalFee)
      }
      deal.position = { ...offered, totalFee: null, videos: null, liveStreams: null, usageRightsDays: null, sparkAdsDays: null, exclusivityDays: null }
      deal.clarifyCount = 0
      deal.confirmCount = 0
      deal.round++
      deal.lastAsk = ask
      deal.lastProposal = options
      return out('COUNTER', { options, ask, notes: sig.has('call_request') ? ['call'] : [], reasons: ['the brand set out packages: each priced'] })
    }
  }

  // "If we changed to 3 videos instead of 2, how does the price change?": priced beside the current request, which stays
  if (reading.whatIf && !picked && !feeStated && !reading.budgetMax && !clarify.length && deal.status === 'open' && deal.amendFloor === null && offered.videos) {
    const wi = reading.whatIf
    const variants = [resolve({ ...offered, totalFee: null }, policy), resolve({ ...offered, totalFee: null, ...(wi.videos ? { videos: wi.videos } : {}), ...(wi.turnaroundDays ? { turnaroundDays: wi.turnaroundDays } : {}) }, policy)]
    if (variants.every(t => t && clamp(t, policy).changes.length === 0)) {
      const ask = deal.lastAsk ?? nextAsk(null, deal.round, 0, policy)
      const options = variants.map((t, i) => { const o = priceOption('full', t!, ask, policy, deal.category); o.label = 'AB'[i]!; return o })
      const quoted = deal.quoted ??= {}
      for (const o of options) {
        const key = packageKey(o.terms)
        if (quoted[key] !== undefined && o.terms.totalFee > quoted[key]!) { o.terms = { ...o.terms, totalFee: quoted[key]! }; o.cost = cost(o.terms, policy); o.ratio = ratio(o.terms, policy, deal.category) }
        quoted[key] = Math.min(quoted[key] ?? Infinity, o.terms.totalFee)
      }
      deal.clarifyCount = 0
      deal.confirmCount = 0
      deal.lastAsk = ask
      deal.lastProposal = options
      return out('COUNTER', { options, ask, notes: [], reasons: ['a what-if priced beside the current request'] })
    }
  }

  // "What would 2 videos cost, and 4?": they want both priced, so both are priced, side by side.
  const eitherOr = clarify.length === 1 && clarify[0]!.key === 'videos' && /\beither\b[^.!?\n]{0,80}\bor\b/i.test(clarify[0]!.evidence)
  if (clarify.length && clarify.length <= 2 && reading.wantsOptions && !picked && (!feeStated || eitherOr) && !reading.budgetMax && deal.status === 'open' && deal.amendFloor === null
    && clarify.every(u => (u.key === 'videos' || u.key === 'usageRightsDays') && (u.kind !== 'range' || u.key === 'videos') && u.candidates.length === 2) && new Set(clarify.map(u => u.key)).size === clarify.length) {
    const v = clarify.find(u => u.key === 'videos')?.candidates
    const u2 = clarify.find(u => u.key === 'usageRightsDays')?.candidates
    // "2 or 4 videos, each with and without 60 days of usage" is four packages; anything else here is two
    const wk = (['usageRightsDays', 'exclusivityDays', 'sparkAdsDays'] as const).find(k => ((offered as Record<string, number | null | undefined>)[k] ?? 0) > 0)
    const both = !!v && !u2 && reading.withAndWithout && !!wk
    const combos: [number | null, number | null][] = both
      ? v!.flatMap(n => [[n, 0], [n, 1]] as [number, number | null][])
      : [0, 1].map(i => [v ? v[i]! : offered.videos, u2 ? u2[i]! : offered.usageRightsDays])
    const variants = combos.map(([n, days]) => resolve(both ? { ...offered, totalFee: null, videos: n, [wk!]: days ? (offered as Record<string, number | null | undefined>)[wk!] : 0 } : { ...offered, totalFee: null, videos: n, usageRightsDays: days }, policy))
    if (variants.every(t => t && clamp(t, policy).changes.length === 0)) {
      const ask = deal.lastAsk ?? nextAsk(null, deal.round, 0, policy)
      const options = variants.map((t, i) => { const o = priceOption('full', t!, ask, policy, deal.category); o.label = 'ABCD'[i]!; return o })
      const quoted = deal.quoted ??= {}
      for (const o of options) {
        const key = packageKey(o.terms)
        if (quoted[key] !== undefined && o.terms.totalFee > quoted[key]!) { o.terms = { ...o.terms, totalFee: quoted[key]! }; o.cost = cost(o.terms, policy); o.ratio = ratio(o.terms, policy, deal.category) }
        quoted[key] = Math.min(quoted[key] ?? Infinity, o.terms.totalFee)
      }
      deal.position = { ...offered, totalFee: null, videos: v ? null : offered.videos, usageRightsDays: u2 ? null : offered.usageRightsDays, ...(both ? { [wk!]: null } : {}) }
      deal.clarifyCount = 0
      deal.confirmCount = 0
      deal.round++
      deal.lastAsk = ask
      deal.lastProposal = options
      return out('COUNTER', { options, ask, notes: sig.has('call_request') ? ['call'] : [], reasons: ['several packages asked for: each priced'] })
    }
  }

  // our own suggestion is on the table and the reply is still loose ("some vids and maybe stuff for ads"):
  // the suggestion is the answer to "how many?", so it is put again rather than the question
  if (clarify.length && proposal && !picked && !feeStated && deal.suggestedKey === proposal.map(o => packageKey(o.terms) + '=' + o.terms.totalFee).join('|')
    && clarify.every(u => u.candidates.length === 0 && (u.kind === 'ambiguous' || u.kind === 'missing'))) {
    return out('REPLY', { options: proposal, notes: ['nudge'], reasons: ['still loose after our suggestion: the suggestion restated'] })
  }
  if (clarify.length) {
    if (deal.clarifyCount >= MAX_CLARIFICATIONS) {
      deal.status = 'escalated'
      return out('ESCALATE', { clarify, reasons: ['still unclear after asking twice'] })
    }
    deal.clarifyCount++
    deal.pendingClarify = clarify.map(u => ({ key: u.key, candidates: u.candidates, ...(u.stray ? { stray: true } : {}) }))
    return out('CLARIFY', { clarify, reasons: clarify.map(u => `${u.key} ${u.kind}`) })
  }
  // a message that reads cleanly ends any earlier confusion
  if (anythingStated) {
    deal.clarifyCount = 0
    if (deal.status === 'escalated') deal.status = 'open'
  }

  // Signing details sent in answer to "reply to confirm and I will send the agreement" are the confirmation.
  if (!picked && proposal?.length === 1 && !clarify.length && TERM_KEYS.every(k => stated[k] === undefined || stated[k] === proposal[0]!.terms[k]) && (!feeStated || (reading.feePerVideo === null && stated.totalFee === proposal[0]!.terms.totalFee && !/\?/.test(reading.terms.totalFee?.evidence ?? ''))) && !reading.budgetMax
    && reading.provides.legalName && reading.provides.signerName && !reading.pending && !reading.notAgreed
    && reading.intent !== 'reject' && !sig.has('stall')) picked = proposal[0]!

  // "Leave exclusivity out then. We're agreed on the rest.": a yes to our offer minus an add-on, when we have
  // already put a price in writing for exactly that smaller package. That price is the deal.
  const trimmed = picked ?? (proposal?.length === 1 ? proposal[0]! : null)
  if (trimmed && !clarify.length && reading.affirms && !feeStated && deal.amendFloor === null && !deliverablesChanged
    && !reading.pending && !reading.notAgreed && reading.intent !== 'reject' && !sig.has('stall') && !reading.hypothetical) {
    const base = trimmed.terms
    const addOns = ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const
    // only an unmistakable removal closes a deal: "leave X out", "take X off", "drop X", "we do not need X"
    const REMOVAL = /(?<!\b(?:don'?t|do not|not|never|rather not|wouldn'?t|won'?t|can'?t|cannot)\s)\b(?:leav(?:e|ing)\b[^.!?]{0,40}\bout|tak(?:e|ing)\b[^.!?]{0,40}\b(?:off|out)|drop(?:ping)?|remov\w+|skip(?:ping)?|do(?:ing)? without|(?:don'?t|do not|won'?t|will not) need|no need for|not needed|scrap|forget (?:about )?the)\b/i
    const dropped = addOns.filter(k => stated[k] === 0 && base[k] > 0 && REMOVAL.test(reading.terms[k]?.evidence ?? ''))
    const others = TERM_KEYS.filter(k => stated[k] !== undefined && stated[k] !== base[k] && !dropped.includes(k as typeof addOns[number]))
    if (dropped.length && !others.length) {
      const terms = { ...base, ...Object.fromEntries(dropped.map(k => [k, 0])) } as typeof base
      const was = deal.quoted?.[packageKey(terms)]
      if (was !== undefined && was < base.totalFee) {
        terms.totalFee = was
        picked = { ...trimmed, terms, cost: cost(terms, policy), ratio: ratio(terms, policy, deal.category) }
      }
    }
  }

  // "Fine, 60 days then at your price": a yes to an offer with an add-on set back to a length we have already priced
  // in writing. That price is the deal.
  if (!picked && proposal && !clarify.length && reading.affirms && !feeStated && deal.amendFloor === null && !deliverablesChanged && !deal.agreed
    && !reading.pending && !reading.notAgreed && reading.intent !== 'reject' && !sig.has('stall') && !reading.hypothetical && !reading.conditionalYes) {
    const addOns = ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const
    const named = addOns.filter(k => stated[k] !== undefined && stated[k]! > 0)
    const rest = TERM_KEYS.filter(k => stated[k] !== undefined && !(named as readonly string[]).includes(k))
    if (named.length) {
      const hits: Option[] = []
      for (const o of proposal) {
        if (!named.every(k => o.terms[k] > 0) || !named.some(k => o.terms[k] !== stated[k]) || rest.some(k => stated[k] !== o.terms[k])) continue
        const terms = { ...o.terms, ...Object.fromEntries(named.map(k => [k, stated[k]])) } as typeof o.terms
        const was = deal.quoted?.[packageKey(terms)]
        if (was === undefined) continue
        terms.totalFee = was
        hits.push({ ...o, terms, cost: cost(terms, policy), ratio: ratio(terms, policy, deal.category) })
      }
      if (hits.length === 1) picked = hits[0]!
    }
  }

  // "Let's do 3. I need to get sign-off first": a yes that still waits on someone else is not a yes yet
  if (picked && reading.pending && !deal.agreed) picked = null
  // ── a clean yes to one of our options ──
  if (picked && !deliverablesChanged && TERM_KEYS.every(k => stated[k] === undefined || stated[k] === picked!.terms[k])
    && (!reading.feePerVideo || reading.feePerVideo.value * picked.terms.videos === picked.terms.totalFee)) {
    if (deal.agreed && deal.amendFloor !== null) deal.history.push(deal.agreed)
    deal.status = 'agreed'
    deal.agreed = picked
    // a yes that names a higher fee than ours: our figure is the deal, and the reply says so rather than passing over it
    const named = reading.terms.totalFee?.value
    const over = named !== undefined && named > picked.terms.totalFee ? named : undefined
    // "fine 650. but can it be up by the 20th?": the yes stands, and the date goes to the creator
    const liveBy = reading.provides.postDate && reading.provides.postDate !== dealIn.details.postDate ? reading.provides.postDate : null
    return out('ACCEPT', { options: [picked], ...(over !== undefined ? { over } : {}), reasons: [`brand accepted option ${picked.label}`],
      ...(liveBy ? { notes: ['date_check' as Note], escalate: [`The brand wants the content live on ${liveBy}. Confirm the date.`] } : {}) })
  }

  // ── nothing new on terms: what else is the message doing? ──
  const notes: Note[] = []
  if (reading.partProduct && !deal.agreed && !reading.productOnly) notes.push('part_product')
  if (reading.equity && !deal.agreed && !reading.productOnly) notes.push('no_equity')
  if (reading.perfPay && !deal.agreed && !reading.terms.totalFee && !reading.feePerVideo) notes.push('flat_fee')
  if (reading.priceObjection && proposal && !deal.agreed && !(reading.splitDifference && deal.position.totalFee !== null)) notes.push('price_ask')
  else if (reading.pushback && proposal && !deal.agreed) notes.push('what_change')
  // "my colleague already agreed $1,000 with you on the phone": only what is written in this thread counts
  // a deal said to be agreed and signed before this thread began: there is nothing here to confirm or deny it, so the creator looks
  if (reading.claimsPrior && !deal.agreed && !proposal) { const why = 'The brand says a deal was agreed or signed earlier, and this thread has no record of one. Check whether it exists before anything is confirmed.'; return out('HOLD', { notes: ['checking'], reasons: ['a deal said to be agreed before this thread: held for the creator'], escalate: [why] }) }
  if (reading.claimsAgreed && !deal.agreed) notes.push('no_record')
  if (!anythingStated && !picked) {
    if (sig.has('call_request')) notes.push('call')
    if (reading.leaving) notes.push('leaving')
    else if (sig.has('handoff')) { notes.push('handoff'); deal.contactName = reading.newContact ?? null }
    if (sig.has('attachment')) notes.push('attachment')
    if (sig.has('chase')) notes.push('chase')
    if (frustrated) notes.push('frustrated')
    if (reading.apology && proposal) notes.push('no_worries')
    if (reading.conditionalYes === 'extra' && proposal) notes.push('condition')
    if (reading.conditionalYes === 'currency' && proposal) notes.push('usd_only')
    const early = (['payment_sent', 'product_shipped', 'contract_signed'] as Signal[]).filter(k => sig.has(k))
    let earlyTask: string[] = []
    if (early.length && proposal && !deal.agreed && !reading.hypothetical) {
      notes.push('not_yet_agreed')
      earlyTask = [`The brand reports ${early.map(k => k === 'payment_sent' ? 'a payment' : k === 'product_shipped' ? 'a shipment' : 'a signature').join(' and ')} before any terms were agreed. Check what has actually happened.`]
    }
    const asked = reading.questions.length > 0
    // "ok", "sure" or a thumbs-up to an offer: ask once whether it is a yes, rather than assume or go quiet
    if (!notes.length && !asked && reading.bareOk && proposal?.length === 1 && !deal.log.includes('asked: is that a yes')) { deal.log.push('asked: is that a yes'); return out('REPLY', { notes: ['yes_check'], reasons: ['a bare ok to an offer: asked whether it is a yes'] }) }
    if (!notes.length && !asked && (sig.has('stall') || sig.has('thanks'))) return out('WAIT', { reasons: ['nothing to answer yet'] })
    if (proposal) {
      // our proposal is on the table: never bid against ourselves, but do not go silent either
      const understood = asked || notes.some(n => n !== 'attachment')
      if (!understood) {
        if (deal.unknownCount >= MAX_UNKNOWN) return hold('could not make out what the last messages ask for')
        deal.unknownCount++
        if (!notes.length) notes.push('nudge')
      } else deal.unknownCount = 0
      const leaning = reading.prefersOption && proposal.length > 1 ? proposal.find(o => o.label === reading.prefersOption) : undefined
      if (leaning) { notes.push('option_noted'); return out('REPLY', { options: [leaning], notes, ...(earlyTask.length ? { escalate: earlyTask } : {}) }) }
      return out('REPLY', { options: proposal, notes, ...(earlyTask.length ? { escalate: earlyTask } : {}) })
    }
  } else {
    deal.unknownCount = 0
    if (reading.conditionalYes === 'extra' && proposal) notes.push('condition')
    if (reading.conditionalYes === 'currency' && proposal && !notes.includes('usd_only')) notes.push('usd_only')
    // a counter-offer that also asks for a call or introduces a colleague still gets that answered
    if (sig.has('call_request')) notes.push('call')
    if (reading.leaving) notes.push('leaving')
    else if (sig.has('handoff')) { notes.push('handoff'); deal.contactName = reading.newContact ?? null }
    if (frustrated) notes.push('frustrated')
  }

  const full = resolve(offered, policy)
  if (!full) {
    // We asked and got no figure back ("not sure, what do you suggest?"), or this is the second message with nothing
    // to price: rather than ask the same thing again, put concrete packages on the table for the brand to pick from.
    const whatFor = !!reading.asksWhatFor && (offered.totalFee !== null || !!reading.budgetMax) && !offered.videos && !offered.liveStreams && !clarify.length
    if (deal.status === 'open' && deal.amendFloor === null && !proposal && (pending?.length || (deal.infoCount ?? 0) >= 1 || whatFor)) {
      const pv = pending?.find(u => u.key === 'videos')?.candidates.filter(n => Number.isInteger(n) && n > 0) ?? []
      const counts = offered.videos ? [offered.videos] : pv.length === 2 && pv[0] !== pv[1] ? pv : offered.liveStreams ? [0] : [1, 2]
      const wantsUsage = offered.usageRightsDays === null && !!pending?.some(u => u.key === 'usageRightsDays')
      const SUGGESTED_USAGE = Math.min(30, policy.limits.maxUsageDays)
      const combos: [number, number | null][] = counts.length === 1 && wantsUsage
        ? [[counts[0]!, 0], [counts[0]!, SUGGESTED_USAGE]]
        : counts.map(n => [n, wantsUsage ? SUGGESTED_USAGE : offered.usageRightsDays] as [number, number | null])
      const variants = combos.map(([n, d]) => resolve({ ...offered, totalFee: null, videos: n, usageRightsDays: d }, policy))
      if (variants.every(t => t && clamp(t, policy).changes.length === 0)) {
        const ask = deal.lastAsk ?? nextAsk(null, deal.round, 0, policy)
        const options = variants.map((t, i) => { const o = priceOption('full', t!, ask, policy, deal.category); o.label = 'AB'[i]!; return o })
        const quoted = deal.quoted ??= {}
        for (const o of options) {
          const key = packageKey(o.terms)
          if (quoted[key] !== undefined && o.terms.totalFee > quoted[key]!) { o.terms = { ...o.terms, totalFee: quoted[key]! }; o.cost = cost(o.terms, policy); o.ratio = ratio(o.terms, policy, deal.category) }
          quoted[key] = Math.min(quoted[key] ?? Infinity, o.terms.totalFee)
        }
        deal.clarifyCount = 0
        deal.confirmCount = 0
        deal.infoCount = 0
        deal.round++
        deal.lastAsk = ask
        deal.lastProposal = options
        deal.suggestedKey = options.map(o => packageKey(o.terms) + '=' + o.terms.totalFee).join('|')
        return out('COUNTER', { options, ask, notes, suggested: true, reasons: ['nothing to price after asking: concrete packages suggested'] })
      }
    }
    deal.infoCount = (deal.infoCount ?? 0) + 1
    return out('INFO', {
      notes,
      rateQuote: { perVideo: niceCeil(S.anchorRatio * policy.rateCard.basePerVideo), perLive: niceCeil(S.anchorRatio * policy.rateCard.livePerStream) },
      reasons: ['no deliverables stated']
    })
  }
  const cashOffered = offered.totalFee !== null
  // A price we have put in writing for this exact package stands: we do not take more than it, even if offered.
  const standing = deal.amendFloor === null ? deal.quoted?.[packageKey(full)] : undefined
  if (cashOffered && standing !== undefined && full.totalFee > standing) {
    full.totalFee = standing
    deal.position = { ...deal.position, totalFee: standing }
    notes.push('our_price')
  }
  // "never mind, stick with what we had": the change is dropped and the agreement stands
  if (deal.amendFloor !== null && deal.agreed && ((reading.keepOriginal && (!cashOffered || offered.totalFee === deal.agreed.terms.totalFee)) || TERM_KEYS.every(k => (k === 'totalFee' && !cashOffered) || full[k] === deal.agreed!.terms[k]))) {
    deal.position = { ...deal.agreed.terms }
    deal.amendFloor = null
    deal.lastProposal = [deal.agreed]
    deal.finalSent = false
    return out('FOLLOWUP', { notes: [...notes, 'original_stands'], options: [deal.agreed] })
  }
  const { terms: request, changes } = clamp(full, policy)
  const r = ratio(full, policy, deal.category)
  const brandMove = cashOffered && deal.lastBrandRatio !== null ? r - deal.lastBrandRatio : 0
  const amending = deal.amendFloor !== null
  // a change to agreed terms is priced at the value ratio already agreed, never below it
  // We move on price only in answer to a price. A change of scope with no figure is re-quoted at the same level.
  const priced = feeStated || reading.budgetMax !== null
  const holdAsk = (!priced || brandMove < -1e-9) && deal.lastAsk !== null && !deal.finalSent
  let ask = amending ? Math.max(S.floorRatio, deal.amendFloor!) : deal.finalSent ? (priced || deal.lastAsk === null ? S.floorRatio : Math.max(S.floorRatio, deal.lastAsk)) : holdAsk ? deal.lastAsk! : nextAsk(deal.lastAsk, deal.round, brandMove, policy)
  const threshold = amending ? ask - 1e-9 : Math.max(S.floorRatio, Math.min(ask, S.autoAcceptRatio))
  const acceptable = cashOffered && changes.length === 0 && r >= threshold && full.totalFee >= minCash(full, policy)

  if (acceptable) {
    const option: Option = { label: 'A', kind: 'confirm', terms: full, cost: cost(full, policy), ratio: r }
    // A deal only closes on terms we have written out in full and the brand has said yes to.
    // Their own offer is never accepted straight from our reading of it: we restate it first.
    // the count is of restatements of the same terms: a new offer is a new thing to confirm
    const last = proposal?.length === 1 && proposal[0]!.kind === 'confirm' ? proposal[0]!.terms : null
    if (!last || !TERM_KEYS.every(k => last[k] === full[k])) deal.confirmCount = 0
    if (deal.confirmCount >= MAX_CONFIRMATIONS) {
      deal.status = 'escalated'
      return out('ESCALATE', { options: [option], ask, reasons: ['terms restated twice without a clear yes'] })
    }
    deal.confirmCount++
    deal.lastProposal = [option]
    // having said yes to this level, we never come back asking for more than it
    if (!amending) {
      deal.lastAsk = Math.min(deal.lastAsk ?? r, r)
      deal.lastBrandRatio = r
    }
    if (reading.pending) notes.push('pending')
    const mine = amending ? undefined : proposal?.find(o => o.kind !== 'confirm' && packageKey(o.terms) === packageKey(full))?.terms.totalFee
    const digits = (n: number) => String(n).split('').sort().join('')
    const slip = mine !== undefined && mine > full.totalFee && (digits(mine) === digits(full.totalFee) || mine - full.totalFee <= mine * 0.02) ? mine : undefined
    deal.confirmOver = slip ?? null
    if (!amending) { const key = packageKey(full); const quoted = deal.quoted ??= {}; quoted[key] = Math.min(quoted[key] ?? Infinity, full.totalFee) }
    return out('CONFIRM', { options: [option], ask, notes, slip, reasons: [`offer at ${r.toFixed(2)} of rate card, threshold ${threshold.toFixed(2)}: confirming exact terms`] })
  }

  const lastTerms = proposal?.[0]?.terms
  const sameAsLast = !!lastTerms && TERM_KEYS.every(k => k === 'totalFee' || k === 'productValue' || lastTerms[k] === request[k])
  if (deal.finalSent && sameAsLast) {
    // Our final offer is on the table and they ask for less. Say once or twice that it stands; only then step back.
    deal.finalHolds = (deal.finalHolds ?? 0) + 1
    if (deal.finalHolds > MAX_FINAL_HOLDS) {
      deal.status = 'declined'
      return out('DECLINE', { ask, reasons: ['below floor after final offer'] })
    }
    // their lower figure is not carried forward: a later "ok, I'll take your offer" is about our number
    deal.position = { ...deal.position, totalFee: null }
    return out('REPLY', { options: proposal!, ask, notes: [...notes, 'final_stands'], reasons: ['below floor after final offer: final offer stands'] })
  }

  const final = amending || deal.finalSent || deal.round >= S.maxRounds
  if (deal.finalSent && !amending) notes.push('refinal')
  if (reading.singleOnly && !deal.log.includes('single option only')) deal.log.push('single option only')
  const build = (at: number) => buildOptions({
    request,
    ask: at,
    category: deal.category,
    budget: deal.budgetMax ?? (cashOffered ? full.totalFee : null),
    feeFloor: cashOffered && changes.length > 0 ? full.totalFee : 0,
    // a brand already offering our price or more needs no cheaper alternative, only the term we cannot move on
    alternatives: (!final || !!reading.asksWhatFor) && !deal.log.includes('single option only') && !(!!proposal?.length && ((reading.terms.totalFee !== undefined && reading.terms.totalFee.value >= Math.max(...proposal.map(o => o.terms.totalFee))) || (cashOffered && full.totalFee !== null && full.totalFee >= Math.max(...proposal.map(o => o.terms.totalFee))))),
    noCommission: deal.noCommission === true
  }, policy)
  let options = build(ask)
  // A counter that repeats our last price reads as not listening. When the package is the same,
  // step the ask down until the price visibly moves, never past the floor.
  const before = proposal?.[0]
  const samePackage = before && TERM_KEYS.every(k => k === 'totalFee' || before.terms[k] === options[0]!.terms[k])
  if (samePackage && priced && !amending && brandMove >= -1e-9) {
    while (options[0]!.terms.totalFee >= before.terms.totalFee && ask > S.floorRatio + 1e-9) {
      ask = Math.max(S.floorRatio, ask - 0.01)
      options = build(ask)
    }
  }
  // A package we have priced in writing is never quoted higher later, unless the brand itself offers more.
  if (!amending) {
    const quoted = deal.quoted ??= {}
    for (const o of options) {
      const key = packageKey(o.terms)
      const seen = quoted[key]
      if (seen !== undefined && o.terms.totalFee > seen) {
        o.terms = { ...o.terms, totalFee: seen }
        o.cost = cost(o.terms, policy)
        o.ratio = ratio(o.terms, policy, deal.category)
      }
      quoted[key] = Math.min(seen ?? Infinity, o.terms.totalFee)
    }
  }
  // They have now been told where a limit sits. Unless they push back on it, their next figure is for the package as we wrote it.
  if (!amending) for (const c of changes) if (typeof c.to === 'number') deal.position = { ...deal.position, [c.key]: c.to }
  if (reading.misquote) notes.push('misquote')
  if (!holdAsk) deal.round++
  deal.confirmCount = 0
  deal.lastAsk = ask
  deal.lastProposal = options
  deal.finalSent = final
  deal.askedFor = options.length > 1 && options[0]!.kind === 'full' && changes.length === 0 && !amending && TERM_KEYS.some(k => k !== 'totalFee' && stated[k] !== undefined) ? packageKey(options[0]!.terms) : null
  if (cashOffered) deal.lastBrandRatio = r
  // the change asked for runs into a limit and nothing else moves: the answer is no, and the agreement stands
  if (amending && deal.agreed && changes.length && options.length === 1 && TERM_KEYS.every(k => options[0]!.terms[k] === deal.agreed!.terms[k])) {
    deal.position = { ...deal.agreed.terms }
    deal.amendFloor = null
    deal.lastProposal = [deal.agreed]
    deal.finalSent = false
    return out('FOLLOWUP', { notes: ['limit_stands'], changes, options: [deal.agreed], reasons: ['the change asked for is past a limit: the agreement stands'] })
  }
  if (reading.productOnly && !cashOffered && !proposal && !amending) notes.unshift(reading.equity ? 'equity_only' : 'product_only')
  // "... otherwise we'll go with option B": our answer to the offer goes out, and the option they named stays exactly as quoted
  if (reading.fallbackOption && proposal && proposal.length > 1 && !amending) {
    const fb = proposal.find(o => o.label === reading.fallbackOption)
    const lead = options[0]
    if (fb && lead && packageKey(fb.terms) !== packageKey(lead.terms)) {
      const leadLabel = reading.prefersOption && reading.prefersOption !== fb.label ? reading.prefersOption : fb.label === 'A' ? 'B' : 'A'
      options = [{ ...lead, label: leadLabel }, fb].sort((x, y) => x.label.localeCompare(y.label))
      deal.lastProposal = options
      deal.askedFor = null
      notes.push('fallback_kept')
    }
  }
  const unchanged = !!proposal && !amending && !final && proposal.length === options.length && options.every((o, i) => packageKey(o.terms) === packageKey(proposal[i]!.terms) && o.terms.totalFee === proposal[i]!.terms.totalFee)
  return out('COUNTER', { options, final, changes, ask, notes, unchanged, reasons: [cashOffered ? `offer at ${r.toFixed(2)}, asking ${ask.toFixed(2)}` : `opening at ${ask.toFixed(2)}`] })
}

/**
 * Messages on a deal whose terms are agreed. Returns null when the brand asks to change the
 * agreed terms: the deal then goes back through the pricing logic above, held to the agreed ratio.
 */
/** A package is the terms without the fee. */
const packageKey = (t: Terms): string => TERM_KEYS.filter(k => k !== 'totalFee').map(k => t[k]).join('|')

function after(
  deal: Deal, before: Deal, reading: Reading, policy: Policy, sig: Set<Signal>,
  out: (action: Action, extra?: Partial<Decision>) => Result, hold: (why: string) => Result
): Result | null {
  let extraWhatIf: Option | undefined
  let extraRoundAt: number | null = null
  const plainOut = out
  out = (action, extra = {}) => plainOut(action, { ...(extraWhatIf ? { whatIf: extraWhatIf } : {}), ...extra })
  const agreed = deal.agreed!
  const c = deal.closing ??= newClosing()
  const dep0 = Math.round(agreed.terms.totalFee * agreed.terms.upfrontPct) / 100
  const paid0 = c.paid ? agreed.terms.totalFee : c.paidSoFar ?? (c.depositPaid ? c.depositAmount ?? dep0 : 0)
  let money: Decision['money'] = { paid: paid0, fee: agreed.terms.totalFee, due: Math.max(0, agreed.terms.totalFee - paid0), dep: dep0, netDays: agreed.terms.netDays }
  const notes: Note[] = []
  const events: string[] = []
  const escalate: string[] = []

  if (reading.mayCancel && deal.status === 'agreed') {
    notes.push('cancel_check')
    deal.log.push('cancel hinted')
    escalate.push('The brand says it might have to cancel. Nothing has been cancelled; the deal stays in place unless they say so.')
  }
  if (reading.retractsCancel && (before.status === 'cancelled' || (deal.status === 'agreed' && sig.size === 0 && !reading.questions.length && before.log.includes('cancel hinted')))) {
    notes.push('reinstated')
    escalate.push('The brand withdrew its cancellation. The deal is back on, on the agreed terms.')
  }
  if (reading.enquiry && deal.status === 'complete' && !reading.parks) {
    notes.push('next_enquiry')
    escalate.push('The brand asks whether a further campaign would be possible. Nothing is booked.')
  }
  if (reading.enquiry && reading.parks && deal.status === 'complete') notes.push('nothing_booked')
  if (reading.resumes && !reading.onHold && deal.status === 'agreed' && deal.log.lastIndexOf('on hold') > deal.log.lastIndexOf('hold lifted')) {
    notes.push('resumed')
    deal.log.push('hold lifted')
    escalate.push('The brand says the campaign is back on after the hold. The agreed terms are unchanged; work can carry on.')
  }
  if (reading.onHold && deal.status === 'agreed') {
    notes.push('paused')
    deal.log.push('on hold')
    escalate.push('The brand has put the campaign on hold and says it is not cancelled. Do not start work until they confirm it is back on.')
  }
  if (sig.has('cancel') && !sig.has('change_terms')) {
    deal.status = 'cancelled'
    return out('FOLLOWUP', { notes: ['cancelled'], events: ['deal_cancelled'], escalate: ['The brand cancelled after terms were agreed. Decide whether a kill fee applies.'] })
  }

  // "Ok let's add it" after we priced a change for reference: that change is now asked for, and goes through the
  // same pricing and confirmation as any other change to agreed terms
  deal.whatIf = null
  if (before.whatIf && deal.status === 'agreed' && deal.amendFloor === null && !reading.hypothetical && !reading.keepOriginal && !reading.pending
    && TERM_KEYS.every(k => reading.terms[k] === undefined) && !reading.feePerVideo && !reading.unresolved.length
    && (reading.takesIt || reading.intent === 'accept' || (reading.affirms && sig.size === 0))) {
    for (const k of TERM_KEYS) if (k !== 'totalFee' && before.whatIf[k] !== null && before.whatIf[k] !== agreed.terms[k]) reading.terms[k] = { value: before.whatIf[k]!, evidence: 'the change priced in our last reply', basis: 'explicit' }
    sig.add('change_terms')
  }
  // "could you do it for $600?" after we priced an add-on for reference: the figure is for the add-on, not a new total
  if (before.whatIf && before.whatIf.totalFee !== null && deal.status === 'agreed' && deal.amendFloor === null && !reading.keepOriginal && reading.terms.totalFee
    && reading.terms.videos === undefined && reading.terms.liveStreams === undefined && !reading.feePerVideo) {
    const addOn = before.whatIf.totalFee - agreed.terms.totalFee
    const named = reading.terms.totalFee.value
    if (addOn > 0 && named <= addOn) {
      for (const k of TERM_KEYS) if (k !== 'totalFee' && reading.terms[k] === undefined && before.whatIf[k] !== null && before.whatIf[k] !== agreed.terms[k]) reading.terms[k] = { value: before.whatIf[k]!, evidence: 'the change priced in our last reply', basis: 'explicit' }
      reading.terms.totalFee = { value: agreed.terms.totalFee + named, evidence: reading.terms.totalFee.evidence, basis: 'explicit' }
      reading.hypothetical = false
      sig.add('change_terms')
    }
  }
  // "$50 is fine, go ahead with the extra round": one more revision round at the listed price is a change of
  // terms like any other, priced by the rate card and confirmed before it counts
  if (reading.extraRound && deal.status === 'agreed' && !reading.hypothetical && reading.terms.revisions === undefined && deal.amendFloor === null) {
    reading.terms.revisions = { value: agreed.terms.revisions + 1, evidence: 'one more revision round', basis: 'explicit' }
    reading.terms.totalFee = { value: agreed.terms.totalFee + policy.rateCard.extraRevisionFee, evidence: 'one more revision round at the listed price', basis: 'explicit' }
    reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
    sig.add('change_terms')
    extraRoundAt = reading.terms.totalFee.value
  }
  // only what the message states outright; "the video" read as a count of one is not a new term
  // "extend usage by another 30 days" adds to what was agreed; it does not ask for 30 days in all
  if (reading.extendsBy) for (const k of ['usageRightsDays', 'sparkAdsDays'] as const) {
    const add = reading.extendsBy[k]
    if (!add) continue
    // asked as a price question, it is quoted in the reply and nothing is put on the table
    if (reading.extendsAsks) delete reading.terms[k]
    else reading.terms[k] = { value: agreed.terms[k] + add, evidence: reading.terms[k]?.evidence ?? `extend by ${add} days`, basis: 'explicit' }
  }
  if (reading.extendsBy && reading.extendsAsks && deal.status === 'agreed' && deal.amendFloor === null && !reading.keepOriginal) {
    const t = { ...agreed.terms }
    for (const k of ['usageRightsDays', 'sparkAdsDays'] as const) if (reading.extendsBy[k]) t[k] = agreed.terms[k] + reading.extendsBy[k]!
    if (clamp(t, policy).changes.length === 0) deal.whatIf = priceOption('full', t, agreed.ratio, policy, deal.category, agreed.terms.totalFee).terms
  }
  const differing = TERM_KEYS.filter(k => reading.terms[k] !== undefined && (reading.terms[k]!.basis === 'explicit' || sig.has('change_terms')) && reading.terms[k]!.value !== agreed.terms[k])
  if (reading.feePerVideo && !differing.includes('totalFee')
    && reading.feePerVideo.value * (reading.terms.videos?.value ?? agreed.terms.videos) !== agreed.terms.totalFee) differing.push('totalFee')
  if ((reading.hypothetical || reading.keepOriginal) && deal.amendFloor === null && deal.status === 'agreed' && (differing.length || sig.has('change_terms') || reading.keepOriginal)) {
    let whatIf: Option | undefined
    if (differing.length && !reading.keepOriginal) {
      const t = resolve({ ...agreed.terms, ...Object.fromEntries(differing.filter(k => k !== 'totalFee').map(k => [k, reading.terms[k]!.value])), totalFee: null } as Terms, policy)
      if (t && clamp(t, policy).changes.length === 0) {
        const o = priceOption('full', t, agreed.ratio, policy, deal.category, agreed.terms.totalFee)
        if (o.terms.totalFee >= agreed.terms.totalFee) whatIf = o
      }
    }
    sig.delete('change_terms')
    differing.length = 0
    reading.unresolved = []
    notes.push(whatIf ? 'what_if' : 'no_change')
    if (whatIf) { extraWhatIf = whatIf; deal.whatIf = whatIf.terms }
  }
  const unclear = reading.unresolved.length > 0
  // A colleague's notes, or a faulty memory, put different figures on the agreement. We say what was agreed;
  // we do not reopen it. Only a request to change the terms does that.
  // "Deal at $1,150?", "ok $1,200. done." after $1,300 was agreed: a yes that carries a lower fee is not a yes to
  // the agreement. The agreed figure is put in front of them again, and the creator hears of it.
  {
    const fee = reading.terms.totalFee?.value, dep0 = Math.round(agreed.terms.totalFee * agreed.terms.upfrontPct / 100)
    if (fee !== undefined && fee < agreed.terms.totalFee && fee !== dep0 && fee !== agreed.terms.totalFee - dep0 && fee >= agreed.terms.totalFee * 0.4 && (reading.affirms || reading.intent === 'accept')
      && !reading.feePerVideo && !sig.has('payment_sent') && !sig.has('change_terms') && !reading.hypothetical && !deal.closing?.contractSigned && deal.amendFloor === null && deal.status === 'agreed') {
      if (!differing.includes('totalFee')) differing.push('totalFee')
      reading.disputesFigure = true
    }
  }
  if ((reading.disputesFigure || (differing.length && (reading.notAgreed || reading.checksTerms))) && deal.amendFloor === null && !sig.has('change_terms') && deal.status === 'agreed') {
    if (sig.has('handoff')) deal.contactName = reading.newContact ?? reading.contactName ?? null
    return out('FOLLOWUP', { notes: sig.has('handoff') ? ['handoff', 'terms_stand'] : ['terms_stand'], options: [agreed], escalate: [`The brand restated the agreed terms differently${differing.length ? ` (${differing.map(k => TERM_LABEL[k]).join(', ')})` : ''}. I replied with the terms as agreed.`] })
  }

  // a finished deal and a fresh request for content: a repeat booking, negotiated from scratch
  const lifecycle = (['content_approved', 'payment_sent', 'revision_request', 'product_shipped', 'brief_sent', 'contract_sent', 'contract_signed', 'chase'] as Signal[]).some(x => sig.has(x))
  const freshOffer = reading.terms.videos?.basis === 'explicit' && (reading.terms.totalFee !== undefined || reading.feePerVideo !== null || reading.budgetMax !== null) && !lifecycle && reading.proposes !== false
  const more = reading.unresolved.find(u => u.key === 'videos' && u.candidates.length === 1)
  if (deal.status === 'complete' && reading.newWork && !reading.terms.videos && more && !lifecycle) {
    // "2 more videos next month" after everything is delivered and paid is a count, not an addition
    reading.terms.videos = { value: more.candidates[0]!, evidence: more.evidence, basis: 'explicit' }
    reading.unresolved = reading.unresolved.filter(u => u !== more)
  }
  if (deal.status === 'complete' && (reading.terms.videos || (reading.newWork && reading.unresolved.some(u => u.key === 'videos'))) && (reading.newWork || freshOffer) && (!sig.has('change_terms') || reading.newWork) && reading.intent !== 'accept' && !reading.extendsBy) {
    // "same deal as last time": the finished deal's fee is what the brand is offering, per video when the count changes
    if (reading.sameAsBefore && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && agreed.terms.videos > 0) {
      const n = reading.terms.videos?.value ?? agreed.terms.videos
      const plain = !agreed.terms.usageRightsDays && !agreed.terms.sparkAdsDays && !agreed.terms.exclusivityDays && !agreed.terms.liveStreams
      if (n === agreed.terms.videos) {
        for (const k of ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'liveStreams'] as const) if (reading.terms[k] === undefined && agreed.terms[k]) reading.terms[k] = { value: agreed.terms[k], evidence: 'same as the last deal', basis: 'explicit' }
        reading.terms.videos ??= { value: n, evidence: 'same as the last deal', basis: 'explicit' }
        reading.terms.totalFee = { value: agreed.terms.totalFee, evidence: 'same as the last deal', basis: 'explicit' }
      } else if (plain && n > 0) {
        reading.terms.totalFee = { value: Math.round(agreed.terms.totalFee / agreed.terms.videos * n), evidence: 'the last deal\'s rate per video', basis: 'explicit' }
      }
    }
    deal.history.push(agreed)
    // the finished deal stays on record in full: what was agreed and how it closed
    ;(deal.finished ??= []).push({ agreed, closing: deal.closing! })
    deal.past = { agreed, closing: deal.closing! }
    Object.assign(deal, { status: 'open', agreed: null, closing: null, round: 0, lastAsk: null, lastBrandRatio: null, lastProposal: null, finalSent: false, clarifyCount: 0, confirmCount: 0, budgetMax: null, amendments: 0, spreadDays: null, postDates: null, quoted: { [packageKey(agreed.terms)]: agreed.terms.totalFee } })
    deal.position = Object.fromEntries(TERM_KEYS.map(k => [k, null])) as Terms
    deal.log.push('repeat booking: new negotiation')
    return null
  }

  if (sig.has('change_terms')) {
    if (!differing.length && !unclear) {
      if (reading.provides.postDate) {
        return out('FOLLOWUP', { notes: ['date_check'], escalate: [`The brand asks to move the go-live date to ${reading.provides.postDate}.`] })
      }
      if (deal.unknownCount >= MAX_UNKNOWN) return hold('the brand wants to change agreed terms but does not say how')
      deal.unknownCount++
      return out('FOLLOWUP', { notes: ['change_unclear'] })
    }
    // asking again about a change that is already being discussed is the same amendment, not another one
    if (deal.amendFloor === null && deal.amendments >= MAX_AMENDMENTS) {
      return out('FOLLOWUP', { notes: ['checking'], escalate: ['The brand asks to change the agreed terms for the third time.'] })
    }
    if (deal.amendFloor === null) deal.amendments++
    deal.unknownCount = 0
    // an extra revision round is sold at the listed price, whatever ratio the rest of the deal closed at
    deal.amendFloor = extraRoundAt !== null ? Math.min(agreed.ratio, ratio({ ...agreed.terms, revisions: agreed.terms.revisions + 1, totalFee: extraRoundAt }, policy, deal.category)) : agreed.ratio
    deal.position = { ...agreed.terms }
    deal.lastProposal = [agreed]
    deal.finalSent = false
    deal.clarifyCount = 0
    deal.confirmCount = 0
    deal.budgetMax = null
    deal.log.push('amendment requested')
    return null
  }

  // "I'll take that as payment on go-live then": a different payment schedule is never left standing by silence
  if (reading.terms.upfrontPct !== undefined && reading.terms.upfrontPct.value !== agreed.terms.upfrontPct && deal.amendFloor === null) {
    notes.push('payment_terms')
    escalate.push(`The brand asks to pay ${reading.terms.upfrontPct.value}% upfront instead of the agreed ${agreed.terms.upfrontPct}%. I said the agreed payment terms stand unless you decide otherwise.`)
  }

  // a contract from the brand that goes beyond the agreement is never waved through
  const beyond = sig.has('contract_sent') || sig.has('contract_signed')
    ? (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const).filter(k => reading.terms[k] !== undefined && reading.terms[k]!.value > agreed.terms[k])
    : []
  if (beyond.length || reading.contractBeyond?.length) {
    if (sig.has('contract_sent') || sig.has('contract_signed')) { c.contractSent = true; events.push('contract_received') }
    notes.push('contract_differs')
    escalate.push(`The brand's contract goes beyond what was agreed on ${[...beyond.map(k => TERM_LABEL[k]), ...(reading.contractBeyond ?? [])].join(', ')}. It should not be signed as it stands.`)
  } else if (sig.has('contract_sent')) { c.contractSent = true; notes.push('contract_received'); events.push('contract_received') }
  if (sig.has('contract_signed') && !beyond.length && !reading.contractBeyond?.length) {
    // they can only have signed what they received
    // said once: a second mention of the signature is not thanked again
    if (!before.closing?.contractSigned) { notes.push(sig.has('attachment') ? 'contract_signed' : before.closing?.contractSent || REQUIRED_DETAILS.every(k => !!before.details[k]) ? 'signed' : 'signed_unseen'); events.push('contract_signed') }
    c.contractSent = true
    c.contractSigned = true
  }
  if (reading.productProblem) {
    notes.push('product_problem')
    escalate.push('The brand reports a problem with the product shipment (damaged, wrong or missing). Check the parcel and tell them.')
  }
  if (reading.shipRetracted && c.productShipped && !sig.has('product_shipped')) {
    c.productShipped = false
    notes.push('not_shipped')
    events.push('shipping_retracted')
  }
  if (reading.approvalRetracted && !sig.has('content_approved')) {
    if (c.contentApproved) { c.contentApproved = false; events.push('approval_retracted') }
    notes.push('not_approved')
  }
  const newTracking = reading.provides.trackingNumber !== undefined && reading.provides.trackingNumber !== before.details.trackingNumber
  if (reading.shipRetracted) { /* nothing has gone out */ } else if (sig.has('product_shipped') || (newTracking && !c.productShipped)) { c.productShipped = true; if (!reading.productProblem) notes.push(reading.delivered ? 'delivered' : 'shipped'); if (!before.closing?.productShipped) events.push('product_shipped'); if (reading.delivered) events.push('product_delivered') }
  // "it's been 10 days since the product arrived": the brand reports the parcel delivered, whether or not it ever said it shipped
  else if (reading.delivered && !reading.productProblem) { if (!c.productShipped) { c.productShipped = true; events.push('product_shipped') } notes.push('delivered'); events.push('product_delivered') }
  const led = reading.ledger
  const ledgerSays = (led.total !== null || led.outstanding !== null || (led.deniesFull && !!c.paid)) && (sig.has('payment_sent') || (c.paidSoFar ?? 0) > 0 || !!c.depositPaid || !!c.paid)
  if (sig.has('payment_sent') || ledgerSays) {
    // Payments are added up as they are reported. The deal is paid when the total reaches the fee, not before.
    const fee = agreed.terms.totalFee
    const dep = Math.round(fee * agreed.terms.upfrontPct) / 100
    const amount = reading.paidAmount
    const near = (a: number, b: number) => Math.abs(a - b) < 1
    const had = c.paidSoFar ?? (c.depositPaid ? c.depositAmount ?? dep : 0)
    const again = had > 0 && !reading.paidInFull && ((amount !== null && amount === c.lastPayment && (reading.repeatsPayment || sig.has('chase') || !reading.freshPayment)) || (amount === null && reading.partialPayment && !!c.depositPaid))
    let total = had
    // the brand's own running figures settle it: "that is $650 paid", "$850 remains"
    // a recap that adds up ("we paid $300, remaining $350" on a $650 fee) restates the position; it is not a new payment
    const sameFigure = amount !== null && amount === led.outstanding && had > 0
    if (amount !== null && led.outstanding !== null && !sameFigure && near(amount + led.outstanding, fee)) total = amount
    // an instalment with the new balance: "sent $200 today, $150 is left"
    else if (amount !== null && led.outstanding !== null && near(had + amount + led.outstanding, fee) && sig.has('payment_sent')) total = had + amount
    // "paid $300, outstanding $300 plus the $50": the brand states its position; what it says it paid is what is booked
    else if (amount !== null && led.outstanding !== null && !sameFigure && led.outstanding > 0 && amount < fee - 1 && (led.deniesFull || !reading.freshPayment)) total = amount
    // "$650 total. We paid $300": the first figure is the fee, the second is what has been paid
    else if (led.total !== null && near(led.total, fee) && amount !== null && amount < fee - 1 && !reading.paidInFull && !reading.freshPayment) total = Math.max(had, Math.min(amount, fee))
    else if (led.total !== null && led.total <= fee + 1) total = led.total
    else if (led.outstanding !== null && led.outstanding <= fee && led.total === null && (amount === null || amount === led.outstanding || !sig.has('payment_sent'))) total = amount !== null && amount === led.outstanding && sig.has('payment_sent') && !led.deniesFull && !led.stillOwed && reading.freshPayment ? Math.min(fee, had + amount) : fee - led.outstanding
    else if (led.deniesFull && !!c.paid) total = had >= fee ? (c.lastTotal ?? had) : had
    else if (!sig.has('payment_sent')) total = had
    else if (reading.paidInFull && !led.deniesFull && (amount === null || amount <= fee + 1)) total = fee
    else if (again || led.same) total = had
    // "the whole $2,825 has now been paid" after a deposit: the fee, not one more payment of that size
    else if (amount !== null && had > 0 && near(amount, fee)) total = fee
    else if (amount !== null) total = had + amount
    else if (reading.partialPayment && agreed.terms.upfrontPct < 100) total = Math.max(had, dep)
    // "sent" with nothing paid so far and a deposit due first is the deposit
    else if (agreed.terms.upfrontPct > 0 && agreed.terms.upfrontPct < 100 && had < dep - 1 && !reading.paidInFull && !c.contentApproved && reading.bareSent) total = dep
    else total = fee
    // a question about the balance, with no payment reported and none denied, never takes money back off the books
    if (total < had && !sig.has('payment_sent') && !led.deniesFull && !c.paid && led.total === null) total = had
    // nothing was reported paid and nothing changed: it was a question about the balance, answered as one
    if (total === had && !sig.has('payment_sent') && !led.deniesFull && led.total === null && amount === null) {
      money = { paid: had, fee, due: Math.max(0, fee - had), dep, netDays: agreed.terms.netDays }
      notes.push('balance')
    } else {
    if (amount !== null && !again) c.lastPayment = amount
    if (total !== had) c.lastTotal = had
    c.paidSoFar = total
    money = { paid: total, fee, due: Math.max(0, fee - total), dep, netDays: agreed.terms.netDays }
    if (total > fee + 1) {
      c.paymentQuery = true
      notes.push('payment_check')
      events.push('payment_reported')
      escalate.push(`The brand reports payments adding up to $${total}, more than the fee of $${fee}. Check what arrived before closing the deal.`)
    } else if (near(total, fee)) {
      c.paid = true
      c.depositPaid = true
      c.paymentQuery = false
      notes.push('paid')
      events.push('payment_reported')
    } else {
      const first = !c.depositPaid
      const wasPaid = !!c.paid
      c.paid = false
      if (deal.status === 'complete') deal.status = 'agreed'
      c.depositPaid = total >= dep - 1 || (amount === null && led.total === null && led.outstanding === null)
      c.depositAmount = total
      if (first && c.depositPaid) events.push('deposit_reported')
      if (wasPaid) { c.paymentQuery = true; notes.push('part_paid'); escalate.push(`The brand corrects its payment report: $${total} paid so far of the $${fee} fee, $${fee - total} outstanding.`) }
      else if (near(total, dep) && total === had && (led.total !== null || led.deniesFull)) { c.paymentQuery = false; notes.push('part_paid') }
      else if (near(total, dep)) { c.paymentQuery = false; notes.push('deposit') }
      else {
        // neither the upfront share nor the whole fee: say what it adds up to and what is left
        c.paymentQuery = true
        notes.push('part_paid')
        if (!again) escalate.push(`The brand reports $${total} paid so far of the $${fee} fee (upfront share $${dep}). $${fee - total} is outstanding. Check what arrived.`)
      }
    }
    }
  }
  if (sig.has('brief_sent') || (sig.has('attachment') && !sig.has('contract_sent') && !sig.has('contract_signed') && !sig.has('payment_sent'))) {
    c.briefReceived = true
    notes.push('brief')
    events.push('brief_received')
  }
  if (sig.has('revision_request') && reading.repeatsRevision && c.revisionsUsed > 0) {
    // the same request again: it is passed on again, and no further round is counted
    notes.push(c.revisionsUsed > agreed.terms.revisions * Math.max(1, agreed.terms.videos) ? 'revision_extra' : 'revision')
  } else if (sig.has('revision_request')) {
    c.revisionsUsed++
    events.push('revision_requested')
    // the rounds are per video
    if (c.revisionsUsed > agreed.terms.revisions * Math.max(1, agreed.terms.videos)) {
      notes.push('revision_extra')
      escalate.push('The brand asks for a revision beyond the agreed rounds.')
    } else notes.push('revision')
  }
  if (sig.has('content_approved')) {
    // 0 stands for "one of them, not named": the next video not yet approved
    const nextOpen = Array.from({ length: agreed.terms.videos }, (_, i) => i + 1).find(n => !(c.approvedVideos ?? []).includes(n)) ?? 1
    const only = (reading.approvedOnly ?? []).map(n => n === 0 ? nextOpen : n).filter(n => n >= 1 && n <= agreed.terms.videos)
    if (only.length && agreed.terms.videos > 1 && !c.contentApproved) {
      c.approvedVideos = [...new Set([...(c.approvedVideos ?? []), ...only])]
      if (c.approvedVideos.length >= agreed.terms.videos) { c.contentApproved = true; notes.push('approved'); events.push('content_approved') }
      else notes.push('approved_part')
    } else { c.contentApproved = true; notes.push('approved'); events.push('content_approved') }
  }
  if (sig.has('call_request')) notes.push('call')
  // "our standard cycle is net 45" said in passing on an agreed deal: the agreed terms are pointed to, once
  if (reading.terms.netDays && reading.terms.netDays.value > agreed.terms.netDays && !sig.has('change_terms') && !/\?\s*$/.test(reading.terms.netDays.evidence.trim()) && !deal.log.includes('net terms pointed out')) { deal.log.push('net terms pointed out'); notes.push('net_stands') }
  // "can we do net 60?" once terms are agreed: the agreed payment terms stand, and the creator hears of the request
  if (!sig.has('change_terms') && !notes.includes('net_stands') && deal.amendFloor === null && differing.length > 0 && differing.every(k => k === 'netDays' || k === 'upfrontPct')
    && ((reading.terms.netDays !== undefined && reading.terms.netDays.value > agreed.terms.netDays) || (reading.terms.upfrontPct !== undefined && reading.terms.upfrontPct.value < agreed.terms.upfrontPct))) {
    notes.push('pay_stands')
    escalate.push(`The brand asks to change the agreed payment terms (${differing.map(k => k === 'netDays' ? 'net ' + reading.terms.netDays!.value : reading.terms.upfrontPct!.value + '% upfront').join(', ')}). I said the agreed terms stand unless you decide otherwise.`)
  }
  if (reading.leaving) { notes.push('leaving'); escalate.push('The brand contact is leaving and has not said who takes over.') }
  else if (sig.has('handoff')) { notes.push('handoff'); deal.contactName = reading.newContact ?? null; events.push('contact_changed') }
  else if (reading.contactName && reading.contactName !== deal.contactName) deal.contactName = reading.contactName
  if (reading.deduction) {
    notes.push('fee_stands')
    escalate.push(`The brand says it will pay ${reading.deduction.pct ? reading.deduction.amount + '%' : '$' + reading.deduction.amount} less than the agreed fee of $${agreed.terms.totalFee}. I said the agreed fee stands unless you decide otherwise.`)
  }
  if (reading.refundDemand) {
    notes.push('refund_ask')
    escalate.push(`The brand asks for its money back${c.paidSoFar ? ` ($${c.paidSoFar} reported paid so far)` : ''}. Nothing has been promised. Decide how to respond.`)
  }
  if (sig.has('chase')) { notes.push('status'); escalate.push('The brand asks for a status update.') }
  const date = reading.provides.postDate
  if (date && date !== before.details.postDate) { notes.push('date_check'); escalate.push(`The brand wants the content live on ${date}. Confirm the date.`) }
  if (Object.keys(reading.provides).some(k => k !== 'postDate') && !notes.length) notes.push('details_thanks')
  // numbers that differ from the agreement, with no request to change it: say what was agreed
  // not on a payment, parcel, contract or content update, and not when they are only asking something
  const later = deal.status === 'agreed' && reading.newWork && (reading.terms.videos !== undefined || !!more) && !sig.has('change_terms') && (!lifecycle || reading.newWorkLater === true) && (!notes.length || reading.newWorkLater === true)
  if (later) { notes.push('next_campaign'); escalate.push('The brand asks about further work once this deal is done. Decide whether to plan it.') }
  // "would you be up for doing this again in the spring?": a warm yes that books nothing, and the creator hears of it
  if (reading.againAsk && !later && !sig.has('change_terms') && !notes.includes('next_campaign') && !notes.includes('next_enquiry') && !reading.enquiry) {
    notes.push(deal.status === 'complete' ? 'next_enquiry' : 'again_later')
    escalate.push('The brand asks whether you would work together again. Nothing is booked.')
  }
  const figureAsked = reading.questions.length > 0 && !!reading.terms.totalFee && /\?\s*$/.test(reading.terms.totalFee.evidence.trim()) && differing.every(k => k === 'totalFee')
  const restate = (!!reading.asksRecap && !notes.includes('terms_stand') && deal.amendFloor === null) || (differing.length > 0 || unclear) && !lifecycle && !notes.length && reading.intent !== 'question' && !figureAsked && !(reading.questions.length > 0 && reading.terms.totalFee === undefined && !reading.feePerVideo)
  if (restate) notes.push('restate')

  // "um, I said yes? 575 for 1 video... can you send the contract": a yes to what is already agreed
  if (!notes.length && !reading.questions.length && reading.affirms && !sig.has('thanks')) {
    const missing = REQUIRED_DETAILS.filter(k => !deal.details[k])
    if (!c.contractSent && missing.length && c.asked < MAX_DETAIL_ASKS) {
      c.asked++
      return out('FOLLOWUP', { notes: ['agreed_ack'], asks: missing })
    }
    if (!c.contractSent && before.turns > 0 && /\b(?:contract|agreement|paperwork)\b/i.test(reading.questions.map(q => q.text).join(' ') + ' ' + (reading.terms.totalFee?.evidence ?? ''))) return out('FOLLOWUP', { notes: ['agreed_ack'] })
  }
  if (!notes.length && !reading.questions.length && reading.gratitude && deal.status === 'complete' && !sig.has('thanks') && !sig.has('stall')) return out('FOLLOWUP', { notes: ['farewell'] })
  // an add-on that was quoted and is now turned down: the agreement stays as it was, and we say so
  if (notes.every(n => n === 'status' || n === 'chase') && reading.keepOriginal && deal.amendFloor !== null && deal.agreed) {
    deal.position = { ...deal.agreed.terms }
    deal.amendFloor = null
    deal.lastProposal = [deal.agreed]
    deal.finalSent = false
    return out('FOLLOWUP', { notes: ['original_stands'], options: [deal.agreed] })
  }
  // "the deposit was not sent", "legal hasn't approved it", "brief is not ready": nothing has happened, and the
  // reply says what the creator is now waiting for instead of a holding line
  {
    const waits: Note[] = []
    const ny = new Set(reading.notYet ?? [])
    if (reading.shipRetracted && !notes.includes('not_shipped') && !sig.has('product_shipped')) ny.add('product')
    if (ny.has('approval') && !sig.has('content_approved') && !sig.has('revision_request') && !notes.includes('not_approved')) waits.push('wait_approval')
    if (ny.has('payment') && !sig.has('payment_sent') && !reading.payPromise) waits.push('wait_payment')
    if (ny.has('brief') && !sig.has('brief_sent')) waits.push('wait_brief')
    if (ny.has('contract') && !sig.has('contract_signed') && !c.contractSigned) waits.push('wait_contract')
    if (ny.has('product') && !c.productShipped) waits.push('wait_product')
    if (waits.length && !notes.some(n => n !== 'status' && n !== 'chase')) notes.push(...waits)
  }
  if (!notes.length && !reading.questions.length && reading.payPromise) return out('FOLLOWUP', { notes: ['pay_noted'] })
  if (reading.payPromise && notes.length && !notes.includes('pay_noted') && !notes.includes('paid') && !notes.includes('deposit') && !notes.includes('balance') && !sig.has('chase')) notes.push('pay_noted')
  // "That works. Please add it." after a price for extending the rights: the creator confirms it and sends the addendum
  if (deal.extensionQuoted && !notes.length && !reading.questions.length && (reading.affirms || reading.acceptedOption || reading.intent === 'accept') && !reading.pending && !reading.hypothetical && !sig.has('stall')) {
    const what = deal.extensionQuoted
    deal.extensionQuoted = null
    return out('FOLLOWUP', { notes: ['extension_go'], escalate: [`The brand said yes to the extension I priced (${what}). Confirm it and send the addendum.`] })
  }
  if (!notes.length && !reading.questions.length) {
    if (reading.gratitude || sig.has('stall') || sig.has('thanks') || reading.intent === 'accept' || reading.acceptedOption) return out('WAIT', { reasons: ['nothing to answer'] })
    // a priced change is waiting for an answer and this is neither a yes, a no nor a figure ("is that the best you
    // can do?", "that is a lot"): the price for the change is repeated, and so is the way back to the original terms
    if (deal.amendFloor !== null && deal.lastProposal?.length) return out('REPLY', { options: deal.lastProposal, notes: ['amend_firm'], reasons: ['change still priced as quoted'] })
    // We cannot tell what this is. The creator gets it; the brand gets a line saying so, never silence, and
    // nothing in that line commits to anything. A third such message in a row is held without a reply.
    if (reading.goodNews) return out('FOLLOWUP', { notes: ['good_news'] })
    if (deal.unknownCount >= MAX_UNKNOWN) return hold('message on an agreed deal that needs a person')
    deal.unknownCount++
    const why = 'message on an agreed deal that needs a person'
    return out('FOLLOWUP', { notes: ['passed_on'], reasons: [why], escalate: [why] })
  }
  deal.unknownCount = 0
  const missing = REQUIRED_DETAILS.filter(k => !deal.details[k])
  const asks = !c.contractSent && missing.length && c.asked < MAX_DETAIL_ASKS ? missing : []
  // the last missing detail has just arrived: say what happens next
  if (!missing.length && !c.contractSent && notes.length === 1 && notes[0] === 'details_thanks' && REQUIRED_DETAILS.some(k => !before.details[k])) notes[0] = 'details_done'
  if (asks.length) c.asked++
  if (c.contentApproved && c.paid && deal.status !== 'complete') { deal.status = 'complete'; events.push('deal_complete') }
  return out('FOLLOWUP', { notes, asks, events, escalate, options: restate ? [agreed] : [], money })
}

const MAX_NUDGES = 2

/**
 * The brand has gone quiet. Returns a reminder to send, or null when there is nothing to chase
 * (no proposal on the table, the deal is closed, or we have already reminded twice).
 * The host calls this on its own schedule, for example three working days after our last email.
 */
export function nudge(dealIn: Deal): { decision: Decision, deal: Deal } | null {
  const deal = structuredClone(dealIn)
  const base: Decision = { action: 'REPLY', options: [], final: false, clarify: [], changes: [], ask: null, rateQuote: null, reasons: ['reminder'], notes: [], asks: [], events: [], escalate: [], amendment: false }
  if (deal.nudges >= MAX_NUDGES) return null
  if (deal.status === 'open' && deal.lastProposal) {
    deal.nudges++
    deal.log.push('REPLY: reminder')
    return { deal, decision: { ...base, options: deal.lastProposal, notes: ['reminder'] } }
  }
  if (deal.status === 'agreed' && deal.closing && !deal.closing.contractSent) {
    const missing = REQUIRED_DETAILS.filter(k => !deal.details[k])
    if (!missing.length) return null
    deal.nudges++
    deal.log.push('FOLLOWUP: reminder for details')
    return { deal, decision: { ...base, action: 'FOLLOWUP', notes: ['reminder'], asks: missing } }
  }
  const c = deal.closing
  const t = deal.agreed?.terms
  if (deal.status === 'agreed' && c && t && c.contractSigned && t.upfrontPct > 0 && !c.depositPaid && !c.paid && !(c.paidSoFar ?? 0)) {
    // the agreement is signed and the upfront share has not been reported paid: one polite reminder
    const dep = Math.round(t.totalFee * t.upfrontPct) / 100
    deal.nudges++
    deal.log.push('FOLLOWUP: reminder for the upfront payment')
    return { deal, decision: { ...base, action: 'FOLLOWUP', notes: ['deposit_due'], money: { paid: 0, fee: t.totalFee, due: t.totalFee, dep, netDays: t.netDays } } }
  }
  return null
}
