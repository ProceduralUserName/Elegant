import type { Option } from '../domain/deal.ts'
import type { Policy } from '../domain/policy.ts'
import type { FullTerms } from '../domain/terms.ts'
import { cost, minCash, niceCeil, nonCash, ratio } from './value.ts'

/** Price one package at the given ask. The fee is rounded up, so the option's ratio is never below the ask. */
export function priceOption(kind: Option['kind'], terms: FullTerms, ask: number, policy: Policy, category: string, feeFloor = 0): Option {
  const c = cost(terms, policy)
  const fee = Math.max(niceCeil(ask * c - nonCash(terms, policy, category)), niceCeil(minCash(terms, policy)), feeFloor)
  const t = { ...terms, totalFee: fee }
  return { label: '', kind, terms: t, cost: c, ratio: ratio(t, policy, category) }
}

export interface CounterInput {
  /** The package the brand asked for, already inside the creator's limits. */
  request: FullTerms
  ask: number
  category: string
  /** The most the brand has said it can spend, if known. */
  budget: number | null
  /** Never quote less than this for option A (the brand already offered it). */
  feeFloor: number
  alternatives: boolean
  /** The brand has said it does not do commission. */
  noCommission?: boolean
}

/**
 * Up to three options at the same ask:
 *  A  the package as requested
 *  B  a leaner package that fits the brand's budget (or gets as close as the limits allow)
 *  C  less cash, more commission
 */
export function buildOptions(input: CounterInput, policy: Policy): Option[] {
  const { request, ask, category } = input
  const price = (kind: Option['kind'], t: FullTerms, floor = 0) => priceOption(kind, t, ask, policy, category, floor)
  const options: Option[] = [price('full', request, input.feeFloor)]
  const a = options[0]!

  if (input.alternatives && input.budget !== null && a.terms.totalFee > input.budget) {
    const lean = fitBudget(request, input.budget, t => price('budget', t), policy)
    if (lean && lean.terms.totalFee < a.terms.totalFee) options.push(lean)
  }

  const gmv = policy.gmvPerVideo[category] ?? policy.gmvPerVideo.default ?? 0
  if (input.alternatives && !input.noCommission && policy.strategy.allowCommissionTradeoff && request.videos > 0 && gmv > 0) {
    const commissionPct = Math.min(30, Math.max(request.commissionPct + 10, 15))
    const hybrid = price('hybrid', { ...request, commissionPct })
    if (hybrid.terms.totalFee <= a.terms.totalFee * 0.9) options.push(hybrid)
  }
  options.forEach((o, i) => { o.label = 'ABC'[i]! })
  return options
}

function fitBudget(request: FullTerms, budget: number, price: (t: FullTerms) => Option, policy: Policy): Option | null {
  const steps: ((t: FullTerms) => FullTerms | null)[] = [
    t => t.exclusivityDays > 0 ? { ...t, exclusivityDays: 0 } : null,
    t => t.sparkAdsDays > 0 ? { ...t, sparkAdsDays: 0 } : null,
    t => t.usageRightsDays > 30 ? { ...t, usageRightsDays: 30 } : null,
    t => t.usageRightsDays > 0 ? { ...t, usageRightsDays: 0 } : null,
    t => t.revisions > policy.rateCard.includedRevisions ? { ...t, revisions: policy.rateCard.includedRevisions } : null,
    t => t.liveStreams > 0 && t.videos + t.liveStreams > 1 ? { ...t, liveStreams: t.liveStreams - 1 } : null,
    t => t.videos > Math.max(1, policy.limits.minVideos) ? { ...t, videos: t.videos - 1 } : null
  ]
  let current = request
  let last: Option | null = null
  for (const step of steps) {
    for (;;) {
      const next = step(current)
      if (!next) break
      current = next
      last = price(current)
      if (last.terms.totalFee <= budget) return last
    }
  }
  return last
}
