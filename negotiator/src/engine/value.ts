import type { Policy } from '../domain/policy.ts'
import type { FullTerms, Terms } from '../domain/terms.ts'

/** Fill unstated terms with the creator's defaults. Returns null when no deliverable is known. */
export function resolve(t: Terms, policy: Policy): FullTerms | null {
  const videos = t.videos ?? 0
  const liveStreams = t.liveStreams ?? 0
  if (videos + liveStreams <= 0) return null
  return {
    videos,
    liveStreams,
    totalFee: t.totalFee ?? 0,
    commissionPct: t.commissionPct ?? 0,
    productValue: t.productValue ?? 0,
    usageRightsDays: t.usageRightsDays ?? 0,
    sparkAdsDays: t.sparkAdsDays ?? 0,
    exclusivityDays: t.exclusivityDays ?? 0,
    revisions: t.revisions ?? policy.rateCard.includedRevisions,
    turnaroundDays: t.turnaroundDays ?? Math.max(14, policy.rateCard.rushThresholdDays),
    upfrontPct: t.upfrontPct ?? policy.defaults.upfrontPct,
    netDays: t.netDays ?? policy.defaults.netDays
  }
}

/** What the rate card says this exact package should cost. */
export function cost(t: FullTerms, policy: Policy): number {
  const rc = policy.rateCard
  const base = rc.basePerVideo * t.videos + rc.livePerStream * t.liveStreams
  const priced = (d: number) => Math.min(d, rc.pricedDaysCap) / 30
  const multiplier = 1
    + rc.usagePer30 * priced(t.usageRightsDays)
    + rc.sparkPer30 * priced(t.sparkAdsDays)
    + rc.exclusivityPer30 * priced(t.exclusivityDays)
    + (t.turnaroundDays < rc.rushThresholdDays ? rc.rushPct : 0)
  return base * multiplier + rc.extraRevisionFee * Math.max(0, t.revisions - rc.includedRevisions)
}

/** Credited value of the non-cash parts: projected commission and free product. */
export function nonCash(t: FullTerms, policy: Policy, category: string): number {
  const gmv = policy.gmvPerVideo[category] ?? policy.gmvPerVideo.default ?? 0
  return t.commissionPct / 100 * gmv * t.videos * policy.strategy.commissionConfidence
    + t.productValue * policy.strategy.productValueCredit
}

export function value(t: FullTerms, policy: Policy, category: string): number {
  return t.totalFee + nonCash(t, policy, category)
}

export function ratio(t: FullTerms, policy: Policy, category: string): number {
  const c = cost(t, policy)
  return c > 0 ? value(t, policy, category) / c : 0
}

/** Round a fee up to a tidy number, so rounding never takes us below the ask. */
export function niceCeil(n: number): number {
  if (n <= 0) return 0
  const step = n < 200 ? 5 : n < 2000 ? 25 : 50
  return Math.ceil(n / step - 1e-9) * step
}

/** Least cash that must be guaranteed for this package, whatever the non-cash parts are worth. */
export function minCash(t: FullTerms, policy: Policy): number {
  return policy.strategy.minCashShare * policy.strategy.floorRatio * cost(t, policy)
}
