/**
 * The decision. Plain code, no model: given the deal so far, what the email said, and the
 * creator's policy, choose the action and every number in it.
 */
import type { Deal, Option } from '../domain/deal.ts'
import type { Policy } from '../domain/policy.ts'
import { TERM_KEYS, mergeTerms, type Terms } from '../domain/terms.ts'
import type { Reading, Unresolved } from '../reader/types.ts'
import { clamp, type Change } from './constraints.ts'
import { buildOptions } from './counter.ts'
import { nextAsk } from './strategy.ts'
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

export interface Decision {
  action: Action
  options: Option[]
  final: boolean
  clarify: Unresolved[]
  /** Limits applied to what the brand asked for. */
  changes: Change[]
  ask: number | null
  rateQuote: { perVideo: number, perLive: number } | null
  reasons: string[]
}

const MATERIAL = new Set<Unresolved['key']>(['videos', 'liveStreams', 'totalFee', 'feeBasis', 'option', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'commissionPct'])
const MAX_CLARIFICATIONS = 2
const MAX_CONFIRMATIONS = 2

export function decide(dealIn: Deal, reading: Reading, policy: Policy): { decision: Decision, deal: Deal } {
  const deal = structuredClone(dealIn)
  const S = policy.strategy
  const out = (action: Action, extra: Partial<Decision> = {}): { decision: Decision, deal: Deal } => {
    const decision: Decision = { action, options: [], final: false, clarify: [], changes: [], ask: null, rateQuote: null, reasons: [], ...extra }
    deal.log.push(`${action}${decision.reasons.length ? ': ' + decision.reasons.join(', ') : ''}`)
    return { decision, deal }
  }

  if (deal.status !== 'open' && deal.status !== 'escalated') return out('WAIT', { reasons: [`deal is ${deal.status}`] })
  if (reading.scam.length) {
    deal.status = 'spam'
    return out('IGNORE', { reasons: reading.scam.map(s => `scam: ${s}`) })
  }
  const blocked = policy.limits.blockedCategories.includes(deal.category)
    || (deal.brandName !== null && policy.limits.blockedBrands.some(b => b.toLowerCase() === deal.brandName!.toLowerCase()))
  if (blocked) {
    deal.status = 'declined'
    return out('DECLINE', { reasons: ['blocked brand or category'] })
  }
  if (reading.intent === 'reject') {
    deal.status = 'lost'
    return out('CLOSE', { reasons: ['brand withdrew'] })
  }

  // ── what is the brand's position now? ──
  const stated: Partial<Terms> = {}
  for (const k of TERM_KEYS) if (reading.terms[k]) stated[k] = reading.terms[k]!.value
  const proposal = deal.lastProposal
  const clarify = reading.unresolved.filter(u => MATERIAL.has(u.key))

  let picked: Option | null = null
  if (reading.acceptedOption && proposal) {
    picked = proposal.find(o => o.label === reading.acceptedOption) ?? (proposal.length === 1 ? proposal[0]! : null)
    if (!picked && !clarify.some(u => u.key === 'option')) clarify.push({ key: 'option', kind: 'ambiguous', candidates: [], evidence: '' })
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
  if (deliverablesChanged && !feeStated) offered.totalFee = null
  deal.position = offered
  if (reading.budgetMax) deal.budgetMax = reading.budgetMax.value
  if (reading.contactName && !deal.contactName) deal.contactName = reading.contactName

  const anythingStated = Object.keys(stated).length > 0 || feeStated || reading.budgetMax !== null

  if (clarify.length) {
    if (deal.clarifyCount >= MAX_CLARIFICATIONS) {
      deal.status = 'escalated'
      return out('ESCALATE', { clarify, reasons: ['still unclear after asking twice'] })
    }
    deal.clarifyCount++
    return out('CLARIFY', { clarify, reasons: clarify.map(u => `${u.key} ${u.kind}`) })
  }

  // ── a clean yes to one of our options ──
  if (picked && !deliverablesChanged && TERM_KEYS.every(k => stated[k] === undefined || stated[k] === picked!.terms[k])
    && (!reading.feePerVideo || reading.feePerVideo.value * picked.terms.videos === picked.terms.totalFee)) {
    deal.status = 'agreed'
    deal.agreed = picked
    return out('ACCEPT', { options: [picked], reasons: [`brand accepted option ${picked.label}`] })
  }

  const full = resolve(offered, policy)
  if (!full) {
    if (!anythingStated && proposal) return out(reading.questions.length ? 'REPLY' : 'WAIT', { options: proposal })
    return out('INFO', {
      rateQuote: { perVideo: niceCeil(S.anchorRatio * policy.rateCard.basePerVideo), perLive: niceCeil(S.anchorRatio * policy.rateCard.livePerStream) },
      reasons: ['no deliverables stated']
    })
  }
  // nothing new from them and our proposal is on the table: do not bid against ourselves
  if (proposal && !anythingStated && !picked) return out(reading.questions.length ? 'REPLY' : 'WAIT', { options: proposal })

  const cashOffered = offered.totalFee !== null
  const { terms: request, changes } = clamp(full, policy)
  const r = ratio(full, policy, deal.category)
  const brandMove = cashOffered && deal.lastBrandRatio !== null ? r - deal.lastBrandRatio : 0
  let ask = deal.finalSent ? S.floorRatio : nextAsk(deal.lastAsk, deal.round, brandMove, policy)
  const threshold = Math.max(S.floorRatio, Math.min(ask, S.autoAcceptRatio))
  const acceptable = cashOffered && changes.length === 0 && r >= threshold && full.totalFee >= minCash(full, policy)

  if (acceptable) {
    const option: Option = { label: 'A', kind: 'confirm', terms: full, cost: cost(full, policy), ratio: r }
    // A deal only closes on terms we have written out in full and the brand has said yes to.
    // Their own offer is never accepted straight from our reading of it: we restate it first.
    if (deal.confirmCount >= MAX_CONFIRMATIONS) {
      deal.status = 'escalated'
      return out('ESCALATE', { options: [option], ask, reasons: ['terms restated twice without a clear yes'] })
    }
    deal.confirmCount++
    deal.lastProposal = [option]
    return out('CONFIRM', { options: [option], ask, reasons: [`offer at ${r.toFixed(2)} of rate card, threshold ${threshold.toFixed(2)}: confirming exact terms`] })
  }

  if (deal.finalSent) {
    deal.status = 'declined'
    return out('DECLINE', { ask, reasons: ['below floor after final offer'] })
  }

  const final = deal.round >= S.maxRounds
  const build = (at: number) => buildOptions({
    request,
    ask: at,
    category: deal.category,
    budget: deal.budgetMax ?? (cashOffered ? full.totalFee : null),
    feeFloor: cashOffered && changes.length > 0 ? full.totalFee : 0,
    alternatives: !final
  }, policy)
  let options = build(ask)
  // A counter that repeats our last price reads as not listening. When the package is the same,
  // step the ask down until the price visibly moves, never past the floor.
  const before = proposal?.[0]
  const samePackage = before && TERM_KEYS.every(k => k === 'totalFee' || before.terms[k] === options[0]!.terms[k])
  if (samePackage && anythingStated) {
    while (options[0]!.terms.totalFee >= before.terms.totalFee && ask > S.floorRatio + 1e-9) {
      ask = Math.max(S.floorRatio, ask - 0.01)
      options = build(ask)
    }
  }
  deal.round++
  deal.lastAsk = ask
  deal.lastProposal = options
  deal.finalSent = final
  if (cashOffered) deal.lastBrandRatio = r
  return out('COUNTER', { options, final, changes, ask, reasons: [cashOffered ? `offer at ${r.toFixed(2)}, asking ${ask.toFixed(2)}` : `opening at ${ask.toFixed(2)}`] })
}
