/**
 * Every thread recorded from play-testing (test/corpus/play) is run through the current code, and the things
 * that must hold in any thread are checked: nothing throws, a confirmed price is never followed by a higher
 * counter for the same package, and a deal is agreed only after its exact terms were written out to the brand.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { replay } from '../sim/replay.ts'

const dir = new URL('./corpus/play/', import.meta.url)
const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort()

describe('recorded play-test threads', () => {
  it('there are recorded threads to replay', () => expect(files.length).toBeGreaterThanOrEqual(13))

  for (const file of files) {
    it(`${file}: no price rises for the same package, and no agreement without the terms in writing`, async () => {
      const emails = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as string[]
      const { steps, store } = await replay(emails)
      expect(steps.length).toBe(emails.length)
      const lowest = new Map<string, number>()
      let written = false
      for (const [i, s] of steps.entries()) {
        // a repeat booking after a finished deal is a new negotiation with its own prices
        if (i > 0 && steps[i - 1]!.status === 'complete' && s.status === 'open') lowest.clear()
        if (s.status === 'open') {
          for (const o of s.offers) {
            const seen = lowest.get(o.pkg)
            // a counter of ours for a package we have already priced is never above that earlier price
            if (seen !== undefined) expect(o.fee, `${file} email ${i + 1}`).toBeLessThanOrEqual(seen)
            lowest.set(o.pkg, Math.min(seen ?? Infinity, o.fee))
          }
        }
        if (s.offers.length) written = true
        if (s.events.includes('deal_agreed')) expect(written, `${file} email ${i + 1}: agreed before any terms were written out`).toBe(true)
      }
      const deal = store.deals()[0]?.deal
      if (deal?.agreed) expect(deal.agreed.terms.totalFee).toBeGreaterThan(0)
    })
  }
})
