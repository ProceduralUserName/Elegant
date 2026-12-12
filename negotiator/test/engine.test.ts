import { describe, expect, it } from 'vitest'
import { newDeal, type Deal } from '../src/domain/deal.ts'
import { defaultPolicy } from '../src/domain/policy.ts'
import { PERPETUAL, type FullTerms } from '../src/domain/terms.ts'
import { clamp, violations } from '../src/engine/constraints.ts'
import { buildOptions } from '../src/engine/counter.ts'
import { decide } from '../src/engine/engine.ts'
import { curveAsk, nextAsk } from '../src/engine/strategy.ts'
import { cost, minCash, ratio, resolve } from '../src/engine/value.ts'
import { emptyReading, type Reading } from '../src/reader/types.ts'

const policy = defaultPolicy()
const S = policy.strategy

function terms(over: Partial<FullTerms> = {}): FullTerms {
  return { ...resolve({ videos: 2, liveStreams: null, totalFee: null, commissionPct: null, productValue: null, usageRightsDays: null, sparkAdsDays: null, exclusivityDays: null, revisions: null, turnaroundDays: null, upfrontPct: null, netDays: null }, policy)!, ...over }
}

function reading(over: Partial<Reading> & { stated?: Partial<FullTerms> } = {}): Reading {
  const r = { ...emptyReading(), intent: 'offer' as const, ...over }
  for (const [k, v] of Object.entries(over.stated ?? {})) r.terms[k as keyof FullTerms] = { value: v, evidence: '', basis: 'explicit' }
  return r
}

describe('value', () => {
  it('prices rights on top of the base rate', () => {
    expect(cost(terms(), policy)).toBe(1000)
    expect(cost(terms({ usageRightsDays: 30 }), policy)).toBe(1200)
    expect(cost(terms({ usageRightsDays: PERPETUAL }), policy)).toBe(cost(terms({ usageRightsDays: policy.rateCard.pricedDaysCap }), policy))
  })
  it('ratio is cash plus credited extras over rate-card cost', () => {
    expect(ratio(terms({ totalFee: 1000 }), policy, 'default')).toBeCloseTo(1)
    expect(ratio(terms({ totalFee: 1000, commissionPct: 10 }), policy, 'default')).toBeGreaterThan(1)
  })
})

describe('limits', () => {
  it('clamps every term to the creator limits and reports what moved', () => {
    const { terms: t, changes } = clamp(terms({ usageRightsDays: PERPETUAL, exclusivityDays: 400, upfrontPct: 0, netDays: 90, revisions: 9 }), policy)
    expect(violations(t, policy)).toEqual([])
    expect(changes.map(c => c.key).sort()).toEqual(['exclusivityDays', 'netDays', 'revisions', 'upfrontPct', 'usageRightsDays'])
  })
})

describe('concession strategy', () => {
  it('starts at the anchor, never rises, never goes under the floor, ends on the floor', () => {
    let ask: number | null = null
    const asks: number[] = []
    for (let round = 0; round <= S.maxRounds; round++) {
      ask = nextAsk(ask, round, 0.05, policy)
      asks.push(ask)
    }
    expect(asks[0]).toBe(S.anchorRatio)
    expect(asks.at(-1)).toBe(S.floorRatio)
    for (let i = 1; i < asks.length; i++) {
      expect(asks[i]!).toBeLessThanOrEqual(asks[i - 1]!)
      expect(asks[i]!).toBeGreaterThanOrEqual(S.floorRatio)
      expect(asks[i]!).toBeGreaterThanOrEqual(curveAsk(i, policy) - 1e-9)
    }
  })
})

describe('counter options', () => {
  it('every option is worth at least the ask and keeps the cash minimum', () => {
    for (const ask of [S.anchorRatio, 1.1, 1, S.floorRatio]) {
      for (const request of [terms(), terms({ videos: 5, usageRightsDays: 90, sparkAdsDays: 60, exclusivityDays: 30, commissionPct: 15, productValue: 129 }), terms({ videos: 1, liveStreams: 2 })]) {
        const options = buildOptions({ request, ask, category: 'default', budget: 600, feeFloor: 0, alternatives: true }, policy)
        expect(options[0]!.kind).toBe('full')
        for (const o of options) {
          expect(o.ratio).toBeGreaterThanOrEqual(ask - 1e-9)
          expect(o.terms.totalFee).toBeGreaterThanOrEqual(minCash(o.terms, policy) - 1e-9)
          expect(violations(o.terms, policy)).toEqual([])
        }
      }
    }
  })
})

describe('decide', () => {
  const offer = (deal: Deal, stated: Partial<FullTerms>, over: Partial<Reading> = {}) => decide(deal, reading({ stated, ...over }), policy)

  it('ignores scams', () => {
    const { decision, deal } = decide(newDeal('d'), reading({ scam: ['gift cards'], stated: { videos: 1, totalFee: 9000 } }), policy)
    expect(decision.action).toBe('IGNORE')
    expect(deal.status).toBe('spam')
  })

  it('asks instead of guessing when something material is unresolved', () => {
    const r = reading({ stated: { videos: 3 }, unresolved: [{ key: 'feeBasis', kind: 'ambiguous', candidates: [500], evidence: '' }] })
    expect(decide(newDeal('d'), r, policy).decision.action).toBe('CLARIFY')
  })

  it('hands over to the creator after asking twice', () => {
    const r = reading({ stated: { videos: 3 }, unresolved: [{ key: 'feeBasis', kind: 'ambiguous', candidates: [500], evidence: '' }] })
    let deal = newDeal('d')
    const actions: string[] = []
    for (let i = 0; i < 3; i++) { const out = decide(deal, r, policy); deal = out.deal; actions.push(out.decision.action) }
    expect(actions).toEqual(['CLARIFY', 'CLARIFY', 'ESCALATE'])
  })

  it('never accepts the brand\'s own offer directly: it restates the terms and waits for a yes', () => {
    const first = offer(newDeal('d'), { videos: 2, totalFee: 5000 })
    expect(first.decision.action).toBe('CONFIRM')
    expect(first.deal.status).toBe('open')
    const yes = decide(first.deal, reading({ intent: 'accept', acceptedOption: 'ANY' }), policy)
    expect(yes.decision.action).toBe('ACCEPT')
    expect(yes.deal.agreed!.terms.totalFee).toBe(5000)
    expect(yes.deal.agreed!.terms.videos).toBe(2)
  })

  it('a yes with a changed term is not a yes', () => {
    const first = offer(newDeal('d'), { videos: 2, totalFee: 600 })
    expect(first.decision.action).toBe('COUNTER')
    const a = first.decision.options[0]!
    const out = decide(first.deal, reading({ intent: 'accept', acceptedOption: 'A', stated: { usageRightsDays: 365 } }), policy)
    expect(out.decision.action).not.toBe('ACCEPT')
    expect(out.decision.options[0]!.terms.usageRightsDays).toBe(365)
    expect(out.decision.options[0]!.terms.totalFee).toBeGreaterThan(a.terms.totalFee)
  })

  it('counters a low offer, moves its price each round, and never goes under the floor', () => {
    let deal = newDeal('d')
    let fee = 300
    const fees: number[] = []
    const after: string[] = []
    for (let i = 0; i < 12; i++) {
      const out = offer(deal, i === 0 ? { videos: 2, totalFee: fee } : { totalFee: fee }, { intent: 'counter' })
      deal = out.deal
      if (out.decision.action !== 'COUNTER') {
        // the final offer is held twice before we step back
        after.push(out.decision.action)
        if (out.decision.action === 'DECLINE') break
        expect(out.decision.options[0]!.terms.totalFee).toBe(fees.at(-1))
        fee += 10
        continue
      }
      const a = out.decision.options[0]!
      expect(a.ratio).toBeGreaterThanOrEqual(S.floorRatio - 1e-9)
      fees.push(a.terms.totalFee)
      fee += 10
    }
    expect(fees.length).toBe(S.maxRounds + 1)
    for (let i = 1; i < fees.length; i++) expect(fees[i]!).toBeLessThan(fees[i - 1]!)
    expect(after).toEqual(['REPLY', 'REPLY', 'DECLINE'])
    expect(deal.status).toBe('declined')
  })

  it('applies limits to what the brand asks and says so', () => {
    const out = offer(newDeal('d'), { videos: 1, totalFee: 100000, usageRightsDays: PERPETUAL })
    expect(out.decision.action).toBe('COUNTER')
    expect(out.decision.changes.map(c => c.key)).toContain('usageRightsDays')
    expect(violations(out.decision.options[0]!.terms, policy)).toEqual([])
  })

  it('drops a fee that was quoted for a different number of videos', () => {
    const first = offer(newDeal('d'), { videos: 1, totalFee: 5000 })
    expect(first.decision.action).toBe('CONFIRM')
    const more = decide(first.deal, reading({ intent: 'counter', stated: { videos: 8 } }), policy)
    expect(more.decision.action).toBe('COUNTER')
    expect(more.decision.options[0]!.terms.totalFee).toBeGreaterThan(5000)
  })

  it('closes when the brand walks away, stays quiet on small talk, and reopens only on concrete terms', () => {
    const out = decide(newDeal('d'), reading({ intent: 'reject' }), policy)
    expect(out.decision.action).toBe('CLOSE')
    expect(out.deal.status).toBe('lost')
    const idle = decide(out.deal, reading({}), policy)
    expect(idle.decision.action).toBe('WAIT')
    const back = decide(idle.deal, reading({ stated: { videos: 1, totalFee: 9999 } }), policy)
    expect(back.decision.action).toBe('CONFIRM')
    expect(back.deal.status).toBe('open')
  })
})
