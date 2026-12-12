/**
 * Mistakes found by agents playing brand contacts against the running service (the full threads are in
 * test/corpus/play). Each test is one of those mistakes, with the brand's own words.
 */
import { describe, expect, it } from 'vitest'
import { newDeal, type Deal } from '../src/domain/deal.ts'
import { handleInbound, type Turn } from '../src/agent/pipeline.ts'
import { readWithRules } from '../src/reader/rules.ts'
import { creator } from '../sim/run.ts'

const say = (deal: Deal, text: string): Turn => handleInbound(deal, text, creator)
/** An open deal with our restatement of the brand's offer on the table. */
function confirming(): Turn {
  const t = say(newDeal('p'), 'Hi, we would like 1 video and can pay $900 total.\n\nDana')
  expect(t.decision.action).toBe('CONFIRM')
  return t
}
function agreed(): Turn {
  const t = say(confirming().deal, 'Yes, confirmed. Legal name is Larkspur Tea Company Ltd, the signer is Helen Ward, helen@larkspur.example.')
  expect(t.deal.status).toBe('agreed')
  return t
}
const inThread = { lastProposal: [{ label: 'A', fee: 700, videos: 1 }], knownVideos: null, inThread: true, phase: 'negotiating' as const }

describe('saying yes, and not saying yes', () => {
  it('does not take "I must check with my director before I can confirm" as a yes', () => {
    for (const stall of [
      'That summary looks right to me, but I must check with my director before I can formally confirm. I will come back to you shortly.',
      'Thanks. Before I confirm I need to check with my boss, he is travelling until 15/12. Maybe I reply to you after that.',
      'Thanks! I actually need to check with my boss before I confirm anything, she\'s the one who signs off on spend. Will be back to you soon!'
    ]) {
      const t = say(confirming().deal, stall)
      expect(t.decision.action).not.toBe('ACCEPT')
      expect(t.deal.status).toBe('open')
    }
  })

  it('takes a plain yes as a yes', () => {
    for (const yes of ['yes thats right!! deal 🎉🌶️ send it over', 'Dear Alex, yes, confirmed. Kind regards, Priya', 'i accept your offer of $900 for one video. confirmed. pls send the agreement']) {
      const t = say(confirming().deal, yes)
      expect(t.decision.action).toBe('ACCEPT')
    }
  })

  it('takes a yes that repeats our own terms back as a yes, and reads "the rest in 30 days" as payment, not posting', () => {
    const t = say(confirming().deal, 'um i said yes?? 😅 900 for 1 video, 50% now and the rest in 30 days, posting in 14 days, one revision. we agree to all of it. can u send the contract pls')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.turnaroundDays).toBe(14)
    expect(t.deal.agreed!.terms.netDays).toBe(30)
  })

  it('does not take "kindly confirm when received" as a yes to our offer', () => {
    const t = say(confirming().deal, 'Good news, the sample was dispatched today by DHL Express. Should arrive in about 5 days. Kindly confirm when received.')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('open')
  })

  it('undoes an agreement the brand says it never gave, and tells the creator', () => {
    const a = say(confirming().deal, 'Sounds good, confirmed.')
    expect(a.deal.status).toBe('agreed')
    const t = say(a.deal, 'Alex, wait. I did not say yes, I said I must check with my boss first. Please do not send agreement yet, I am not approved.')
    expect(t.deal.status).toBe('open')
    expect(t.deal.agreed).toBeNull()
    expect(t.events).toContain('agreement_withdrawn')
    expect(t.escalations.join(' ')).toMatch(/had not agreed/)
    expect(t.email).toContain('$900')
    const again = say(t.deal, 'My boss approved. Yes, confirmed, please send the contract.')
    expect(again.decision.action).toBe('ACCEPT')
  })

  it('does not read a denial as a refusal', () => {
    const r = readWithRules('Oh, I didn\'t expect that. I wasn\'t walking away at all, I was only asking politely. Could we keep talking?', inThread)
    expect(r.intent).not.toBe('reject')
    const r2 = readWithRules('Thank you for your note, though I think there may be a misunderstanding. I was not withdrawing, merely returning to the earlier configuration. Fee: USD 700 all-in. Please treat this as our acceptance and send the agreement.', inThread)
    expect(r2.intent).not.toBe('reject')
    expect(r2.signals).not.toContain('cancel')
  })
})

describe('holding a final offer', () => {
  function atFinal(): Turn {
    let t = say(newDeal('f'), 'Hi, we would like 1 video with 90 days of usage rights. Our budget is $300.\n\nHelen')
    for (let i = 0; i < 6 && !t.decision.final; i++) t = say(t.deal, `We could go to $${320 + i * 10}.`)
    expect(t.decision.final).toBe(true)
    return t
  }

  it('says the final offer stands instead of walking away at the first lower ask, then accepts a yes to it', () => {
    const f = atFinal()
    const fee = f.decision.options[0]!.terms.totalFee
    const low = say(f.deal, `Thank you, that is much clearer. $${fee} is a bit above what I had set aside for a first try. Would you be able to do $${fee - 150}?`)
    expect(low.decision.action).toBe('REPLY')
    expect(low.deal.status).toBe('open')
    expect(low.email).toContain(`$${fee.toLocaleString('en-US')}`)
    const yes = say(low.deal, `Understood, I'm sorry if $${fee - 150} was too low. I'd like to take your offer after all: one video, 90 days of usage rights, $${fee}, no Spark Ads, no exclusivity. Please could you send the agreement?`)
    expect(yes.decision.action).toBe('ACCEPT')
    expect(yes.deal.agreed!.terms.totalFee).toBe(fee)
  })

  it('reopens a declined deal when the brand accepts what we offered', () => {
    let t = atFinal()
    const fee = t.decision.options[0]!.terms.totalFee
    for (let i = 0; i < 4 && t.deal.status !== 'declined'; i++) t = say(t.deal, `Could you do $${fee - 200 + i}?`)
    expect(t.deal.status).toBe('declined')
    t = say(t.deal, `I'm confused, you said $${fee} was your final offer. I accept it: 1 video, 90 days of usage rights, $${fee}.`)
    if (t.decision.action === 'CONFIRM') t = say(t.deal, 'Yes, confirmed.')
    expect(t.deal.status).toBe('agreed')
    expect(t.deal.agreed!.terms.totalFee).toBe(fee)
  })
})

describe('listening to what was asked for', () => {
  it('drops Spark Ads when the brand says no Spark Ads, and does not lower the price for it', () => {
    let t = say(newDeal('s'), 'Hi, I was thinking of one video with 90 days of usage rights and Spark Ads for 90 days.\n\nHelen')
    expect(t.decision.options[0]!.terms.sparkAdsDays).toBe(90)
    const ask = t.decision.ask
    t = say(t.deal, 'Sorry to be a stickler, but your quote includes Spark Ads access for 90 days and I specifically said no Spark Ads. Could you re-quote one video with 90 days of usage rights only?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.sparkAdsDays).toBe(0)
    expect(t.decision.ask).toBe(ask)
    t = say(t.deal, 'To be completely clear: I do NOT want Spark Ads. I want one video plus 90 days of usage rights, nothing else. What is the price for just that?')
    expect(t.decision.options[0]!.terms.sparkAdsDays).toBe(0)
    expect(t.decision.ask).toBe(ask)
  })

  it('does not treat a question about what Spark Ads are as a request for them', () => {
    const r = readWithRules('I was thinking of one video to begin with, no live stream. I\'d also like to understand Spark Ads, I keep seeing the term and honestly don\'t know what it means. Would we need it?', { lastProposal: null, knownVideos: null, inThread: true })
    expect(r.unresolved).toEqual([])
    expect(r.terms.sparkAdsDays).toBeUndefined()
    expect(r.terms.liveStreams?.value).toBe(0)
  })

  it('reads a formal scope list', () => {
    const t = say(newDeal('a'), 'Dear Maya,\n\nI am writing on behalf of Brightline Talent. The scope is:\n- 3 (three) TikTok videos featuring our 6-in-1 air fryer oven\n- Usage rights: 90 days from the date of first posting\n- Spark Ads authorisation: 30 days\n- Category exclusivity (no competing kitchen-appliance brands): 60 days\n\nOur budget for this scope is USD 1,200, all-in.\n\nKind regards,\nPriya Nair')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms).toMatchObject({ videos: 3, usageRightsDays: 90, sparkAdsDays: 30, exclusivityDays: 60 })
  })

  it('reads casual and non-native ways of naming a price', () => {
    expect(readWithRules('Could you do 4 for $1,500?', { lastProposal: null, knownVideos: null, inThread: true }).terms).toMatchObject({ videos: { value: 4 }, totalFee: { value: 1500 } })
    expect(readWithRules('Our boss only approve max 0.8k for two video, plus we send free sample.', { lastProposal: null, knownVideos: null, inThread: true }).terms.totalFee?.value).toBe(800)
    expect(readWithRules('getting closer!! 550? and i\'ll throw in an extra box for ur friends lol', inThread).terms.totalFee?.value).toBe(550)
    const r = readWithRules('Ok great, I think Option A works, 3 videos for $1,725! Could we just tweak it so the payment is 30% upfront instead of 50%? Also, did you see my question about 2 rounds of revisions?', { ...inThread, lastProposal: [{ label: 'A', fee: 1725, videos: 3 }] })
    expect(r.terms.upfrontPct?.value).toBe(30)
    expect(r.terms.revisions?.value).toBe(2)
  })

  it('does not turn a counter-offer or a figure of speech into a question for the creator', () => {
    for (const text of ['getting closer!! 550? and i\'ll throw in an extra box for ur friends lol', 'we could maybe do like 3 or 4 hundred?? plus the sauce obviously. what do u think', 'Can you accept 800?', 'Would that be workable?', 'ok to go ahead?', 'Though hmm, maybe we go back to 3 videos?']) {
      expect(readWithRules(text, inThread).questions, text).toEqual([])
    }
  })

  it('answers what it can from the terms on the table, without contradicting them', () => {
    let t = say(newDeal('q'), 'Hi, we would like 2 videos for $600 total.\n\nLily')
    t = say(t.deal, 'Could you confirm whether the rate includes a single round of revisions? Also may I ask what is your 14 days count from?')
    expect(t.email).toMatch(/One round of revisions is included/)
    expect(t.email).toMatch(/within 14 days of the product arriving/)
    expect(t.email).not.toMatch(/10 days/)
  })
})

describe('after the terms are agreed', () => {
  it('follows the deal through in the brand\'s own words', () => {
    let t = agreed()
    t = say(t.deal, 'Hi Alex, I\'ve received the agreement and just signed it through the link. Thank you for making this easy for a beginner.')
    expect(t.events).toContain('contract_signed')
    expect(t.email).not.toMatch(/signed copy/)
    t = say(t.deal, 'Hi Alex, The tea set went out today with DHL, tracking number 6204 8837 15. It should reach Maya in about four days.')
    expect(t.events).toContain('product_shipped')
    expect(t.deal.details.trackingNumber).toBe('6204 8837 15')
    t = say(t.deal, 'ok brief time!! so key things: show the tin on camera in the first 3 seconds, say "larkspur" at least once, and dont say its the best tea ever cuz of ad rules.')
    expect(t.events).toContain('brief_received')
    t = say(t.deal, 'Hi Alex, I\'ve watched the draft video, thank you, Maya did a lovely job. Could we ask for one small change? The tin is only visible for a second at the end, and I\'d love it shown near the start too.')
    expect(t.events).toContain('revision_requested')
    expect(t.escalations.filter(e => /question/.test(e))).toEqual([])
    t = say(t.deal, 'Hi Alex, Maya\'s revised video came back with the tin at the start and it\'s perfect, we approve it! The founder loves it.')
    expect(t.events).toContain('content_approved')
    t = say(t.deal, 'and i just sent the first 50 percent via paypal, 450, should show up in ur account today. the rest in 30 days like we said 👍')
    expect(t.events).toContain('deposit_reported')
    expect(t.deal.status).toBe('agreed')
    t = say(t.deal, 'Our finance team has now released the final balance of USD 450 as well, so the full USD 900 has been paid. Kindly confirm receipt.')
    expect(t.events).toContain('payment_reported')
    expect(t.deal.status).toBe('complete')
  })

  it('gives a message it cannot place to the creator and tells the brand so, rather than going silent', () => {
    const t = say(agreed().deal, 'Honestly I\'m getting a bit frustrated, everything keeps taking so long on your side and we\'ve been waiting ages. I\'m not saying we want to stop, we just need things to move faster please!')
    expect(t.deal.status).toBe('agreed')
    expect(t.email).toMatch(/passed it on/)
    expect(t.escalations.length).toBe(1)
  })

  it('keeps the signer\'s details straight', () => {
    let t = say(confirming().deal, 'Yes, confirmed. The legal name is FreshCrate Foods Ltd, and the signer is Priya Raman, our head of finance, priya.raman@freshcrate.example.')
    expect(t.deal.details).toMatchObject({ legalName: 'FreshCrate Foods Ltd', signerName: 'Priya Raman', signerEmail: 'priya.raman@freshcrate.example' })
    t = say(t.deal, 'To confirm, the signed contract went back to you this morning, signed by Priya.')
    expect(t.deal.details.signerName).toBe('Priya Raman')
    const r = readWithRules('hey!! legal name is Burnt Toast Foods LLC and the person signing is me, Danny Reyes, danny@burnttoast.example. ok to go ahead?', { ...inThread, phase: 'agreed' })
    expect(r.provides).toMatchObject({ legalName: 'Burnt Toast Foods LLC', signerName: 'Danny Reyes', signerEmail: 'danny@burnttoast.example' })
  })

  it('greets the new contact after a hand-over', () => {
    const t = say(agreed().deal, 'Hello Alex, This is Kevin from HomeJoy. I am taking over this project from Dana, she is on leave from tomorrow. Please send everything to me from now.')
    expect(t.events).toContain('contact_changed')
    expect(t.email).not.toMatch(/Hi Dana/)
  })

  it('states the number of revision rounds once', () => {
    let t = say(newDeal('r'), 'Hi, we would like 3 videos for $1,900 total, with 2 rounds of revisions.\n\nJess')
    expect(t.email).toMatch(/2 rounds of revisions included/)
    expect(t.email).not.toMatch(/1 round of revisions/)
  })
})
