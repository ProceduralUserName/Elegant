/** Sentinel for "in perpetuity", in days. */
export const PERPETUAL = 36500

export const TERM_KEYS = [
  'videos',
  'liveStreams',
  'totalFee',
  'commissionPct',
  'productValue',
  'usageRightsDays',
  'sparkAdsDays',
  'exclusivityDays',
  'revisions',
  'turnaroundDays',
  'upfrontPct',
  'netDays'
] as const

export type TermKey = (typeof TERM_KEYS)[number]

/** Terms as a brand has stated them. null = not stated. */
export type Terms = Record<TermKey, number | null>

/** Fully resolved terms: every field has a value. This is what gets priced and agreed. */
export type FullTerms = Record<TermKey, number>

export function emptyTerms(): Terms {
  return Object.fromEntries(TERM_KEYS.map(k => [k, null])) as Terms
}

/** Later statements override earlier ones; unstated fields keep their earlier value. */
export function mergeTerms(base: Terms, update: Partial<Terms>): Terms {
  const out = { ...base }
  for (const k of TERM_KEYS) {
    const v = update[k]
    if (v !== null && v !== undefined) out[k] = v
  }
  return out
}

export function money(n: number): string {
  const rounded = Math.round(n * 100) / 100
  return '$' + rounded.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
    maximumFractionDigits: 2
  })
}

export function days(n: number): string {
  if (n >= PERPETUAL) return 'in perpetuity'
  return n === 1 ? '1 day' : `${n} days`
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`
}

export const TERM_LABEL: Record<TermKey, string> = {
  videos: 'number of videos',
  liveStreams: 'number of live streams',
  totalFee: 'fee',
  commissionPct: 'commission',
  productValue: 'product value',
  usageRightsDays: 'usage rights',
  sparkAdsDays: 'Spark Ads access',
  exclusivityDays: 'exclusivity',
  revisions: 'revisions',
  turnaroundDays: 'turnaround',
  upfrontPct: 'upfront payment',
  netDays: 'payment terms'
}
