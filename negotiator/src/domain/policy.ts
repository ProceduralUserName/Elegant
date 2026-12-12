/** Everything the creator decides once. The engine never goes outside it. */
export interface Policy {
  rateCard: {
    basePerVideo: number
    livePerStream: number
    /** Each is a fraction of the base fee per 30 days, e.g. 0.2 = +20% per 30 days. */
    usagePer30: number
    sparkPer30: number
    exclusivityPer30: number
    /** Longest duration that is priced; longer (incl. perpetual) is priced as this many days. */
    pricedDaysCap: number
    rushPct: number
    rushThresholdDays: number
    includedRevisions: number
    extraRevisionFee: number
  }
  /** Rough exchange rates the creator keeps on file: US dollars per one unit, keyed 'yen', 'euros', 'pounds'. Used only to say what a foreign figure comes to; every offer stays in dollars. */
  fx?: Record<string, number>
  limits: {
    /** The longest period the videos of one deal may be spread over at the brand's request. Default 90 days. */
    maxSpreadDays?: number
    minVideos: number
    maxVideos: number
    maxLiveStreams: number
    maxUsageDays: number
    maxSparkDays: number
    maxExclusivityDays: number
    maxRevisions: number
    minTurnaroundDays: number
    minUpfrontPct: number
    maxNetDays: number
    blockedCategories: string[]
    blockedBrands: string[]
  }
  /** What we propose for terms the brand did not mention. */
  defaults: {
    upfrontPct: number
    netDays: number
  }
  strategy: {
    /** Opening ask as a multiple of rate-card cost. */
    anchorRatio: number
    /** Walk-away. Nothing is ever offered or accepted below this. */
    floorRatio: number
    /** A first offer at or above this is taken without haggling. */
    autoAcceptRatio: number
    maxRounds: number
    /** <1 holds firm early and concedes late. */
    beta: number
    /** Smallest concession per round, as a fraction of (anchor - floor). */
    minStepShare: number
    /** How much of the brand's movement we match. */
    reciprocity: number
    allowCommissionTradeoff: boolean
    /** Share of the cash fee that must stay guaranteed in a commission hybrid. */
    minCashShare: number
    /** How much of a free product's stated value counts as payment (0..1). */
    productValueCredit: number
    /** Discount applied to projected commission earnings (0..1). */
    commissionConfidence: number
  }
  /** Expected sales per video by product category, used to value commission. */
  gmvPerVideo: Record<string, number>
}

export function defaultPolicy(overrides: Partial<Policy['rateCard']> = {}): Policy {
  return {
    rateCard: {
      basePerVideo: 500,
      livePerStream: 800,
      usagePer30: 0.2,
      sparkPer30: 0.25,
      exclusivityPer30: 0.3,
      pricedDaysCap: 365,
      rushPct: 0.25,
      rushThresholdDays: 5,
      includedRevisions: 1,
      extraRevisionFee: 50,
      ...overrides
    },
    limits: {
      minVideos: 1,
      maxVideos: 8,
      maxLiveStreams: 4,
      maxUsageDays: 365,
      maxSparkDays: 180,
      maxExclusivityDays: 90,
      maxRevisions: 3,
      minTurnaroundDays: 3,
      minUpfrontPct: 50,
      maxNetDays: 30,
      blockedCategories: ['gambling', 'vape', 'tobacco', 'weapons'],
      blockedBrands: []
    },
    defaults: { upfrontPct: 50, netDays: 30 },
    strategy: {
      anchorRatio: 1.3,
      floorRatio: 0.85,
      autoAcceptRatio: 1.1,
      maxRounds: 3,
      beta: 1,
      minStepShare: 0.1,
      reciprocity: 0.6,
      allowCommissionTradeoff: true,
      minCashShare: 0.6,
      productValueCredit: 0.3,
      commissionConfidence: 0.5
    },
    gmvPerVideo: { default: 800 }
  }
}
