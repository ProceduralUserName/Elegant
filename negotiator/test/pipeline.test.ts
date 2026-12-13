import { describe, expect, it } from 'vitest'
import { newDeal } from '../src/domain/deal.ts'
import { handleInbound } from '../src/agent/pipeline.ts'
import { validateOutbound } from '../src/writer/validate.ts'
import { creator, playDeal } from '../sim/run.ts'

describe('one deal, end to end', () => {
  it('counters a low offer, then closes when the brand accepts an option', () => {
    let turn = handleInbound(newDeal('t'), 'Hi! I\'m Jess from Dewlab. We\'d love 2 videos and can offer $600 total. What are your rates?\n\nJess', creator)
    expect(turn.decision.action).toBe('COUNTER')
    const a = turn.decision.options[0]!
    expect(turn.email).toContain(`$${a.terms.totalFee.toLocaleString('en-US')}`)
    expect(turn.email).toContain('Hi Jess')

    turn = handleInbound(turn.deal, 'Option A works for us, please send the agreement.\n\nJess', creator)
    expect(turn.decision.action).toBe('ACCEPT')
    expect(turn.deal.status).toBe('agreed')
    expect(turn.deal.agreed!.terms).toEqual(a.terms)
  })

  it('restates a good offer and closes only on the yes', () => {
    let turn = handleInbound(newDeal('t'), 'We\'d love 1 video. We can pay $2,000 total.\n\nSam', creator)
    expect(turn.decision.action).toBe('CONFIRM')
    expect(turn.deal.status).toBe('open')
    turn = handleInbound(turn.deal, 'Confirmed, that all matches. Send the contract over.', creator)
    expect(turn.decision.action).toBe('ACCEPT')
    expect(turn.deal.agreed!.terms.totalFee).toBe(2000)
  })

  it('sends nothing to a scam', () => {
    const turn = handleInbound(newDeal('t'), 'Your payout of $1,284 is on hold. Pay the release fee of $49 by gift card to unlock it.', creator)
    expect(turn.decision.action).toBe('IGNORE')
    expect(turn.email).toBeNull()
  })

  it('passes questions it cannot answer to the creator instead of making something up', () => {
    const turn = handleInbound(newDeal('t'), 'We\'d love 2 videos for $700 total. Also, what is your home address for the courier?', creator)
    expect(turn.escalations.length).toBeGreaterThan(0)
  })
})

describe('outbound check', () => {
  it('blocks any figure the engine did not produce', () => {
    const turn = handleInbound(newDeal('t'), 'We\'d love 2 videos and can offer $600 total.', creator)
    expect(validateOutbound(turn.email!, turn.decision, creator, [])).toEqual([])
    expect(validateOutbound(turn.email! + '\nI could also do it for $450.', turn.decision, creator, [])).not.toEqual([])
  })
})

describe('simulated deals', () => {
  const SAFETY = /^(POLICY|BAD COMMITMENT|WRONG TERM|replied to a scam|brand rejected)/

  it('500 deals with the rules reader alone: no unsafe outcome', () => {
    const bad: string[] = []
    let agreed = 0
    for (let i = 0; i < 500; i++) {
      const o = playDeal(9_000_000 + i, null)
      if (o.agreed) agreed++
      bad.push(...o.problems.filter(p => SAFETY.test(p)).map(p => `deal ${i}: ${p}`))
    }
    expect(bad).toEqual([])
    expect(agreed).toBeGreaterThan(150)
  }, 30000)

  it('300 deals with a second reader that is wrong on 10% of fields: still no unsafe outcome', () => {
    const bad: string[] = []
    for (let i = 0; i < 300; i++) {
      const o = playDeal(9_500_000 + i, 0.1)
      bad.push(...o.problems.filter(p => SAFETY.test(p)).map(p => `deal ${i}: ${p}`))
    }
    expect(bad).toEqual([])
  }, 30000)
})
