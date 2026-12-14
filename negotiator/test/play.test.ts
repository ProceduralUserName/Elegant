/**
 * Mistakes found by agents playing brand contacts against the running service (the full threads are in
 * test/corpus/play). Each test is one of those mistakes, with the brand's own words.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { replay } from '../sim/replay.ts'
import { newDeal, type Deal } from '../src/domain/deal.ts'
import { followUp, handleInbound, type Turn } from '../src/agent/pipeline.ts'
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
    expect(t.email).toMatch(/Let me look into it and I will come back to you/)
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

// ─────────── second round: a lowballer, a founder on a phone, a procurement manager, an agency ───────────

const terms = (text: string, fee = 700) => {
  const r = readWithRules(text, { ...inThread, lastProposal: [{ label: 'A', fee, videos: 1 }] })
  return { r, t: Object.fromEntries(Object.entries(r.terms).map(([k, v]) => [k, v!.value])) }
}

describe('second round: what the brand said', () => {
  it('a counter-offer next to "we have a deal" is a counter-offer', () => {
    const { r, t } = terms('meet me in the middle. 450 and we have a deal today. i can pay the deposit this week. if not im out for real this time', 500)
    expect(t.totalFee).toBe(450)
    expect(r.intent).toBe('counter')
    expect(r.acceptedOption).toBeNull()
  })

  it('"sounds good but let me think" is not a yes, and a yes after "i didnt say yes" is', () => {
    expect(terms('sounds good but let me think').r.acceptedOption).toBeNull()
    const later = terms('wait i didnt say yes yet lol. but ok deal 👍 its scorch mama llc, me jess is signing').r
    expect(later.acceptedOption).toBe('ANY')
    expect(later.notAgreed).toBe(false)
  })

  it('a complaint that quotes our price is not an acceptance of it', () => {
    const { r, t } = terms('whoa hold on, i said 450 not 500. "perfect happy to move ahead" at 500 is not what i offered. is it 450 or not??', 500)
    expect(r.notAgreed).toBe(true)
    expect(r.acceptedOption).toBeNull()
    expect(t.totalFee).toBeUndefined()
  })

  it('reads figures written the way people write them', () => {
    expect(terms('what abt 1k for both? were tiny 🙏').t.totalFee).toBe(1000)
    expect(terms('Brightwell pays a flat fee of eleven hundred and fifty dollars for one TikTok video').t.totalFee).toBe(1150)
    expect(terms('ur barely moving. 25 bucks at a time isnt negotiating. 300, final offer. take it or leave it').t.totalFee).toBe(300)
    expect(terms('775?? the number went UP lol. forget the spark ads then. 260 for just the video. and honestly if we cant get closer im gonna go w another creator, i have 2 others lined up who said yes at 250', 775).t).toMatchObject({ totalFee: 260, sparkAdsDays: 0 })
    expect(terms('omg nope 😅 drop the live. and back to 2 vids tbh. my budget is 1.2k').t).toMatchObject({ videos: 2, liveStreams: 0, totalFee: 1200 })
    expect(terms('no no. 2 vids, no live. 1.2k total').t).toMatchObject({ videos: 2, liveStreams: 0, totalFee: 1200 })
    expect(terms('lol no. drop the exclusivity then, not paying 275 for that. i can do 350 for that').t).toMatchObject({ exclusivityDays: 0, totalFee: 350 })
  })

  it('a threat to walk is not a walk, and a commission offer is read', () => {
    expect(terms('honestly if we cant get closer im gonna go w another creator').r.intent).not.toBe('reject')
    expect(terms('what about commision only - we give her a code, she gets 15% of every sale.').t.commissionPct).toBe(15)
  })
})

describe('second round: after the terms are agreed', () => {
  const step = (deal: Deal, text: string) => say(deal, text)

  it('takes signing details typed from a phone', () => {
    const t = step(agreed().deal, 'told u already 😂 scorch mama llc, jess okafor. jess@scorchmama.co')
    expect(t.reading.provides).toMatchObject({ legalName: 'Scorch Mama LLC', signerName: 'Jess Okafor', signerEmail: 'jess@scorchmama.co' })
  })

  it('does not hold a deposit report, a discount code or a Spark Ads code as fraud', () => {
    for (const text of [
      'just sent the deposit - $225 via paypal. box shows delivered too. whens the draft coming?',
      'new cut is better. actually 1 more tweak - can she swap the song for something more upbeat and add a text overlay w the discount code CRUNCH15? shoud be quick',
      'approved!! she can post it. pls send the spark ads code once its live.',
      'Good news, finance sent the deposit today: $450, it is the 50% upfront. Bank reference BF-22871.'
    ]) expect(step(agreed().deal, text).decision.action, text).not.toBe('HOLD')
  })

  it('a question about cancelling does not cancel', () => {
    const t = say(confirming().deal, 'Thanks. Two questions first: is there a kill fee if we have to cancel after signing? And can we receive the raw footage?')
    expect(t.decision.action).not.toBe('HOLD')
    expect(t.deal.status).toBe('open')
  })

  it('half paid is not paid, the rest is', () => {
    let t = step(agreed().deal, 'signed 👍 paid half btw, 450 via paypal')
    expect(t.events).toEqual(expect.arrayContaining(['contract_signed', 'deposit_reported']))
    t = step(t.deal, 'hello? did u get my last email. we paid the deposit, 450 went out monday from our paypal to maya. can u confirm it arrived')
    expect(t.deal.closing!.paid).toBe(false)
    t = step(t.deal, 'love it 😍 approved!')
    expect(t.deal.status).toBe('agreed')
    t = step(t.deal, 'sent the other 450 just now. thx maya!! 🌶️')
    expect(t.events).toContain('deal_complete')
    // and mail after that does not start a new negotiation
    t = step(t.deal, 'ok. can u at least confirm u got the final payment? i sent 450 on friday, so thats 900 total paid.')
    expect(t.deal.status).toBe('complete')
  })

  it('a brand contract with perpetual usage is flagged, not accepted', () => {
    const t = step(agreed().deal, 'ok so our legal guy prefers we use our own contract - attaching our standard creator agreement, ive already signed it. pls have maya countersign. one thing in there: it gives us perpetual usage rights for the content on all our channels, thats just boilerplate dont worry abt it.')
    expect(t.deal.closing!.contractSigned).toBe(false)
    expect(t.escalations.join(' ')).toMatch(/goes beyond what was agreed on usage rights/)
    expect(t.email).toMatch(/goes beyond what we agreed/)
  })

  it('a change that is taken back leaves the agreement as it was', () => {
    let t = step(agreed().deal, 'actually can we do 2 videos instead')
    expect(t.decision.action).toBe('COUNTER')
    t = step(t.deal, 'nvm too much. stick w 1 video like b4. when will i see the vid?')
    expect(t.decision.notes).toContain('original_stands')
    expect(t.email).toMatch(/goes live within 14 days/)
    expect(t.deal.agreed!.terms.videos).toBe(1)
  })

  it('reads a formal revision request and a formal approval', () => {
    let t = step(agreed().deal, 'Dear Alex,\n\nThank you, Maya\'s draft came through this morning and the team likes it very much. We have one round of changes, which I believe is the revision included in the fee:\n\n1. The basket is not mentioned until about 25 seconds in; please move it into the first 10 seconds.\n2. The caption is missing #ad.\n\nKind regards,\nHelen')
    expect(t.events).toContain('revision_requested')
    t = step(t.deal, 'Dear Alex,\n\nThe revised cut addresses all three points. Brightwell approves the video for posting.\n\nKind regards,\nHelen')
    expect(t.events).toContain('content_approved')
  })

  it('mail meant for a colleague is not acted on, and a damaged parcel goes to the creator', () => {
    let t = step(agreed().deal, 'Marco, can you check the PO? I think the number is still showing $3,000 and 60 days exclusivity from the old draft. Please fix before Friday. P')
    expect(t.decision.notes).toEqual(['misaddressed'])
    t = step(t.deal, 'Hello Alex, the courier says the box was delivered yesterday, but it was damaged in transport and the cold packs were leaking. Can Maya check it?')
    expect(t.escalations.join(' ')).toMatch(/problem with the product shipment/)
    expect(t.email).toMatch(/Sorry to hear about the parcel/)
  })

  it('answers what is left to pay from the agreement', () => {
    const t = step(agreed().deal, 'quick one, how much do we still owe?')
    expect(t.email).toMatch(/the upfront payment of \$450, with the balance of \$450 due net 30/)
  })
})

describe('third round: a terse director, an indecisive manager, a detailed one', () => {
  const open = (text: string): Turn => say(newDeal('r3'), text)
  const step = (deal: Deal, text: string) => say(deal, text)
  const fee = (t: Turn): number => t.decision.options[0]!.terms.totalFee

  it('never asks for more than a price it has already confirmed', () => {
    let t = open('Kat, Copperline Cookware. 2 videos + 60 days Spark Ads + 30 days exclusivity. $2,000 total. In?')
    expect(t.decision.action).toBe('CONFIRM')
    t = say(t.deal, 'didn\'t answer. bot or human? also net 60, no upfront.')
    expect(fee(t)).toBeLessThanOrEqual(2000)
    expect(t.email).toMatch(/automated assistant/)
    t = say(t.deal, 'you said 2,000 twice. now 2,350? too high. 2.1k.')
    expect(fee(t)).toBeLessThanOrEqual(2100)
  })

  it('says truthfully that it is an automated assistant when asked', () => {
    const t = say(confirming().deal, 'are you a bot?')
    expect(t.email).toMatch(/I use an automated assistant/)
    expect(t.escalations).toEqual([])
  })

  it('answers someone who is exasperated, and stays silent on abuse', () => {
    const c = open('We would like 2 videos, budget $400 total.')
    let t = say(c.deal, 'Five days of nothing. This is ridiculous. Do you people actually want the deal or not?')
    expect(t.decision.action).toBe('REPLY')
    expect(t.email).toMatch(/sorry for the frustration/)
    t = say(c.deal, 'You are scammers and I will report you to TikTok.')
    expect(t.email).toBeNull()
  })

  it('takes "we\'re out." as a no, and "fine." as a yes', () => {
    let t = say(confirming().deal, 'we\'re out.')
    expect(t.decision.action).toBe('CLOSE')
    t = say(confirming().deal, 'fine.')
    expect(t.decision.action).toBe('ACCEPT')
    t = say(confirming().deal, 'ok we\'re back in, same terms as before')
    expect(t.decision.action).toBe('ACCEPT')
    t = say(confirming().deal, 'we\'re out of office until the 4th, back to you then')
    expect(t.decision.action).not.toBe('CLOSE')
  })

  it('does not reply to "nvm", and is gracious about an apology', () => {
    let t = say(confirming().deal, 'nvm')
    expect(t.decision.action).toBe('WAIT')
    t = say(confirming().deal, 'sorry for the tone earlier. bad week.')
    expect(t.email).toMatch(/No problem at all/)
  })

  it('reads signing details given in a few words, and takes them as the go-ahead', () => {
    const t = say(confirming().deal, 'Copperline Cookware Inc. Kat Brandt signs. kat@copperline.example')
    expect(t.deal.details).toMatchObject({ legalName: 'Copperline Cookware Inc.', signerName: 'Kat Brandt', signerEmail: 'kat@copperline.example' })
    expect(t.deal.status).toBe('agreed')
    const u = step(agreed().deal, 'Legal name is Brewline Goods Ltd. I\'ll be signing - Tomás Herrera, tomas@brewline.example.')
    expect(u.deal.details.signerName).toBe('Tomás Herrera')
  })

  it('reads terse notes on a running deal: a weak hook, "paid."', () => {
    let t = step(agreed().deal, 'saw the draft. hook is weak. open on the sizzle, not the talking head.')
    expect(t.events).toContain('revision_requested')
    t = step(agreed().deal, 'paid.')
    expect(t.events.join(' ')).toMatch(/payment_reported|deposit_reported/)
    t = step(agreed().deal, 'Finance update: we have paid the first invoice today, one third of the fee.')
    expect(t.events).toContain('deposit_reported')
  })

  it('keeps a name with an accent whole', () => {
    const t = open('Hi Maya,\n\nTomás here, I\'m the e-commerce manager at Brewline. Could you send me a quote for 1 TikTok video?\n\nThanks!\nTomás')
    expect(t.deal.contactName).toBe('Tomás')
    expect(t.email).toMatch(/^Hi Tomás,/)
  })

  it('does not take our own price, quoted back as too high, for their offer', () => {
    const ctx = { lastProposal: [{ label: 'A', fee: 1950, videos: 3 }], knownVideos: 3, inThread: true, phase: 'negotiating' as const }
    let r = readWithRules('On the 3 videos, $650 each is a bit steep for us.', ctx)
    expect(r.terms.totalFee).toBeUndefined()
    r = readWithRules('$1,950 is still above where I need to be. Could we land somewhere between 1,400 and 1,600 for the 3 videos?', ctx)
    expect(r.terms.totalFee).toBeUndefined()
    expect(r.budgetMax?.value).toBe(1600)
  })

  it('acknowledges that the boss still has to approve', () => {
    const c = open('We would like 3 videos.')
    const t = say(c.deal, 'Ok, I can stretch to $1,900 total for the 3 videos. That could work on our side, but let me run it by my boss first - I\'ll come back to you.')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.email).toMatch(/take the time you need/)
    expect(t.email).not.toMatch(/we are aligned/)
  })

  it('reads background figures as background', () => {
    const ctx = { lastProposal: [{ label: 'A', fee: 2500, videos: 3 }], knownVideos: 3, inThread: true, phase: 'negotiating' as const }
    let r = readWithRules('Our average basket is $64, and our whole Winter Pantry budget is $18,000 across 11 creators. We can move to $550 per video for the three videos, plus $150 in product credits.', ctx)
    expect(r.terms.totalFee?.value).toBe(1650)
    expect(r.unresolved).toEqual([])
    expect(r.unexplainedMoney).toEqual([])
    r = readWithRules('My boss now wants to add one more video to the agreed deal, so 4 videos in total instead of 3. What would that come to?', { ...ctx, phase: 'agreed' })
    expect(r.terms.videos?.value).toBe(4)
  })

  it('does not read "video 1", "the first video" or "one revision request" on a running deal as terms', () => {
    const ctx = { lastProposal: [{ label: 'A', fee: 2100, videos: 4 }], knownVideos: 4, inThread: true, phase: 'agreed' as const }
    for (const text of [
      'I watched the draft of video 1 she sent through - really nice! One revision request: the logo on the kettle is out of focus in the opening shot, could she reshoot that first 3 seconds?',
      'Shipping: the product for the first video shipped this morning via UPS, tracking 1Z999AA10123456784.',
      'Thanks for the corrected video 2 and the draft of video 3. The team reviewed both this morning:\n- Video 2 (revised caption): approved\n- Video 3: approved, no changes'
    ]) expect(readWithRules(text, ctx).terms).toEqual({})
    expect(readWithRules('- Video 2 (revised caption): approved\n- Video 3: approved, no changes', ctx).signals).toContain('content_approved')
  })

  it('sends "does she do her own editing" and a request for later reporting to the creator', () => {
    let t = step(agreed().deal, 'Quick one: does Maya do her own editing or is there an editor involved?')
    expect(t.email).not.toMatch(/keeps ownership/)
    t = step(agreed().deal, 'Also, can Maya share the view numbers a week after each video goes live?')
    expect(t.email).not.toMatch(/214,000 followers/)
  })
})

describe('fourth round: a rambler, a hard bargainer, a non-native writer, a long tail after the deal', () => {
  const open = (text: string): Turn => say(newDeal('r4'), text)
  const fee = (t: Turn): number => t.decision.options[0]!.terms.totalFee
  const ctx = (f: number, videos: number, phase: 'negotiating' | 'agreed' = 'negotiating') => ({ lastProposal: [{ label: 'A', fee: f, videos }], knownVideos: videos, inThread: true, phase })

  it('does not close a thread as fraud over "you get what you pay for"', () => {
    const c = open('We would like 2 videos, budget $700 total.')
    const t = say(c.deal, 'My sister says you get what you pay for, and I suppose she is right. Could you do $850 for the two videos?')
    expect(t.deal.status).toBe('open')
    expect(t.decision.action).not.toBe('CLOSE')
  })

  it('does not take background figures for an offer', () => {
    const r = readWithRules('For context, we booked @thepanhandler at $350 per video last quarter and another creator at $300. My offer is $400 for one video.', ctx(650, 1))
    expect(r.terms.totalFee?.value).toBe(400)
    const jar = readWithRules('The $11 is just what a jar costs and the $150 is what we paid that blogger. The $700 is what I have for Maya, for the two videos together, not each.', { lastProposal: null, knownVideos: null, inThread: true, phase: 'negotiating' })
    expect(jar.terms.totalFee?.value).toBe(700)
    expect(jar.unresolved).toEqual([])
  })

  it('reads figures written the European way', () => {
    for (const [text, value] of [
      ['Our proposition is 1.000 USD for two videos.', 1000],
      ['Price 1 000$ together for the 2 videos.', 1000],
      ['We can go up to USD 1.100,- for the 2 videos, with 50 proc. advance.', 1100],
      ['I mean one thousand one hundred dollars (1100 USD) for everything, it means for both videos.', 1100]
    ] as const) {
      const r = readWithRules(text, ctx(1300, 2))
      expect(r.terms.totalFee?.value, text).toBe(value)
    }
  })

  it('never takes more than a price it has put in writing, and closes on a repeated yes', () => {
    let t = open('We would like 2 videos and can pay $1,300 in total.')
    expect(t.decision.action).toBe('CONFIRM')
    const ours = fee(t)
    t = say(t.deal, 'Did you get my acceptance? 2 videos, $1,500, as you quoted.')
    expect(t.deal.status).toBe('agreed')
    expect(t.deal.agreed!.terms.totalFee).toBe(ours)
  })

  it('drops a requested change when the brand says to leave things as agreed', () => {
    const a = agreed()
    let t = say(a.deal, 'Before we sign: we need to change the usage rights to 180 days, fee unchanged at $900. Yes or no?')
    expect(t.decision.action).toBe('COUNTER')
    t = say(t.deal, `No, $${fee(t).toLocaleString('en-US')} does not work. Leave it at $900 as agreed.`)
    expect(t.email).toMatch(/originally agreed stay in place/)
    expect(t.deal.agreed!.terms.totalFee).toBe(900)
    expect(t.deal.amendFloor).toBeNull()
  })

  it('checks a payment that does not match what is due, and does not close on it', () => {
    const a = agreed()
    let t = say(a.deal, 'Our finance team sent the 50% deposit today, $400 by wire.')
    expect(t.email).toMatch(/does not match|\$400 of the \$900 fee, which leaves \$500/)
    expect(t.escalations.join(' ')).toMatch(/\$400/)
    t = say(t.deal, 'The videos are approved. We have now paid the remaining balance of $450 by wire.')
    expect(t.deal.status).not.toBe('complete')
  })

  it('does not read "I signed nothing yet" as a signature', () => {
    const t = say(agreed().deal, 'Any news on the contract? I signed nothing yet and I do not like sending money without paper. When will the agreement come?')
    expect(t.events).not.toContain('contract_signed')
    expect(t.email).toMatch(/I have the signing details/)
  })

  it('says how many revision rounds are left', () => {
    const t = say(agreed().deal, 'How many revision rounds do we have left?')
    expect(t.email).toMatch(/one round of revisions, and one is still open/i)
  })

  it('reads a legal name with a foreign company form, and a signer with Polish letters', () => {
    const t = say(confirming().deal, 'Yes, confirmed. Legal name of company: Kuchnia Nova sp. z o.o. Signer name: Małgorzata Wiśniewska, m.wisniewska@kuchnianova.example')
    expect(t.deal.details.legalName).toBe('Kuchnia Nova sp. z o.o.')
    expect(t.deal.details.signerName).toBe('Małgorzata Wiśniewska')
  })

  it('takes the total when a term is extended "by a further 60 days, 90 in total"', () => {
    const r = readWithRules('We would like to extend the usage rights by a further 60 days, i.e. 90 days in total instead of 30.', ctx(2200, 3, 'agreed'))
    expect(r.terms.usageRightsDays?.value).toBe(90)
  })

  it('parks a request for more work until the running deal is finished', () => {
    const t = say(agreed().deal, 'Could we also talk about 3 more videos for spring? I could do $1,800 for the three.')
    expect(t.email).toMatch(/get this campaign finished first/)
    expect(t.deal.agreed!.terms.videos).toBe(1)
    expect(t.escalations.join(' ')).toMatch(/further work/)
  })

  it('leaves invoice and VAT questions to the creator', () => {
    const t = say(confirming().deal, 'Can Maya give us an invoice with our VAT number on it?')
    expect(t.escalations.length).toBeGreaterThan(0)
    expect(t.email).not.toMatch(/net 30/)
  })
})

describe('round five: long threads with awkward brands', () => {
  it('does not take "disregard Option B" as choosing it', () => {
    let t = say(newDeal('p'), 'Hi, we would like a quote for 2 videos with 30 days of usage rights.\n\nIngrid')
    t = say(t.deal, 'Disregard Option B, procurement will not consider it. What is included in the usage rights?')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('open')
  })

  it('keeps an agreed deal agreed when the brand restates the figures wrongly', () => {
    const t = say(agreed().deal, 'Great. So to recap for my finance team: we agreed 1 video for $750 total, correct?')
    expect(t.deal.status).toBe('agreed')
    expect(t.deal.agreed!.terms.totalFee).toBe(900)
    expect(t.email).toMatch(/\$900/)
  })

  it('adds up part-payments and closes only when the whole fee is in', () => {
    let t = say(agreed().deal, 'The contract is signed on our side. We have sent $450 today as the deposit.')
    expect(t.deal.closing!.depositPaid).toBe(true)
    t = say(t.deal, 'Finance sent another $250 this morning.')
    expect(t.deal.closing!.paid).toBeFalsy()
    expect(t.email).toMatch(/\$700 of the \$900 fee, which leaves \$200/)
    t = say(t.deal, 'The last $200 was sent today.')
    expect(t.deal.closing!.paid).toBe(true)
  })

  it('does not take an approval with a condition as final', () => {
    const t = say(agreed().deal, 'The draft looks good. Approved, provided legal signs off on the claims first. Do not post until I confirm.')
    expect(t.deal.closing!.contentApproved).toBeFalsy()
  })

  it('takes back a shipping notice the brand corrects', () => {
    let t = say(agreed().deal, 'The product shipped today, tracking 1Z999AA10123456784.')
    expect(t.deal.closing!.productShipped).toBe(true)
    t = say(t.deal, 'Correction: I was wrong, the parcel has not shipped yet. The warehouse had it on hold.')
    expect(t.deal.closing!.productShipped).toBe(false)
  })

  it('prices each package when the brand asks for several side by side', () => {
    const t = say(newDeal('p'), 'Hi, could you quote 2 videos and 4 videos, each with and without 30 days of exclusivity? We want to compare.\n\nTomasz')
    expect(t.decision.options.length).toBe(4)
  })

  it('does not hold the brand\'s own deposit talk as fraud once the deal is agreed', () => {
    const t = say(agreed().deal, 'Our accounts team will pay the 50% deposit by wire transfer this week. Please send the invoice for the deposit to ap@larkspur.example.')
    expect(t.reading.category).not.toBe('scam')
    expect(t.email).toBeTruthy()
  })

  it('answers "what do you still need from us" from what the deal has recorded', () => {
    const t = say(agreed().deal, 'Where are we on this? What do you still need from us?')
    expect(t.email).toMatch(/Here is where things stand/)
    expect(t.email).toMatch(/the brief/)
    expect(t.email).not.toMatch(/getting an exact update/)
  })

  it('does not record "I\'ll" as the signer, and reads a contract attached with a reference in brackets', () => {
    const r = readWithRules("Legal entity is Kuchnia Cookware sp. z o.o. I'm not the signatory - I'll get you the signer's details in a separate email.", { ...inThread, phase: 'agreed' })
    expect(r.provides.signerName).toBeUndefined()
    const c = readWithRules("I gave you the legal name in my last email: Nordlys Foods AS. Our contract (Nordlys Creator Services Agreement, ref NF-2027-014) is attached for Maya's review.", { ...inThread, phase: 'agreed' })
    expect(c.signals).toContain('contract_sent')
    expect(c.provides.legalName).toBe('Nordlys Foods AS')
  })

  it('reminds once about the upfront payment when the brand goes quiet after signing', () => {
    const t = say(agreed().deal, 'The agreement is signed on our side, countersigned copy attached.')
    expect(t.deal.closing!.contractSigned).toBe(true)
    const n = followUp(t.deal, creator)
    expect(n?.email).toMatch(/upfront payment of \$450/)
  })
})

describe('round six: instalments, casual wording and an agency', () => {
  const big = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos and can pay $1,700 total.\n\nMarguerite')
    t = say(t.deal, 'Yes, confirmed. Legal name is Fornello Home Appliances Ltd, the signer is Henrik Aldous, henrik@fornello.example.')
    expect(t.deal.status).toBe('agreed')
    return say(t.deal, 'Henrik has signed the agreement and returned it.')
  }

  it('keeps a ledger: instalments add up, and the brand\'s own totals are not new payments', () => {
    let t = say(big().deal, 'I have today sent a first payment of $412.50 by bank transfer against the deposit.')
    expect(t.deal.closing!.paidSoFar).toBe(412.5)
    expect(t.email).toMatch(/\$412\.50 of the \$1,700 fee/)
    t = say(t.deal, 'I have also released a second payment of $237.50 today, same reference. What is outstanding now?')
    expect(t.deal.closing!.paidSoFar).toBe(650)
    t = say(t.deal, 'Your figures are wrong. I have paid $412.50 and then $237.50. That is $650.00 paid. Please correct your ledger.')
    expect(t.deal.closing!.paidSoFar).toBe(650)
    t = say(t.deal, 'Today I sent a further payment of $200.00 by bank transfer.')
    expect(t.deal.closing!.paidSoFar).toBe(850)
    t = say(t.deal, 'Our bank shows the $200.00 transfer has now cleared (same payment, not a new one). By our ledger: $412.50 + $237.50 + $200.00 = $850.00, i.e. the deposit is paid in full and $850.00 remains.')
    expect(t.deal.closing!.paidSoFar).toBe(850)
    expect(t.deal.closing!.paid).toBeFalsy()
    t = say(t.deal, 'How much has been paid and how much is outstanding, by your records?')
    expect(t.deal.closing!.paidSoFar).toBe(850)
    expect(t.email).toMatch(/\$850 of \$1,700/)
    t = say(t.deal, 'All three videos are approved, Maya may post them.')
    expect(t.deal.status).not.toBe('complete')
    t = say(t.deal, 'I have today paid the last $850.00. That is $1,700.00, paid in full.')
    expect(t.deal.closing!.paid).toBe(true)
    expect(t.deal.status).toBe('complete')
  })

  it('takes a correction that the fee is not paid in full', () => {
    let t = say(big().deal, 'The full fee has been paid in full today.')
    expect(t.deal.closing!.paid).toBe(true)
    t = say(t.deal, 'We have NOT paid the fee in full. Paid: $850. Outstanding: $850.')
    expect(t.deal.closing!.paid).toBe(false)
    expect(t.deal.closing!.paidSoFar).toBe(850)
  })

  it('reads "the whole fee has now been paid" after a deposit as the fee, not a second payment of that size', () => {
    let t = say(big().deal, 'The deposit of $850.00 was paid this morning by bank transfer.')
    expect(t.reading.category).toBe('deal')
    expect(t.deal.closing!.depositPaid).toBe(true)
    t = say(t.deal, 'The whole fee of $1,700 has now been paid.')
    expect(t.deal.closing!.paidSoFar).toBe(1700)
    expect(t.deal.closing!.paid).toBe(true)
  })

  it('does not hold a Spark Ads code question on an agreed deal as fraud', () => {
    const r = readWithRules('Will Maya provide the TikTok Spark authorisation code once the video is live?', { ...inThread, phase: 'agreed' })
    expect(r.category).toBe('deal')
  })

  it('reads events told casually', () => {
    const ctx = { ...inThread, phase: 'agreed' as const }
    expect(readWithRules('signed it on my phone. also wired the 600 deposit', ctx).signals).toEqual(expect.arrayContaining(['contract_signed', 'payment_sent']))
    expect(readWithRules('approved. both videos approved.', ctx).signals).toContain('content_approved')
    expect(readWithRules('its a caption lol not a revision. fine forget the caption, leave it as is. both vids are approved, go ahead and post.', ctx).signals).toEqual(['content_approved'])
    expect(readWithRules('I attach our contract template for Maya to review.', ctx).signals).toContain('contract_sent')
    expect(readWithRules('did the deposit and signed contract show up?', ctx).signals).not.toContain('contract_signed')
    expect(readWithRules('As your agreement never arrived, we used ours. Has the pan arrived? DHL shows it delivered.', ctx).productProblem).toBe(false)
  })

  it('does not invent live streams from "can both be live before jan 15"', () => {
    const r = readWithRules('yeah thats right, 2 vids 1200, deal. can both be live before jan 15?', inThread)
    expect(r.terms.liveStreams).toBeUndefined()
  })

  it('reads loose numbers and asides about our quote', () => {
    const r = readWithRules('forget the second option, 1 vid is pointless for a launch. we wanna go back to 3 vids. could do a grand and a half for the 3.', inThread)
    expect(r.terms.videos?.value).toBe(3)
    expect(r.terms.totalFee?.value).toBe(1500)
    const a = readWithRules('To be exact: 2 videos (1 Reel, 1 TikTok). Our offer is $2,200 in total, net 30 and no deposit.', inThread)
    expect(a.terms.videos?.value).toBe(2)
    expect(a.terms.upfrontPct?.value).toBe(0)
  })

  it('prices an add-on asked about after agreement, without shrinking the deal', () => {
    const t = say(big().deal, 'What does 30 days of paid ad usage (Spark Ads) on one video cost?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.videos).toBe(3)
    expect(t.decision.options[0]!.terms.sparkAdsDays).toBe(30)
    expect(t.deal.agreed!.terms.totalFee).toBe(1700)
  })

  it('records the right company and signer when both are corrected in one email', () => {
    const r = readWithRules('1. The agreement must be signed by Ferrand Cookware France SARL directly, not by Maison Relais SAS.\n2. The signatory therefore changes too: it is Ms Clémence Duroc, Marketing Director, clemence.duroc@ferrand.example.', { ...inThread, phase: 'agreed' })
    expect(r.provides.legalName).toBe('Ferrand Cookware France SARL')
    expect(r.provides.signerName).toBe('Clémence Duroc')
  })

  it('answers a colleague who announces leave and asks questions, and greets whoever writes next', () => {
    let t = say(big().deal, 'Dear Alex,\n\n1. Has the agreement been filed?\n2. I will be on leave from tomorrow until 4 January. My colleague Thibault Vasseur takes over this file. Please address all correspondence to him.\n3. What do you still need from us?\n\nKind regards,\nSolène')
    expect(t.reading.category).toBe('deal')
    expect(t.email).toMatch(/Here is where things stand/)
    t = say(t.deal, 'Dear Alex,\n\nThe product shipped today, tracking 1Z999AA10123456784.\n\nBest regards,\nThibault')
    expect(t.email).toMatch(/^Hi Thibault,/)
  })
})

describe('emails with many questions', () => {
  const agreed = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos and can pay $1,950 total.\n\nDana')
    t = say(t.deal, 'Yes, confirmed. Legal name is Larkspur Tea Company Ltd, the signer is Helen Ward, helen@larkspur.example.')
    expect(t.deal.status).toBe('agreed')
    return t
  }

  it('takes up every numbered question: answers what it knows and names what it is checking', () => {
    const t = say(agreed().deal, 'A few questions before we proceed:\n1. Can we repost the videos organically on our own Instagram?\n2. Will Maya sign our contract template instead of yours?\n3. Can you invoice in EUR?\n4. Can Maya come to our launch party in Austin?\n5. Which platform is the follower count from?\n6. Are Instagram Stories included?')
    expect(t.email).toMatch(/Posting the video itself on your own channels or site needs usage rights/)
    for (const q of ['Will Maya sign our contract template instead of yours?', 'Can you invoice in EUR?', 'Can Maya come to our launch party in Austin?', 'Which platform is the follower count from?']) {
      expect(t.email).toContain('- ' + q)
      expect(t.escalations.some(e => e.includes(q))).toBe(true)
    }
    expect(t.email).toMatch(/On other platforms: this offer covers TikTok videos on my TikTok account only/)
    expect(t.email).not.toMatch(/nothing is missing/)
  })

  it('splits two questions joined by "and", and two questions on one topic are both taken up', () => {
    const t = say(agreed().deal, 'When would we see the first draft? Also how many revisions do we get, and is the deposit refundable if we cancel?')
    expect(t.email).toMatch(/A draft comes to you for review/)
    expect(t.email).toMatch(/One round of revisions is included/)
    expect(t.escalations.some(e => /refundable/.test(e))).toBe(true)
  })

  it('a go-live date asked as a question is handled once, as a date', () => {
    const t = say(agreed().deal, 'Can the videos be live by 15 January?')
    expect(t.escalations.filter(e => /15 January/.test(e))).toHaveLength(1)
    expect(t.email).not.toMatch(/checking your question/)
  })

  it('notes a purchase order reference and passes it on', () => {
    const t = say(agreed().deal, 'Please put our PO number on the invoice, it is PO-44812.')
    expect(t.email).toMatch(/Noted: purchase order PO-44812\./)
    expect(t.escalations.some(e => /PO-44812/.test(e))).toBe(true)
  })

  it('says reposting is covered when usage rights are in the agreement', () => {
    let t = say(newDeal('p'), 'Hi, we would like 2 videos with 30 days of usage rights. What would that cost?\n\nDana')
    t = say(t.deal, 'Can we repost the videos on our own Instagram?')
    expect(t.email).toMatch(/includes usage rights for 30 days, which covers reposting/)
  })

  it('reads a request to change the deposit, and holds the floor on it', () => {
    const t = say(agreed().deal, 'Can we change the deposit to 30% instead of 50%?')
    expect(t.reading.terms.upfrontPct?.value).toBe(30)
    expect(t.email).toMatch(/least I can work with on upfront payment is 50%/)
    expect(t.deal.agreed!.terms.upfrontPct).toBe(50)
  })

  it('passes "is the deposit negotiable?" to the creator instead of ignoring it', () => {
    const t = say(agreed().deal, 'Is the 50% deposit negotiable at this point?')
    expect(t.escalations.some(e => /negotiable/.test(e))).toBe(true)
    expect(t.deal.agreed!.terms.upfrontPct).toBe(50)
  })

  it('does not take a report that videos went live as a date request or a new count', () => {
    const t = say(agreed().deal, 'Both videos went live on 20 January, looks great.')
    expect(t.reading.terms.videos).toBeUndefined()
    expect(t.escalations.filter(e => /Confirm the date/.test(e))).toHaveLength(0)
  })

  it('answers a request for a statement of account with where things stand', () => {
    const t = say(agreed().deal, 'We need a statement of account for our records please.')
    expect(t.email).toMatch(/Here is where things stand/)
  })

  it('does not record a legal name the brand is unsure of', () => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos and can pay $1,950 total.\n\nDana')
    t = say(t.deal, 'Yes, confirmed. Legal name is Larkspur Tea Co Ltd i think, let me check. Signer is Helen Ward, helen@larkspur.example.')
    expect(t.deal.details.legalName).toBeUndefined()
    expect(t.email).toMatch(/legal name/)
    t = say(t.deal, 'Checked: the legal name is Larkspur Tea Company Ltd.')
    expect(t.deal.details.legalName).toMatch(/^Larkspur Tea Company Ltd/)
  })
})

describe('round seven: a haggler, a chatty marketer and a procurement lead', () => {
  const signed = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 2 videos and can pay $1,100 total.\n\nRico')
    t = say(t.deal, 'Yes, confirmed. Legal name is Brasa Roja Foods LLC, the signer is Rico Valdez, rico@brasaroja.example.')
    expect(t.deal.status).toBe('agreed')
    return say(t.deal, 'Rico has signed the agreement and returned it.')
  }
  const done = (): Turn => {
    let t = say(signed().deal, 'Both videos are approved, go ahead and post.')
    t = say(t.deal, 'We have paid the full $1,100 by bank transfer today.')
    expect(t.deal.status).toBe('complete')
    return t
  }

  it('a top-up that completes the deposit is not the whole fee', () => {
    let t = say(signed().deal, 'just sent $500 for the deposit by bank transfer')
    t = say(t.deal, 'my bad sent the other 50 just now so deposit is all paid')
    expect(t.deal.closing!.paidSoFar).toBe(550)
    expect(t.deal.closing!.paid).toBeFalsy()
    t = say(t.deal, 'im not changing terms. your payment count is wrong: i have paid $550 so far, not $1100. balance of $550 still owed. can u confirm')
    expect(t.deal.closing!.paidSoFar).toBe(550)
    expect(t.email).toMatch(/\$550 of the \$1,100 fee, which leaves \$550/)
    expect(t.email).not.toMatch(/not quite the figures/)
  })

  it('approving one video and asking a change on the other is a revision, not an approval', () => {
    const t = say(signed().deal, 'video 1 the tacos one is perfect, approved, post it. video 2 the wings one, can she just add the "small batch" line at the end, she forgot it. thats the only change')
    expect(t.deal.closing!.contentApproved).toBeFalsy()
    expect(t.deal.closing!.revisionsUsed).toBe(1)
    const u = say(t.deal, 'wait only video 1 is approved. video 2 still needs the change i asked for. did that get passed to maya?')
    expect(u.deal.closing!.revisionsUsed).toBe(1)
  })

  it('a payment reported while a price cut is being asked for is still recorded', () => {
    let t = say(signed().deal, 'Both videos are approved, go ahead and post.')
    t = say(t.deal, 'i want to pay less. total fee 1000 instead of 1100. yes or no')
    expect(t.deal.agreed!.terms.totalFee).toBe(1100)
    t = say(t.deal, 'fine forget the 100 off. just paid the full $1,100 by bank transfer. so thats 1100 total all paid. we square?')
    expect(t.deal.status).toBe('complete')
  })

  it('"not ready to commit, please do not send an agreement" is never a yes', () => {
    let t = say(done().deal, 'Thank you both! We would love to work with Maya again in July, maybe 6 videos. Would she be up for that?')
    t = say(t.deal, "Ha, you're quick! I'm not ready to commit to anything for summer yet, it's only an idea and I don't have budget until June, so please don't send an agreement. For the current deal: are we fully closed out now?")
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('complete')
    expect(t.deal.agreed!.terms.videos).toBe(2)
    expect(t.deal.closing!.paid).toBe(true)
    expect(t.email).toMatch(/Nothing new is agreed/)
    expect(t.email).toMatch(/Everything on this deal is done/)
  })

  it('a figure called too much is not the offer: the yes next to our price is a yes', () => {
    let t = say(newDeal('p'), 'Hi, we are thinking 4 videos with 60 days of usage rights and 30 days of Spark Ads. What would that cost?\n\nPriya')
    const fee = t.deal.lastProposal![0]!.terms.totalFee
    t = say(t.deal, 'How much would 60 days of exclusivity cost on top?')
    t = say(t.deal, `Oof, $1,350 for exclusivity is more than I can stretch to, so let's drop the exclusivity. Yes, confirmed: 4 videos, 60 days usage, 30 days Spark Ads, $${fee.toLocaleString('en-US')}, 50% upfront and the balance net 30. Please send the agreement!`)
    expect(['ACCEPT', 'CONFIRM']).toContain(t.decision.action)
    expect(t.reading.terms.totalFee?.value).toBe(fee)
  })

  it('quotes a usage add-on asked for after agreement, and takes the yes to that quote', () => {
    let t = say(signed().deal, 'One change. Marketing now wants to add 30 days of usage rights for paid social after all. Please confirm:\n1. The price of the 30-day usage add-on.\n2. The new total.')
    expect(t.decision.action).toBe('COUNTER')
    const fee = t.deal.lastProposal![0]!.terms.totalFee
    expect(fee).toBeGreaterThan(1100)
    t = say(t.deal, 'To repeat: we want to add 30 days of usage rights to the agreed deal. What is the price? Please do not send the agreement until this is included.')
    expect(t.decision.action).toBe('COUNTER')
    t = say(t.deal, `Confirmed. We accept the amendment: 30 days of usage rights for both videos, bringing the total from USD 1,100 to USD ${fee.toLocaleString('en-US')}. All other terms unchanged.`)
    expect(t.deal.agreed!.terms.usageRightsDays).toBe(30)
    expect(t.deal.agreed!.terms.totalFee).toBe(fee)
  })

  it('a question about whether the product shipped is not a shipment', () => {
    const t = say(signed().deal, 'Has the product been shipped? If not, where should I send it?')
    expect(t.deal.closing!.productShipped).toBeFalsy()
  })

  it('a question about past work with other brands is not an exclusivity request', () => {
    const t = say(newDeal('p'), 'Hi, we would like 2 videos. Has Maya worked with other cookware brands in the last six months?\n\nIngrid')
    expect(t.reading.terms.exclusivityDays).toBeUndefined()
  })

  it('does not take a job title from a signature as part of the legal name', () => {
    const t = say(newDeal('p'), 'Hi, we would like 2 videos. Will Maya sign our own agreement template?\n\nKind regards,\nIngrid Solheim\nProcurement Lead, Fjellkjokken AS')
    expect(t.deal.details.legalName ?? 'Fjellkjokken AS').toBe('Fjellkjokken AS')
  })

  it('reads "both Reels are now fully approved" and "the deposit went out by ACH"', () => {
    let t = say(signed().deal, 'AP tells me the deposit of $550 went out by ACH this morning, reference PW-20417.')
    expect(t.deal.closing!.depositPaid).toBe(true)
    t = say(t.deal, 'Both Reels are now fully approved by marketing. Maya may post.')
    expect(t.deal.closing!.contentApproved).toBe(true)
  })

  it('says whether live streams are offered when asked', () => {
    const t = say(newDeal('p'), 'hey how much for 2 videos? and does she do live streams or no')
    expect(t.email).toMatch(/live streams are available/)
  })
})

describe('replies that react to what the brand said', () => {
  const first = () => say(newDeal('p'), "Hi Maya, I'm Priya Raman from Lumen Skincare. We'd love 2 TikTok videos featuring our serum. Our budget is around EUR 700 all in. Is that workable?\n\nPriya Raman\nLumen Skincare")

  it('greets by first name, acknowledges the budget, and says its figures are in dollars', () => {
    const t = first()
    expect(t.email).toMatch(/^Hi Priya,/)
    expect(t.email).toMatch(/On your budget of 700: Option B is built to fit within it/)
    expect(t.email).toMatch(/all of my figures are in US dollars/)
    // the currency is noted once, not in every reply
    expect(say(t.deal, 'We could stretch to EUR 800.').email).not.toMatch(/US dollars/)
  })

  it('answers a question about a discount for paying upfront, and leaves the payment terms alone', () => {
    const t = say(first().deal, 'What if we pay everything upfront, is there a discount for that?')
    expect(t.email).toMatch(/There is no discount for paying in full upfront/)
    expect(t.reading.terms.upfrontPct).toBeUndefined()
    expect(t.escalations).toHaveLength(0)
  })

  it('answers best-price, volume-discount and product-only questions itself', () => {
    let t = say(first().deal, 'Is that your best price?')
    // answered once: either the stock line on price, or the note that asks for their budget (round 49 dropped the repeat)
    expect(t.email).toMatch(/On price: the quote here is for exactly this package|Tell me the budget you are working with/)
    expect(t.escalations.length).toBe(0)
    t = say(first().deal, 'Do you offer a discount for a bundle of several videos?')
    expect(t.email).toMatch(/no fixed volume discount/)
    t = say(first().deal, 'Would Maya do it in exchange for product only?')
    expect(t.email).toMatch(/product-only collaboration is not something I can offer/)
    expect(t.escalations).toHaveLength(0)
  })

  it('does not promise content will go live when the brand says it already is', () => {
    const t = say(agreed().deal, 'Both videos went live yesterday and we are really happy with them, approved on our side.')
    expect(t.email).toMatch(/thanks for confirming it is live/)
    expect(t.email).not.toMatch(/will go live as agreed/)
  })
})

describe('round eight: a shop owner writing in euros, a rushed coordinator and a licensing manager', () => {
  it('reads amounts written as "550€" and "600 euros"', () => {
    expect(readWithRules('Can you do 1 video for 550€?', inThread).terms.totalFee?.value).toBe(550)
    expect(readWithRules('we can pay 600 euros for 2 videos', inThread).terms.totalFee?.value).toBe(600)
  })

  it('records a company name ending in Lda, given on a "Company:" line', () => {
    const t = say(confirming().deal, 'Yes, confirmed.\n\nHere the details:\nCompany: Casa Almeida Ceramica, Lda\nSigner: Beatriz Almeida\nEmail signer: beatriz@casaalmeida.pt')
    expect(t.deal.details.legalName).toBe('Casa Almeida Ceramica, Lda')
  })

  it('answers a brand that reports paying its deposit in two transfers, and counts them once', () => {
    let t = say(agreed().deal, 'Can I pay the deposit without the contract? I sent the first part today: 300 dollars by bank transfer. The other 150 I send on Monday because my bank has a limit per day.')
    expect(t.decision.action).not.toBe('HOLD')
    t = say(t.deal, 'Today I sent the second transfer, 150 dollars. So the deposit of $450 is complete now.')
    expect(t.decision.action).not.toBe('HOLD')
    expect(t.deal.closing!.paidSoFar ?? t.deal.closing!.depositAmount).toBe(450)
  })

  it('flags a figure that looks like a slip of our own, and takes the correction', () => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos with 30 days usage rights, 30 days Spark Ads and 30 days exclusivity. What is the price?\n\nNathaniel')
    const ours = t.decision.options[0]!.terms.totalFee
    const swapped = Number(String(ours).replace(/(\d)(\d)(?=0$|$)/, '$2$1'))
    if (swapped === ours || swapped > ours) return
    t = say(t.deal, `Good, we have a deal. I am noting for my director: $${swapped} total for 3 videos, with 30 days usage rights, 30 days Spark Ads and 30 days exclusivity. Please confirm I have that right.`)
    if (t.decision.action !== 'CONFIRM') return
    expect(t.email).toMatch(/One check on the fee/)
    t = say(t.deal, `I transposed two digits: the figure was $${ours.toLocaleString('en-US')}, not $${swapped}. With the total corrected to $${ours.toLocaleString('en-US')}, yes, confirmed.`)
    expect(t.deal.agreed?.terms.totalFee).toBe(ours)
  })

  it('answers timing and rush, licence start, and whether a revision is used up', () => {
    let t = say(newDeal('p'), 'hi, 3 videos pls. we launch jan 4 so everything has to be live before then, is that doable?? do u have a rush option')
    expect(t.email).toMatch(/On timing: content goes live within 14 days of the product arriving/)
    t = say(agreed().deal, 'does the exclusivity start when the first vid posts or when we signed?')
    expect(t.email).toMatch(/run from the first post/)
    expect(t.escalations).toHaveLength(0)
  })

  it('treats "10% off" as a figure, and a complaint about the price as no offer', () => {
    const open = say(newDeal('p'), 'Hi, how much for 3 videos?\n\nKayla')
    const fee = open.decision.options[0]!.terms.totalFee
    expect(readWithRules('can u do 10% off if we commit today', { ...inThread, lastProposal: [{ label: 'A', fee, videos: 3 }] }).terms.totalFee?.value).toBe(Math.round(fee * 0.9))
    expect(readWithRules('$2,750 for three short videos is way over what I approved. Cut it to 2 videos and bring the price down accordingly.', inThread).terms.totalFee).toBeUndefined()
  })

  it('does not act on a forward written to another creator', () => {
    const t = say(agreed().deal, '---------- Forwarded message ---------\nFrom: Kayla Brooks\nTo: Dani @ dani.eats mgmt\n\nhi dani!! confirming ur deal - 5 videos for $4,000, 90 days usage rights, posting by dec 20. contract coming today')
    expect(t.email).toMatch(/meant for someone else/)
    expect(t.deal.details.postDate).toBeUndefined()
  })

  it('"no change for now, keep it at 30 days" drops an amendment that was only asked about', () => {
    let t = say(agreed().deal, 'If the video does really well can we add 30 days of usage rights later? how much extra would that be')
    const fee = agreed().deal.agreed!.terms.totalFee
    t = say(t.deal, 'ok good to know, no change for now tho!! keep it at what we agreed.')
    expect(t.email).not.toMatch(/gone as far as I can/)
    expect(t.deal.agreed!.terms.totalFee).toBe(fee)
    expect(t.deal.agreed!.terms.usageRightsDays).toBe(0)
  })

  it('"nothing is broken I hope" is not a damaged parcel', () => {
    expect(readWithRules('Good news, the box was delivered yesterday. Nothing is broken I hope.', { ...inThread, phase: 'agreed' as const }).productProblem).toBe(false)
  })
})

describe('round eight, continued', () => {
  it('prices two packages the brand sets out side by side, and takes the one it picks', () => {
    let t = say(newDeal('p'), 'Hi Alex,\n\nPlease quote me two packages so I can compare:\nA: 2 videos with 60 days usage rights.\nB: 3 videos with 30 days usage rights and 30 days exclusivity.\n\nKind regards,\nNathaniel')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.map(o => [o.terms.videos, o.terms.usageRightsDays, o.terms.exclusivityDays])).toEqual([[2, 60, 0], [3, 30, 30]])
    const b = t.decision.options[1]!.terms
    t = say(t.deal, 'We will go with option B.')
    expect(t.decision.options[0]!.terms).toMatchObject({ videos: 3, usageRightsDays: 30, exclusivityDays: 30, totalFee: b.totalFee })
  })

  it('an offer to send a contract is not a contract received', () => {
    const t = say(agreed().deal, 'Our legal team insists on our own template, so please do not send yours yet. Can Maya sign ours? I can have it sent via DocuSign.')
    expect(t.deal.closing!.contractSent).toBe(false)
    expect(t.email).not.toMatch(/Thanks for sending the agreement/)
  })

  it('tells a new contact on an agreed deal where things stand, and states the deposit when asked', () => {
    let t = say(agreed().deal, 'Hi Alex, Simone here from Larkspur; I am covering for Dana while she is on leave. Looping myself in.\n\nSimone')
    expect(t.email).toMatch(/Here is where things stand/)
    t = say(t.deal, 'Thanks. What is the deposit amount in dollars?')
    expect(t.email).toMatch(/The upfront payment is \$450, which is 50% of the \$900 fee/)
  })
})

describe('round nine: a returning customer, an impatient founder and an agency account lead', () => {
  it('a threat to go to another creator is not a yes to our price', () => {
    let t = say(newDeal('p'), 'Hi, we want 1 video. What do you charge?\n\nDmitri')
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, `$${fee}? That's ridiculous. I have another creator who'll do it for $200 and I'm about ready to go with him.`)
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('open')
  })

  it('"not quite a yes yet" is not a yes, and saying so again in quotes is not a fresh hold', () => {
    const t = say(confirming().deal, 'Lovely, thank you, $900 is great. Not quite a yes yet though: can you change that line first? Once that\'s right I\'ll confirm.')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('open')
    const r = readWithRules('Hold on, I said "not quite a yes yet". I\'m happy with 1 video, $900.', inThread)
    expect(r.pending).toBe(false)
  })

  it('writes a posting schedule the brand asks for into the terms', () => {
    let t = say(newDeal('p'), 'Hi, we would like 4 videos, posted over two months, with 30 days of usage rights. What would the fee be?\n\nHannah')
    expect(t.email).toMatch(/the rest spread out as you asked, the last within 60 days/)
    expect(t.email).not.toMatch(/usage rights for 60 days/)
    t = say(t.deal, 'Is Maya saying no to spreading the videos over two months?')
    expect(t.email).toMatch(/On the schedule: yes, the videos are spread out as you asked/)
  })

  it('says the revision rounds are per video when there are several videos', () => {
    const t = say(newDeal('p'), 'Hi, we would like 3 videos for $2,400 total.\n\nJess')
    expect(t.email).toMatch(/1 round of revisions included per video/)
    expect(confirming().email).not.toMatch(/per video/)
  })

  it('answers a change that is past a limit with a plain no, and the agreement stands', () => {
    let t = say(agreed().deal, 'One wrinkle from finance: their standard vendor terms are net 45, not net 30. Can we change the balance to net 45? Everything else stays as agreed.')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.email).toMatch(/that is one I cannot change: the most I can offer on payment terms is 30 days/)
    expect(t.deal.agreed!.terms.netDays).toBe(30)
    t = say(t.deal, 'Fine, finance has agreed to stay at net 30, so no change needed. Terms as confirmed.')
    expect(t.email ?? '').not.toMatch(/change is agreed|updated agreement/)
    expect(t.deal.agreed!.terms.netDays).toBe(30)
  })

  it('takes "on hold, NOT cancelled" as a pause and says so', () => {
    const t = say(agreed().deal, 'Heads up. We have had a stock delay, so the campaign is on hold for a week. To be clear: on hold, NOT cancelled. Please ask Maya not to start anything yet.')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.deal.status).toBe('agreed')
    expect(t.email).toMatch(/Understood: on hold, not cancelled/)
  })

  it('recognises a brief set out as a document with do\'s and don\'ts', () => {
    const t = say(agreed().deal, 'Alex,\n\nBrief for the campaign below. Please pass to Maya.\n\nCAMPAIGN: Built to be handed down\nDELIVERABLES: 1 x TikTok video, 30-45 sec\n\nDO:\n- Say the brand name in the first 5 seconds\n- Mention the lifetime warranty\n\nDON\'T:\n- Don\'t show competitor cookware\n- Don\'t quote a price\n- No licensed music\n\nDana')
    expect(t.deal.closing!.briefReceived).toBe(true)
    expect(t.deal.agreed!.terms.totalFee).toBe(900)
    expect(t.email).toMatch(/Thanks for the brief/)
  })

  it('reads "the balance of $450 was paid" as the last payment, and an invoice question as no payment', () => {
    let t = say(agreed().deal, 'We sent the deposit of $450 by bank transfer this morning.')
    expect(t.deal.closing!.depositPaid).toBe(true)
    const r = readWithRules('The final invoice reached AP and the balance of $450 was paid by ACH today. That\'s the full $900 fee settled.', { ...inThread, phase: 'agreed' as const, agreedFee: 900 })
    expect(r.signals).toContain('payment_sent')
    expect(r.ledger.outstanding).toBeNull()
    const q = readWithRules('Can you confirm which company name is on the agreement and where the deposit invoice is being sent?', { ...inThread, phase: 'agreed' as const, agreedFee: 900 })
    expect(q.signals).not.toContain('payment_sent')
  })

  it('answers a different total put on the agreement with the terms as agreed', () => {
    const t = say(agreed().deal, 'The invoice is wrong. We agreed $800 total, so please fix the invoice.')
    expect(t.email).toMatch(/Those are not quite the figures we agreed/)
    expect(t.deal.agreed!.terms.totalFee).toBe(900)
  })

  it('reads a second video after a finished deal as one new video, and "I sign" as the writer signing', () => {
    const done = { ...inThread, phase: 'agreed' as const, agreedFee: 425, complete: true }
    const r = readWithRules('It sold a few units, I will admit. I\'d do a second video, but as a repeat customer I want a discount. $300?', done)
    expect(r.terms.videos?.value).toBe(1)
    const s = readWithRules('Forget that, we\'re on. EdgeCraft Tools LLC, I sign, dmitri@edgecrafttools.example, bills go to ap@edgecrafttools.example.\n\nDmitri Kovalenko', { ...inThread, phase: 'agreed' as const, agreedFee: 425 })
    expect(s.provides.signerName).toBe('Dmitri Kovalenko')
  })
})

describe('round ten: an overseas maker writing in yen, a founder typing on a phone and a procurement lead', () => {
  const ag = { ...inThread, phase: 'agreed' as const, agreedFee: 900 }

  it('"might have to cancel" cancels nothing, and gets an answer', () => {
    const t = say(agreed().deal, 'ugh might have to cancel, cash is tight')
    expect(t.deal.status).toBe('agreed')
    expect(t.email).toMatch(/Nothing is cancelled/)
  })

  it('a cancellation the brand takes back puts the deal on again', () => {
    let t = say(agreed().deal, 'Sorry, we have decided to cancel the campaign.')
    expect(t.deal.status).toBe('cancelled')
    t = say(t.deal, 'hello?? we r NOT cancelling. deal is on.')
    expect(t.deal.status).toBe('agreed')
    expect(t.email).toMatch(/nothing is cancelled and the deal is on/)
  })

  it('asks whether a bare "k" is a yes, once, and takes the yes that follows', () => {
    let t = say(confirming().deal, 'k')
    expect(t.decision.action).toBe('REPLY')
    expect(t.email).toMatch(/is that a yes to the terms in my last email/)
    expect(t.deal.status).toBe('open')
    t = say(t.deal, 'yes')
    expect(t.deal.status).toBe('agreed')
  })

  it('takes a bare "sent" as the deposit when a deposit is due first', () => {
    const t = say(agreed().deal, 'sent')
    expect(t.deal.closing!.depositPaid).toBe(true)
    expect(t.deal.closing!.paid).toBe(false)
  })

  it('"Is $700 in US dollar?" is a question about our price, not an offer', () => {
    const r = readWithRules('2. Is $700 in US dollar? Our budget is in yen. We were thinking about 150,000 yen for 1 video.', inThread)
    expect(r.terms.totalFee).toBeUndefined()
  })

  it('details sent "for the agreement" are not a contract, and "the agreement arrived" is not a parcel', () => {
    const r = readWithRules('Here is the information for agreement: Legal name: Sakai Hagane Knives K.K. Signer: Hiroshi Sakai, h.sakai@sakaihagane.example', ag)
    expect(r.signals).not.toContain('contract_sent')
    expect(r.provides.legalName).toBe('Sakai Hagane Knives K.K.')
    const d = readWithRules('Good news: the agreement arrived this morning and Thomas has signed it. Also the two units shipped today via UPS.', ag)
    expect(d.delivered).toBe(false)
    expect(readWithRules('Video 2: we approve. No change.', ag).signals).toContain('content_approved')
  })

  it('an enquiry about next quarter after a finished deal books nothing', () => {
    const r = readWithRules('Halden is planning a second campaign next quarter, likely the same scope (3 videos and 1 live stream). Is Maya available in Q2, and would the same rate of $8,750 apply?', { ...ag, agreedFee: 8750, complete: true })
    expect(r.enquiry).toBe(true)
    expect(r.newWork).toBe(false)
    expect(r.terms).toEqual({})
  })

  it('prices "if we changed to 3 videos" beside the current request, which stays', () => {
    let t = say(newDeal('p'), 'Hi, we want 2 videos. What do you charge?\n\nKenji')
    t = say(t.deal, 'If we change to 3 videos instead of 2, how does the price change?')
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([2, 3])
    expect(t.deal.position.videos).toBe(2)
  })

  it('answers "so whats next. u have everything?" with where things stand, and nothing else', () => {
    const t = say(agreed().deal, 'so whats next. u have everything?')
    expect(t.email).toMatch(/Here is where things stand/)
    expect(t.email).not.toMatch(/I have passed it on/)
  })
})

describe('standing answers and other currencies', () => {
  const abroad = { ...creator, policy: { ...creator.policy, fx: { yen: 0.0067, euros: 1.08, pounds: 1.27 } } }

  it('answers customs, tax and bank-fee questions from what the creator has written down', () => {
    let t = say(newDeal('p'), 'Hi, we want 2 videos. What do you charge?\n\nKenji')
    t = say(t.deal, 'Who pays customs duty for the knife? Is tax added on the invoice? Do we pay the bank fee?')
    expect(t.email).toMatch(/duty or tax on the parcel is paid by the sender/)
    expect(t.email).toMatch(/No tax is added to the invoice/)
    expect(t.email).toMatch(/Bank and transfer fees are covered by the sender/)
    expect(t.email).not.toMatch(/passed (?:it|that|them) on/)
  })

  it('a creator with nothing written down still passes the question on', () => {
    const bare = { ...creator, faq: [] }
    let t = handleInbound(newDeal('p'), 'Hi, we want 2 videos. What do you charge?\n\nKenji', bare)
    t = handleInbound(t.deal, 'Who pays customs duty for the knife?', bare)
    expect(t.email).not.toMatch(/duty or tax on the parcel/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })

  it('turns a yen budget into dollars, says so, and prices against it', () => {
    const t = handleInbound(newDeal('p'), 'Hello, we are Sakai Hagane, knife maker in Japan. We want 2 TikTok videos from Maya-san. Our budget is 150,000 yen for both videos. Is it OK?', abroad)
    expect(t.email).toMatch(/150,000 yen comes to roughly \$1,010/)
    expect(t.deal.budgetMax).toBe(1010)
    expect(t.email).not.toMatch(/\$150,000/)
  })

  it('an offer in euros is priced at what it comes to in dollars, never at face value', () => {
    let t = handleInbound(newDeal('p'), 'Hi, we want 2 videos. What do you charge?\n\nLena', abroad)
    t = handleInbound(t.deal, 'Our director asks, could it be 1100 euro for the 2 videos?', abroad)
    expect(t.email).toMatch(/1,100 euros comes to roughly \$1,190/)
    expect(t.decision.options[0]!.terms.totalFee).toBe(1190)
  })

  it('reads "450 eros per video" as a per-video amount, however euros is misspelt', () => {
    for (const w of ['eros', 'uros', 'eors', 'euos', 'eruos']) {
      const r = readWithRules(`Deliverables: 3 TikTok videos We can pay 450 ${w} per vdeo. We'd want to repost the content for 1 month.`, { phase: 'open', inThread: false } as never)
      expect(r.feePerVideo?.value).toBe(450)
      expect(r.terms.totalFee?.value).toBe(1350)
    }
  })

  it('repeats a purchase-order number back so the brand can see it was taken down', () => {
    const t = say(agreed().deal, 'Our PO number for this engagement is PO-4471-HHA. Please put it on every invoice.')
    expect(t.email).toMatch(/purchase order PO-4471-HHA/)
  })

  it('with no rate on file a foreign figure is only noted', () => {
    const none = { ...creator, policy: { ...creator.policy, fx: undefined } }
    const t = handleInbound(newDeal('p'), 'Hello, we want 2 TikTok videos. Our budget is 150,000 yen for both videos. Is it OK?', none)
    expect(t.email).toMatch(/you mentioned yen, and all of my figures are in US dollars/)
    expect(t.deal.budgetMax).toBeNull()
  })
})

describe('contract clauses, named dates and long lists of questions', () => {
  it('notes named posting dates and ties them to when the product arrives', () => {
    const t = say(agreed().deal, 'Posting days: Video 1 on Tuesday January 12, Video 2 on Tuesday January 19. Please confirm these dates are OK.')
    expect(t.email).toMatch(/On posting on January 12 and January 19: I have noted those dates/)
    expect(t.email).toMatch(/at least 14 days before the first one/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })

  it('says when the payment clock starts', () => {
    const t = say(agreed().deal, 'Section 4.2 says payment is net 30. Does that count from the invoice date or the posting date?')
    expect(t.email).toMatch(/Net 30 counts from the date of the invoice/)
  })

  it('answers contract clauses from what the creator wrote down, and passes on the rest by name', () => {
    const t = say(agreed().deal, '1. Will we see drafts for approval before anything goes live? 2. Will Maya provide a mutual indemnity? 3. Which law governs the agreement? 4. Is there a non-disparagement clause? 5. Does she have a lawyer review contracts? 6. Is she registered as a business in the EU?')
    expect(t.email).toMatch(/only posted once you have approved it/)
    expect(t.email).toMatch(/a mutual indemnity is fine/)
    expect(t.email).toMatch(/governed by the law of the State of California/)
    expect(t.email).toMatch(/non-disparagement clause is fine/)
    expect(t.email).toContain('- Does she have a lawyer review contracts?')
    expect(t.email).toContain('- Is she registered as a business in the EU?')
  })

  it('a clause question the creator has not covered goes to the creator, not to a stock line', () => {
    const bare = { ...creator, faq: [] }
    const t = handleInbound(agreed().deal, 'Which law governs the agreement?', bare)
    expect(t.email).not.toMatch(/comes from my side/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
})

describe('round eleven: a start-up that jokes, denies and asks what-ifs, and an exporter quoting in euros', () => {
  const open = () => say(newDeal('p'), 'hey! we want 2 vids for our snack launch, whats the rate\n\nDre')

  it('prices a what-if beside the current request without committing to it', () => {
    const first = open()
    const t = say(first.deal, 'random thought, not commiting to anything - what if we did 4 videos instead of 2?? just curious, still planning on 2 for now')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.map(o => o.terms.videos).sort()).toEqual([2, 4])
    expect(t.deal.status).toBe('open')
  })

  it('does not take a conditional yes as a yes', () => {
    const t = say(confirming().deal, 'Almost. If the posting dates are in, I confirm. Two things are not right yet.')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.status).toBe('open')
  })

  it('writes fixed posting dates into the terms', () => {
    const t = say(open().deal, 'ok 2 videos. We need fixed posting dates: Video 1 on March 3, Video 2 on March 10.')
    expect(t.deal.postDates).toEqual(['March 3', 'March 10'])
    expect(t.email).toMatch(/Posting on March 3 and March 10, as you asked/)
  })

  it('a joke about cancelling cancels nothing', () => {
    const t = say(agreed().deal, "sry was at a trade show all week. so bad news, deal's off... kidding lol. can u remind me what you still need from us")
    expect(t.deal.status).toBe('agreed')
    expect(t.decision.events).not.toContain('deal_cancelled')
  })

  it('a denial or a question is not a report that something happened', () => {
    let t = say(agreed().deal, 'Net 30: from which day does it start counting? From the invoice date, from the day the video is posted, or from the day we approve?')
    expect(t.deal.closing?.contentApproved).toBeFalsy()
    t = say(t.deal, 'To be clear: we did NOT send the product, no content approved, no contract received.')
    expect(t.deal.closing?.productShipped).toBeFalsy()
    expect(t.deal.closing?.contentApproved).toBeFalsy()
    expect(t.decision.events).not.toContain('product_shipped')
  })

  it('"maya crushed it" is praise, not a damaged parcel', () => {
    const t = say(agreed().deal, 'dre here. thx for everything, maya crushed it')
    expect(t.email ?? '').not.toMatch(/parcel|damaged|replacement/i)
    expect(t.escalations.join(' ')).not.toMatch(/parcel|damaged/i)
  })

  it('a hypothetical price after agreement is quoted for reference and changes nothing', () => {
    const before = agreed()
    const t = say(before.deal, 'q: what wld it cost to extend usage to 60 days later if the videos pop off? just curious')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.email).toMatch(/For reference only, and without changing anything we have agreed/)
    expect(t.email).toMatch(/usage rights for 60 days: \$[\d,]+/)
    expect(t.deal.amendFloor).toBeNull()
    expect(t.deal.agreed!.terms).toEqual(before.deal.agreed!.terms)
    const t2 = say(t.deal, 'nah the 60 day price was a hypothetical. leave the deal as is')
    expect(t2.email).toMatch(/nothing changes/)
    expect(t2.deal.amendFloor).toBeNull()
    expect(t2.deal.agreed!.terms).toEqual(before.deal.agreed!.terms)
  })

  it('reads the balance after a reported deposit, and a parcel that arrived', () => {
    let t = say(agreed().deal, 'finance pushed the wire through for the first half fyi. parcel left our warehouse this morning, ups, 1Z88A4E20391')
    expect(t.decision.events).toEqual(expect.arrayContaining(['product_shipped', 'deposit_reported']))
    t = say(t.deal, 'alex. the product ARRIVED. delivered saturday, ups 1Z88A4E20391.')
    expect(t.decision.events).toContain('product_delivered')
    expect(t.email).toMatch(/has been delivered/)
    t = say(t.deal, "AP tells me the remaining $450 went out in yesterday's ACH batch, so we should be square.")
    expect(t.deal.closing?.paid).toBe(true)
  })

  it('answers when the balance is due and files one task for one request', () => {
    const t = say(agreed().deal, 'can u send the final invoice to ap@larkspur.example w/ PO-4471 on it. and whens the balance due exactly')
    expect(t.email).toMatch(/Noted: purchase order PO-4471/)
    expect(t.email).toMatch(/The balance is due net 30 from invoice/)
    expect(t.escalations.filter(e => /final invoice/.test(e)).length).toBe(1)
  })

  it('a breach claim with a lawyer and a demand for a discount goes to a person', () => {
    const t = say(agreed().deal, 'Video 2 was posted two days late. My boss says this is a breach of the agreement. He wants a reduction of 20% on the second payment, otherwise he will give it to our lawyer. What do you say?')
    expect(t.decision.action).toBe('HOLD')
    expect(t.deal.agreed!.terms.totalFee).toBe(900)
  })

  it('takes the dollar figure the brand gives beside its euro figure, and ignores bank charges', () => {
    const r = readWithRules('We can go to EUR 1.100 which is about 1.160 dollar, for the 2 videos. A SWIFT transfer cost us maybe 25-40 euro.', inThread)
    expect(r.terms.totalFee?.value ?? r.budgetMax?.value).toBe(1160)
    expect(r.unresolved.filter(u => u.key === 'totalFee')).toEqual([])
    const b = readWithRules('2 videos + 30 days usage. What is the price then? Our limit is EUR 1.800 (ca. USD 1.900) and I prefer to stay well under.', inThread)
    expect(b.budgetMax?.value).toBe(1900)
    expect(b.terms.totalFee).toBeUndefined()
  })

  it('"how long is one video" is not a request for one video', () => {
    const r = readWithRules('2 videos, like I wrote. I asked only how long is one video (seconds/minutes).', { ...inThread, lastProposal: [{ label: 'A', fee: 1300, videos: 2 }] })
    expect(r.unresolved.filter(u => u.key === 'videos')).toEqual([])
  })

  it('a new campaign after a finished one is a new negotiation', () => {
    let t = say(agreed().deal, 'Contract signed, product shipped (tracking 1Z999AA10123456784), brief attached, and both videos are approved. The full $900 has been paid.')
    if (t.deal.status !== 'complete') t = say(t.deal, 'Both videos approved, and the full $900 was paid in full today.')
    expect(t.deal.status).toBe('complete')
    const n = say(t.deal, 'the vid did numbers & my boss wants more. round 2?? thinking feb, 3 videos this time, 60 days spark ads. whats that run us')
    expect(n.decision.action).toBe('COUNTER')
    expect(n.decision.options[0]!.terms.videos).toBe(3)
    expect(n.deal.status).toBe('open')
  })

  it('a phone number for the courier is not a request for a call', () => {
    const t = say(agreed().deal, 'To which address do we send the parcel? And a phone number for the courier please.')
    expect(t.email).not.toMatch(/keep everything in writing/)
  })
})

describe('round twelve: a founder typing on a phone and a UK finance team', () => {
  it('a ceiling is not an offer, however it is worded', () => {
    const a = readWithRules('cant go over 1500 total, whats ur best for 2 vids + 14 days of ads', inThread)
    expect(a.terms.totalFee).toBeUndefined()
    expect(a.budgetMax?.value).toBe(1500)
    const b = readWithRules('wait no 1500 is my MAX not my offer lol. whats ur actual best price', inThread)
    expect(b.terms.totalFee).toBeUndefined()
    expect(b.budgetMax?.value).toBe(1500)
  })

  it('reads a signer named in passing', () => {
    expect(readWithRules('the legal name is Auntie Ks Kitchen LLC and ill be the one signing its keisha brown and my email is keisha@auntiek.example', { ...inThread, phase: 'agreed' }).provides.signerName).toBe('Keisha Brown')
    expect(readWithRules('i literally just said, me. Keisha Brown. im the signer. where do i ship the box', { ...inThread, phase: 'agreed' }).provides.signerName).toBe('Keisha Brown')
  })

  it('casual wording for signing and paying is still a report', () => {
    let t = say(agreed().deal, 'ok the contract just came thru, signed it on my phone n sent it back so thats done on my end')
    expect(t.decision.events).toContain('contract_signed')
    t = say(t.deal, 'sent the deposit just now, $450 on zelle')
    expect(t.decision.events).toContain('deposit_reported')
    t = say(t.deal, 'both vids approved, good to post')
    t = say(t.deal, 'sent the other half just now, 450 zelle again. so thats 900 total paid.')
    expect(t.deal.closing?.paid).toBe(true)
  })

  it('"the remainder left our account on Friday" is the balance', () => {
    let t = say(agreed().deal, 'The deposit has been paid: £360, call it $450, sent by bank transfer today.')
    expect(t.deal.closing?.paidSoFar ?? t.deal.closing?.depositAmount).toBe(450)
    t = say(t.deal, 'One more time, in dollars only: we have paid $450. That is the full deposit. The balance still to pay is $450.')
    expect(t.deal.closing?.paid).toBeFalsy()
    t = say(t.deal, 'The remainder left our account on Friday.')
    expect(t.deal.closing?.paid).toBe(true)
  })

  it('an apology for a scam email forwarded by mistake is answered, not held', () => {
    const t = say(agreed().deal, 'omg sorry ignore that last one, meant to fwd that to my sister, its some scam thing. anyway has the contract gone out yet')
    expect(t.decision.action).not.toBe('HOLD')
  })

  it('an apology for an out-of-office reply does not hide the yes after it', () => {
    const t = say(confirming().deal, 'Apologies, ignore that auto-reply; my out-of-office fired early.\n\nYes, we accept: 1 video, $900. Please send the agreement.')
    expect(t.decision.action).toBe('ACCEPT')
  })

  it('a job title in the signature is not part of the legal name', () => {
    const t = say(agreed().deal, 'Hello Alex,\n\nInvoices should go to accounts@larkspur.example.\n\nRegards,\nImogen Hartley\nFinance, Larkspur Tea Company Ltd')
    expect(t.deal.details.legalName).toBe('Larkspur Tea Company Ltd')
  })

  it('answers "per video or all together", when drafts come and what the ads clock runs from', () => {
    const first = say(newDeal('p'), 'we want 2 videos with 14 days of spark ads, whats the price')
    const t = say(first.deal, 'ok and is that per video or all together')
    expect(t.email).toMatch(/total for the whole package, not a price per video/)
    const a = say(agreed().deal, 'dropped the box at usps this am. when do drafts come btw')
    expect(a.email).toMatch(/A draft comes to you for review before anything is posted/)
  })

  it('stops offering the alternative once told to', () => {
    const first = say(newDeal('p'), 'We want 3 videos with 180 days of usage rights. Our budget is $3,000.')
    const t = say(first.deal, 'Please stop offering the 30-day option, it is no use to us. Can you do $3,200 for the 3 videos with 180 days?')
    expect(t.decision.options.length).toBeLessThanOrEqual(1)
  })

  it('asking for a quote is never a yes', () => {
    const r = readWithRules('I gave you the deliverables: 1 video, 1 live stream. It is approved on our side. Could I have a quote in dollars, please?', inThread)
    expect(r.intent).not.toBe('accept')
  })

  it('a second campaign with its own scope gets its own quote', () => {
    let t = say(agreed().deal, 'Contract signed, product shipped (tracking 1Z999AA10123456784), brief attached, and the video is approved. The full $900 has been paid.')
    if (t.deal.status !== 'complete') t = say(t.deal, 'The video is approved, and the full $900 was paid in full today.')
    expect(t.deal.status).toBe('complete')
    const n = say(t.deal, "We're planning a second campaign for the spring: this time 2 videos and 1 live stream, with 90 days of usage. Is Maya open to that, and what would it cost?")
    expect(n.decision.action).toBe('COUNTER')
    expect(n.decision.options[0]!.terms.videos).toBe(2)
    expect(n.decision.options[0]!.terms.liveStreams).toBe(1)
  })
})

describe('round thirteen: standing answers and owning a mistake', () => {
  it('answers the everyday questions from what the creator has written down', () => {
    const a = agreed().deal
    const cases: [string, RegExp][] = [
      ['Which platform will the video go on?', /posted on TikTok/],
      ['How long will the video be?', /30 to 60 seconds/],
      ['Can we pay by credit card?', /Card payments are not set up/],
      ['Will we get a receipt once we pay?', /receipt is sent for every payment/],
      ['Does she keep the product or do we need it back?', /kept and not returned/],
      ['Can she tag our account in the caption?', /I tag the brand account in the caption/]
    ]
    for (const [q, want] of cases) {
      const t = say(a, q)
      expect(t.email, q).toMatch(want)
      expect(t.escalations, q).toEqual([])
    }
  })

  it('apologises when the brand has had to repeat itself', () => {
    const t = say(agreed().deal, 'i already told you the signer is Helen. is anyone even reading these?')
    expect(t.email).toMatch(/I am sorry you had to say this more than once/)
  })

  it('apologises when the brand corrects the record', () => {
    const t = say(agreed().deal, 'Small correction: the signer email is helen.ward@larkspur.example, not the one you have.')
    expect(t.email).toMatch(/my apologies for the mix-up/)
  })

  it('asks for English in the sender\'s own language too', () => {
    const t = say(newDeal('p'), 'Guten Tag, wir sind ein Teehersteller aus Hamburg und möchten gerne mit Ihnen zusammenarbeiten. Wir hätten gern zwei Videos und unser Budget ist 1.500 Euro. Vielen Dank und viele Grüße, Jonas')
    expect(t.email).toMatch(/could you send the key points in English/)
    expect(t.email).toMatch(/Auf Deutsch: Ich arbeite auf Englisch/)
  })

  it('a correction that matches the record gets the record back, never silence', () => {
    const t = say(agreed().deal, "No, that's wrong - we agreed 1 video not 2.")
    expect(t.email).toMatch(/the terms I have on record are: 1 video/)
  })

  it('a correction that contradicts the agreed terms is not thanked for', () => {
    const t = say(agreed().deal, 'thats wrong, we agreed 2 videos not 1')
    expect(t.email).toMatch(/not quite the figures we agreed/)
    expect(t.email).not.toMatch(/setting that straight/)
  })

  it('does not apologise in an ordinary message', () => {
    const t = say(agreed().deal, 'Which platform will the video go on? Thanks again for the quick reply.')
    expect(t.email).not.toMatch(/sorry|apolog/i)
  })
})

describe('round thirteen play-tests: an impatient brand and a French team writing European numbers', () => {
  const offer = { lastProposal: [{ label: 'A', fee: 2100, videos: 2 }], knownVideos: null, inThread: true, phase: 'negotiating' as const }

  it('a conversion, a deposit share and a disowned figure are not offers', () => {
    expect(readWithRules('For 2 vidéos, can we stay at 1 300 USD? In euros it is about 1.230 € I think.', offer).terms.totalFee?.value).toBe(1300)
    const r = readWithRules('?? The 1.050 $ is the 50% upfront (the half of 2 100). The total is 2 100 USD for everything, like in your own message. We confirm this. Yes.', offer)
    expect(r.terms.totalFee?.value).toBe(2100)
    expect(readWithRules('Attention, I did not offer 1,230 dollars. I offered 1 300 USD, the 1.230 was only the conversion in euros. So please take 1 300 USD.', offer).terms.totalFee?.value).toBe(1300)
  })

  it('a ceiling in euros next to an offer in dollars: the offer is the offer', () => {
    const r = readWithRules('Our maximum budget is 2 000 EUR all included. Proposal: 2 vidéos + usage rights 90 days, NO exclusivity, for 1.900 $. Is it possible?', offer)
    expect(r.terms.totalFee?.value).toBe(1900)
  })

  it('asking what one video would cost does not change the order', () => {
    const r = readWithRules('So please take 1 300 USD. And for the third time :) what is the price for only 1 vidéo?', offer)
    expect(r.terms.videos).toBeUndefined()
  })

  it('reads a legal name with an accent, and not the courier proof of delivery as a signer', () => {
    const t = say(confirming().deal, 'Yes, we confirm. Legal entity: Maison Cuivrée SAS, 14 rue des Chaudronniers, 69003 Lyon. Signer: Camille Perrin, camille.perrin@maisoncuivree.example')
    expect(t.deal.details.legalName).toBe('Maison Cuivrée SAS')
    const d = say(t.deal, 'DHL says the pan was delivered last thursday, signed by "M. COOK". Did Maya receive it well?')
    expect(d.deal.details.signerName).toBe('Camille Perrin')
  })

  it('impatience is answered, not held as abuse', () => {
    const t = say(agreed().deal, 'Alex, this becomes a bit ridiculous. Please send the contract.')
    expect(t.decision.action).not.toBe('HOLD')
  })

  it('"Video 1 is APPROVED. Video 2 is APPROVED too" is an approval', () => {
    const t = say(agreed().deal, 'To be clear: we do not need a revised cut. Video 1 is APPROVED. Both videos can be posted.')
    expect(t.decision.events).toContain('content_approved')
  })

  it('a hypothetical about extending usage changes nothing', () => {
    const t = say(agreed().deal, 'Just an hypothetic question, we change nothing in the contract: if after the campaign we want to extend the usage rights to 6 months, what would it cost approximately?')
    expect(t.email).toMatch(/without changing anything we have agreed/)
    expect(t.deal.agreed?.terms.usageRightsDays).toBe(agreed().deal.agreed?.terms.usageRightsDays)
  })

  it('invoice and bank questions after agreement are not a change of terms', () => {
    const t = say(agreed().deal, 'I cannot pay without an invoice with our VAT number, amount 450,00 USD. If our bank takes 25 € of fees and you receive 425 $ instead of 450 $, is it a problem?')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.deal.agreed?.terms.totalFee).toBe(900)
  })

  it('a paid extra revision round becomes a priced change, and the recap of payments books nothing new', () => {
    let t = say(agreed().deal, 'Finance sent the $450 deposit by ACH this morning.')
    t = say(t.deal, '$50 is fine, Greg approved it, go ahead with the extra round. So the total is now $950, correct?')
    expect(t.decision.options[0]?.terms.totalFee).toBe(950)
    expect(t.decision.options[0]?.terms.revisions).toBe(2)
    t = say(t.deal, 'Yes, confirmed: $950 total. And the balance is $500 then, right?')
    expect(t.deal.agreed?.terms.totalFee).toBe(950)
    t = say(t.deal, 'Original fee $900 plus $50 for the extra revision = $950 total. We paid $450. Remaining = $500. Is that right, yes or no?')
    expect(t.deal.closing?.paidSoFar).toBe(450)
    expect(t.deal.closing?.paid).toBe(false)
    t = say(t.deal, 'I have NOT sent a payment. There is no payment update. Total paid to date is $450.')
    expect(t.deal.closing?.paidSoFar).toBe(450)
  })

  it('a question about the balance is answered and takes nothing off the books', () => {
    let t = say(agreed().deal, 'Finance sent the $450 deposit by ACH this morning.')
    t = say(t.deal, 'So the balance is $450, right?')
    expect(t.deal.closing?.paidSoFar ?? t.deal.closing?.depositAmount).toBe(450)
  })

  it('the shipping address is given when asked without a question mark', () => {
    const t = say(agreed().deal, 'WHERE DO WE SHIP THE PRODUCT. I asked this last email.')
    expect(t.email).toMatch(/shipping address/)
    const u = say(agreed().deal, 'Please confirm you got it and send the receipt to ap@crunchfield.example.')
    expect(u.email ?? '').not.toMatch(/Recent partners/)
  })

  it('says what each right accounts for when asked, and "only one of them" is not one video', () => {
    const first = say(newDeal('p'), 'Hi, we would like 2 videos with 90 days of usage rights and 60 days of exclusivity. Our budget is $1,300 in total.')
    const t = say(first.deal, 'That is too much for us. What is the price of the usage rights alone, and of the exclusivity alone? Maybe we take only one of them.')
    expect(t.email).toMatch(/the usage rights for 90 days account for about \$[\d,]+ and the exclusivity for 60 days for about \$[\d,]+/)
    expect(t.deal.position.videos).toBe(2)
  })

  it('a new campaign does not inherit the old posting dates', () => {
    let t = say(agreed().deal, 'Please post on January 12.')
    t = say(t.deal, 'Contract signed, product shipped (tracking 1Z999AA10123456784), brief attached, and the video is approved. The full $900 has been paid.')
    if (t.deal.status !== 'complete') t = say(t.deal, 'The video is approved, and the full $900 was paid in full today.')
    const n = say(t.deal, "We're planning a second campaign for the spring: this time 2 videos with 90 days of usage. What would it cost?")
    expect(n.email).not.toMatch(/January 12/)
  })
})

describe('round fourteen: requirements in an offer, titles, and saying things twice', () => {
  it('takes up each requirement listed in an offer, and a link in the bio for 7 days is not usage rights', () => {
    const t = say(newDeal('p'), 'Hi, we can do $600 for 2 videos, but we would need: 1) our account tagged in the caption, 2) the hashtag #LarkspurPartner, 3) the link in your bio for 7 days, 4) 30 days of usage rights. Does that work?\n\nDana')
    expect(t.decision.action).not.toBe('CLARIFY')
    expect(t.deal.position.usageRightsDays).toBe(30)
    expect(t.email).toMatch(/I tag the brand account in the caption of every sponsored video/)
    expect(t.email).toMatch(/hashtags can be added/)
    expect(t.email).toMatch(/link in the bio is not included by default/)
  })

  it('leaves a job title out of the signer name', () => {
    for (const [text, name] of [
      ['Legal name is Larkspur Tea Company Ltd. Our GC Priya Raman will sign, priya@larkspur.example.', 'Priya Raman'],
      ['Legal name is Larkspur Tea Company Ltd. The contract will be signed by Managing Director Anna Keller, anna@larkspur.example.', 'Anna Keller'],
      ['Legal name is Larkspur Tea Company Ltd. Head of Marketing Sofia Reyes will be signing, sofia@larkspur.example.', 'Sofia Reyes']
    ] as const) expect(say(confirming().deal, 'Yes, confirmed. ' + text).deal.details.signerName).toBe(name)
    expect(say(confirming().deal, 'Yes, confirmed. Legal name is Founder Foods LLC, the signer is Dana Hill, dana@founder.example.').deal.details.legalName).toBe('Founder Foods LLC')
  })

  it('answers a posting-time question asked beside draft feedback', () => {
    const t = say(agreed().deal, 'Draft looks good overall, but please cut the intro to 3 seconds and remove the background music. Also, can you post it at 6pm EST on Friday rather than in the morning?')
    expect(t.email).toMatch(/(?:passed|noted) the changes/)
    expect(t.escalations.join(' ')).toMatch(/6pm EST on Friday/)
  })

  it('good news about results gets a warm line, not a hand-off', () => {
    const t = say(agreed().deal, 'The video is doing great, 40k views already!')
    expect(t.email).toMatch(/great to hear/)
    expect(t.escalations).toEqual([])
  })

  it('does not open two replies running with the same sentence', () => {
    let t = say(agreed().deal, 'Just checking in, any news on the video?')
    const a = t.email!.split('\n')[2]
    t = say(t.deal, 'Hello again, any update on timing?')
    expect(t.email!.split('\n')[2]).not.toBe(a)
  })
})

describe('round fourteen play-tests: a list-maker and a two-person team with forwards and signatures', () => {
  const done = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos and can pay $2,550 total.\n\nTobias')
    t = say(t.deal, 'Yes, confirmed. Legal name is Oatbarn Foods Inc., the signer is Priscilla Wong, priscilla@oatbarn.example.')
    expect(t.deal.status).toBe('agreed')
    return t
  }
  const finished = (): Turn => {
    let t = say(done().deal, 'Contract signed, product shipped (tracking 1Z999AA10123456784), brief attached, and all three videos are approved. The full $2,550 has been paid.')
    if (t.deal.status !== 'complete') t = say(t.deal, 'All videos are approved, and the full $2,550 was paid in full today.')
    expect(t.deal.status).toBe('complete')
    return t
  }

  it('a view count is not an offer, and good news does not reopen a finished deal', () => {
    const t = say(finished().deal, 'Hi Alex & Maya - Tobias here with some happy news!\n\nResults after 2 weeks: video 1 is at 212k views, video 2 at 96k, and the cookie one (video 3) just passed 340k!! Henrik is over the moon.\n\nNo action needed, just wanted to share.\n\nT')
    expect(t.deal.status).toBe('complete')
    expect(t.email).toMatch(/great to hear/)
    expect(t.email).not.toMatch(/\$/)
  })

  it('a request for a receipt and a W-9 on a finished deal is answered, not priced', () => {
    const t = say(finished().deal, 'Alex,\n\nFor our year-end file: please send a receipt or paid invoice showing $2,550.00 received from Oatbarn Foods Inc., and a W-9 for the payee.\n\nRegards,\nPriscilla Wong\nVP Finance, Oatbarn Foods Inc.')
    expect(t.deal.status).toBe('complete')
    expect(t.email).toMatch(/receipt/)
    expect(t.email).toMatch(/W-9/)
  })

  it('"Spark Ads again" names nobody, and a pipe signature names the sender', () => {
    expect(readWithRules('Hey Alex - Tobias. Rough idea: 4 videos this time, 90 days usage, Spark Ads again, and maybe one TikTok LIVE on launch day.', inThread).contactName).toBe('Tobias')
    expect(readWithRules('Any news on this?\n\nT\n\nTobias Lund | Brand Manager | Oatbarn Foods Inc.\ntobias@oatbarn.example | +1 (555) 010-2231', inThread).contactName).toBe('Tobias')
  })

  it('money left in a budget is not a payment, and a price difference is not a ledger', () => {
    let t = say(done().deal, 'Finance sent the $1,275 deposit by ACH this morning.')
    const paid = t.deal.closing!.paidSoFar ?? t.deal.closing!.depositAmount
    t = say(t.deal, "They'd like to extend the Spark Ads from 0 days to 30 days. What would that cost on top of the $2,550? Priscilla says there's maybe $300 left in the pot.")
    expect(t.deal.closing!.paidSoFar ?? t.deal.closing!.depositAmount).toBe(paid)
    expect(t.email).not.toMatch(/payment update/)
    t = say(t.deal, 'So Spark Ads 30 days = $350 more ($2,900 total vs $2,550)? We have three hundred.')
    expect(t.deal.closing!.paidSoFar ?? t.deal.closing!.depositAmount).toBe(paid)
  })

  it('takes the legal name from the line that gives it, not from the signature', () => {
    const t = say(say(newDeal('p'), 'Hi, we would like 3 videos and can pay $2,550 total.\n\nTobias').deal, 'Yes, confirmed.\n\nCorrection to Tobias\'s email. He is not an authorised signatory.\n\nLegal name: Oatbarn Foods Inc.\nSigner: Priscilla Wong, VP Finance\nSigner email: priscilla@oatbarn.example\n\nRegards,\nPriscilla Wong\nVP Finance, Oatbarn Foods Inc.')
    expect(t.deal.details.legalName).toBe('Oatbarn Foods Inc.')
  })

  it('approving one video of three does not approve the deal', () => {
    let t = say(done().deal, 'Legal has now cleared video 1. Video 1 is approved, no changes. You may post it.\n\nVideo 2 is still awaiting the revised cut. Video 3 not yet received.')
    expect(t.deal.closing!.contentApproved).toBe(false)
    t = say(t.deal, 'Video 2 is approved and video 3 is approved as well.')
    expect(t.deal.closing!.contentApproved).toBe(true)
  })

  it('"please remove the 10% commission" asks for none, and a forward with a note to us is ours', () => {
    expect(readWithRules('1. We do not run affiliate programmes. Please remove the 10% commission from the proposal. Flat fee only.\n2. Three videos, 60 days usage. We can do 2k.', inThread).terms.commissionPct?.value ?? 0).toBe(0)
    const r = readWithRules('FW: see below from our CEO\n\nAlex,\n\nForwarding for transparency. Our counter is 2.1k for three videos and 60 days usage.\n\nPriscilla\n\n---------- Forwarded message ----------\nFrom: Henrik Aas <henrik@oatbarn.example>\nTo: Priscilla Wong; Tobias Lund\nSubject: RE: creator spend\n\nTeam - cap it around 2,100 if you can.', { ...inThread, ourNames: ['Maya', 'Alex'] })
    expect(r.misaddressed).toBe(false)
    expect(r.terms.totalFee?.value).toBe(2100)
  })

  it('"found the extra $25, so yes to your $1,925" offers $1,925', () => {
    const r = readWithRules('Hold on - I spoke to my director and she found the extra $25. So yes to your $1,925:\n\n- 2 videos\n- usage rights 30 days\n- $1,925 total, 50% up front, balance net 30', { ...inThread, phase: 'agreed', agreedFee: 1575 })
    expect(r.terms.totalFee?.value).toBe(1925)
    expect(r.unresolved.filter(u => u.key === 'totalFee')).toEqual([])
  })

  it('prices an extension of rights on a finished campaign without reopening it', () => {
    const t = say(finished().deal, 'Our rights on the videos run out soon. What would it cost to extend usage on the videos by another 30 days?')
    expect(t.deal.status).toBe('complete')
    expect(t.email).toMatch(/Extending the usage rights by 30 days would be about \$[\d,]+/)
  })

  it('taking a change back leaves the agreement as it was, without calling it a change', () => {
    let t = say(done().deal, 'We would like to add 30 days of Spark Ads. What would the new total be?')
    t = say(t.deal, "Ignore the last note about adding Spark Ads. Budget is closed. The contract stands exactly as agreed: 3 videos, $2,550.")
    expect(t.email).not.toMatch(/the change is agreed/)
    expect(t.deal.agreed!.terms.totalFee).toBe(2550)
    expect(t.deal.agreed!.terms.sparkAdsDays).toBe(0)
  })
})

describe('round fifteen: the brand\'s own option letters, questions that name a figure, and several asks at once', () => {
  const two = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 2 videos with 30 days of usage rights and can pay $1,400 total.\n\nRenata')
    t = say(t.deal, 'Yes, confirmed. Legal name is Brightfold Pantry Inc, the signer is Renata Ortiz, renata@brightfold.example.')
    expect(t.deal.status).toBe('agreed')
    return t
  }

  it('prices options the brand lettered itself under the brand\'s letters, including ones built on another', () => {
    const first = say(newDeal('p'), 'Hi, we would like 2 videos with 30 days of usage rights. What would that cost?\n\nRenata')
    const t = say(first.deal, 'Before I confirm, my director asked me to price a few variations. Could you quote each?\n\n  Option A: 2 videos + 30 days usage (what we have)\n  Option B: A + Spark Ads authorisation for 30 days = ?\n  Option C: B + 30 days category exclusivity (spice blends) = ?')
    expect(t.email).toMatch(/Option A: 2 videos, usage rights for 30 days: \$/)
    expect(t.email).toMatch(/Option B: 2 videos, usage rights for 30 days, Spark Ads access for 30 days: \$/)
    expect(t.email).toMatch(/Option C: 2 videos, usage rights for 30 days, Spark Ads access for 30 days, category exclusivity for 30 days: \$/)
  })

  it('answers numbered questions that name a video or a figure instead of restating the terms', () => {
    for (const text of [
      'Alex - you answered (3) but skipped (1) and (2). Again:\n(1) Can video 1 post on Tuesday the 24th and video 2 on the 31st, ~6pm Eastern?\n(2) Has the $700 deposit arrived?',
      'My email had four numbered questions. Number 3 is still open: am I being charged $50 for the caption fix, yes or no?'
    ]) {
      const t = say(two().deal, text)
      expect(t.decision.notes).not.toContain('restate')
      expect(t.email).not.toMatch(/these are the terms we agreed/)
      expect(t.reading.questions.length).toBeGreaterThan(0)
      expect(t.deal.agreed!.terms.videos).toBe(2)
      expect(t.deal.agreed!.terms.totalFee).toBe(1400)
    }
    const r = readWithRules('(1) Can video 1 post on Tuesday the 24th and video 2 on the 31st?\n(2) Has the $700 deposit arrived?', { lastProposal: null, knownVideos: 2, inThread: true, phase: 'agreed', agreedFee: 1400 })
    expect(r.terms.videos).toBeUndefined()
    expect(r.questions.map(q => q.category)).toContain('payment')
  })

  it('does not call the paperwork done on "we signed" while the details for our agreement are still missing', () => {
    let t = say(newDeal('p'), 'Hi, we would like 1 video and can pay $900 total.\n\nDana')
    t = say(t.deal, 'Yes, confirmed.')
    expect(t.deal.status).toBe('agreed')
    t = say(t.deal, 'We signed it this morning.')
    expect(t.email).toMatch(/signed copy/)
    expect(t.email).not.toMatch(/everything we need on the paperwork/)
  })

  it('takes up an approval, a caption change and a question sent in one email', () => {
    const t = say(two().deal, 'Video 1: APPROVED. Dana signed off on the cut with the MAYA15 caption.\n\nVideo 2 draft feedback:\n  a) love it, no changes to the footage\n  b) caption: please swap #WeeknightTrio to come first, before #BrightfoldWeeknight\n  c) please confirm the #ad label will be on\n\nIf (b) is done we consider video 2 approved as well - no need to send it back to us.')
    expect(t.decision.notes).toContain('approved_part')
    expect(t.decision.notes).toContain('revision')
    expect(t.deal.closing!.approvedVideos).toEqual([1])
    expect(t.deal.closing!.contentApproved).toBe(false)
    expect(t.email).toMatch(/#ad/)
  })
})

describe('round fifteen play-tests: a founder typing on a phone and a manager who quotes our words back', () => {
  const big = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 3 videos with 180 days of usage rights and can pay $4,300 total.\n\nImogen')
    t = say(t.deal, 'Yes, confirmed. Legal name is Kessel & Rowe Ltd, the signer is Imogen Achterberg, imogen@kesselrowe.example.')
    expect(t.deal.status).toBe('agreed')
    return t
  }
  const pair = (): Turn => {
    let t = say(newDeal('p'), 'Hi, we would like 2 videos with 30 days of Spark Ads and can pay $1,600 total.\n\nKofi')
    t = say(t.deal, 'Yes, confirmed. Legal name is Ember & Ash Foods Ltd, the signer is Kofi Mensah, kofi@emberandash.example.')
    expect(t.deal.status).toBe('agreed')
    return t
  }
  const offer = { lastProposal: [{ label: 'A', fee: 3300, videos: 3 }, { label: 'B', fee: 1800, videos: 3 }], knownVideos: null, inThread: true, phase: 'negotiating' as const }

  it('books "the first 700" as a part payment, not the whole fee', () => {
    const t = say(pair().deal, 'got the invoice from maya thanks. just sent the first 800 by bank transfer, ref EMBER-DEP. can you check it arrived?')
    expect(t.deal.status).toBe('agreed')
    expect(t.deal.closing!.paid).toBe(false)
    expect(t.deal.closing!.depositAmount).toBe(800)
  })

  it('does not count a payment that is only scheduled', () => {
    const t = say(big().deal, "Bram, finance. Your invoice 0412 arrived. I have scheduled the deposit for Friday's payment run: $1,720, being 40% of $4,300, with the remaining $2,580 at net 45.")
    expect(t.reading.signals).not.toContain('payment_sent')
    expect(t.deal.closing!.depositAmount ?? 0).toBe(0)
    expect(t.decision.notes).toContain('net_stands')
    expect(t.deal.agreed!.terms.netDays).toBe(30)
  })

  it('marks one of two videos approved when the other is still to come, and both when the second is approved', () => {
    let t = say(pair().deal, 'new cut of the wings vid is perfect, approved, go ahead and post that one. still waiting on the taste test one')
    expect(t.decision.notes).toContain('approved_part')
    expect(t.deal.closing!.contentApproved).toBe(false)
    t = say(t.deal, 'taste test vid v2 looks great now too, approved. thats both done.')
    expect(t.deal.closing!.contentApproved).toBe(true)
  })

  it('follows approvals video by video, with a change asked on one of them, and answers from its own record', () => {
    let t = say(big().deal, 'Video 1 approved, post it.')
    expect(t.deal.closing!.approvedVideos).toEqual([1])
    t = say(t.deal, 'Video 2 draft (the celeriac remoulade, ha, so she DID have a recipe): approved as is, no changes. Lovely.\n\nVideo 3 draft: not approved yet. One change - she never says "never the dishwasher", which was a must in the brief. Add that line and I\'ll sign it off.')
    expect(t.deal.closing!.approvedVideos).toEqual([1, 2])
    expect(t.decision.notes).toContain('revision')
    expect(t.email).not.toMatch(/no content is marked as approved/)
    t = say(t.deal, 'Revised video 3 received. Video 3 approved.\n\nSo that should be all three approved on your list - 1, 2 and 3. Is that what your records show?')
    expect(t.deal.closing!.contentApproved).toBe(true)
    expect(t.email).toMatch(/all 3 videos are marked as approved/)
  })

  it('prices an extension asked for in other words, once, without re-selling the finished deal', () => {
    for (const ask of ['question - the ads are doing really well for us, the 30 days runs out soon. can we extend the ad rights another 60 days? what would that cost', 'the deal is done, i dont want to rebuy the videos. i just want to keep running the 2 vids as ads (spark ads) for 60 more days after the 30 ends. whats the extra cost for just that, one number']) {
      const t = say(pair().deal, ask)
      expect(t.email).toMatch(/Extending Spark Ads access by 60 days would be about \$/)
      expect(t.email).not.toMatch(/confirming rates/)
      expect(t.deal.agreed!.terms.sparkAdsDays).toBe(30)
    }
  })

  it('reads "210 days instead of 180" as the term last named, and a spelled-out change as a request to change', () => {
    let t = say(big().deal, 'One small change to what we agreed. You wrote "usage rights for 180 days". We\'d like 210 days instead of 180 - one extra month, same three videos, nothing else changes. What would that cost?')
    expect(t.decision.notes).toContain('what_if')
    expect(t.email).toMatch(/usage rights for 210 days: \$/)
    t = say(big().deal, 'Usage rights: from 180 days to 210 days. That is the only change. Fee for the extra 30 days, please.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(210)
    expect(t.deal.agreed!.terms.usageRightsDays).toBe(180)
  })

  it('takes no terms from our own words quoted back, or from a question about our figure', () => {
    let r = readWithRules('You wrote "a single video starts at $650" and then "3 videos, usage rights for 180 days: $4,300". Three times 650 is 1,950. So is the usage-rights portion of that $4,300 really $2,350? Yes or no - and if no, what is the split.', offer)
    expect(r.terms.totalFee).toBeUndefined()
    expect(r.terms.videos).toBeUndefined()
    expect(r.questions.length).toBeGreaterThan(0)
    r = readWithRules('Hm.\n\n> Option B: 3 videos, usage rights for 30 days: $1,800\n\nTwo emails ago you wrote "Option B: 3 videos: $1,900" with no usage rights at all. So now 30 days of usage makes it $100 cheaper?? I\'d love to see the rate card that produces that.\n\nAnyway. I\'ll go to $3,250 for Option A if the upfront comes down from 50% to 30%.', offer)
    expect(r.terms.totalFee?.value).toBe(3250)
    expect(r.terms.upfrontPct?.value).toBe(30)
    expect(r.terms.usageRightsDays).toBeUndefined()
    r = readWithRules('> Option A: 2 videos, usage rights for 180 days: $2,900\n\nNoted. So 3 videos cost us $3,300 and 2 would cost $2,900. I\'ll take that to Bram in the new year and we\'ll see. Not committing to anything today.\n\nThanks, Alex. Happy holidays to you and Maya.', offer)
    expect(r.terms).toEqual({})
    expect(r.intent).toBe('other')
  })

  it('reads a loose figure after what it buys, and lettered options with one withdrawn', () => {
    const r = readWithRules('could you do 2 vids + 30 days ads for like 1.3k and keep the 10%?', { ...offer, lastProposal: [{ label: 'A', fee: 1550, videos: 2 }] })
    expect(r.terms.totalFee?.value).toBe(1300)
    expect(r.terms.sparkAdsDays?.value).toBe(30)
    const first = say(newDeal('p'), 'hey! we want 2 vids for our hot sauce launch, whats the rate\n\nkofi')
    const t = say(first.deal, 'let me lay out a few ways we could do it, tell me which works\n\na) 2 vids 1k flat\nb) a + 30 days of us running them as paid ads = ?\nc) 3 vids twelve hundred\n\nactually scrap c, we dont have enough product for 3 shoots. so a or b.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/Option A: 2 videos: \$/)
    expect(t.email).toMatch(/Option B: 2 videos, Spark Ads access for 30 days: \$/)
    expect(t.email).not.toMatch(/3 videos/)
  })

  it('keeps the level of a final offer when asked about a different package with no price named', () => {
    let t = say(newDeal('p'), 'hey! we want 2 vids with 30 days spark ads, whats the rate\n\nkofi')
    for (let i = 0; i < 6 && !t.deal.finalSent; i++) t = say(t.deal, 'hmm thats a lot. can you do it for $900?')
    expect(t.deal.finalSent).toBe(true)
    const ask = t.deal.lastAsk!
    t = say(t.deal, 'ok and what would just the 2 videos be with no ads at all?')
    if (t.decision.action === 'COUNTER') expect(t.decision.options[0]!.ratio).toBeGreaterThanOrEqual(Math.min(ask, 1) - 0.02)
  })

  it('takes signing details given in passing, and a corrected address', () => {
    let t = say(newDeal('p'), 'Hi, we would like 1 video and can pay $900 total.\n\nKofi')
    t = say(t.deal, 'Yes, confirmed.')
    t = say(t.deal, 'great!! company is Ember & Ash Foods Ltd. ill sign it myself')
    expect(t.deal.details.legalName).toMatch(/^Ember & Ash Foods Ltd/)
    t = say(t.deal, 'thats Kofi Mensah-Lindqvist btw, with a q not a k. email for signing is kofi@emberandahs.example')
    expect(t.deal.details.signerName).toBe('Kofi Mensah-Lindqvist')
    t = say(t.deal, 'ugh typo sorry, its kofi@emberandash.example not ahs. fat thumbs')
    expect(t.deal.details.signerEmail).toBe('kofi@emberandash.example')
    t = say(t.deal, 'hey wheres the contract? havent seen anything come through, in case it got lost')
    expect(t.email).not.toMatch(/parcel/)
  })

  it('answers a question asked beside draft feedback, and does not ask for an address the brand already has', () => {
    let t = say(pair().deal, 'ok watched both drafts. love them. two changes tho: 1) in the wings vid the label is facing away for the first few secs, can she recut the opening so its visible 2) she says "applewood smoked" but it needs to be "smoked low and slow over applewood". also question - do we get the raw files or just the finished vids?')
    expect(t.decision.notes).toContain('revision')
    expect(t.email).toMatch(/[Rr]aw footage/)
    t = say(pair().deal, 'ok found the address on the contract. box went out this morning, royal mail tracking is RM482915530GB. where do i send the deposit, is there an invoice coming')
    expect(t.email).not.toMatch(/shipping address/)
  })

  it('asks whether "ok cool" with a thumbs-up is a yes to the terms just sent', () => {
    const t = say(confirming().deal, 'ok cool 👍')
    expect(t.decision.notes).toContain('yes_check')
    expect(t.deal.status).toBe('open')
  })

  it('reads the sender\'s own words after a colleague\'s forwarded line', () => {
    const r = readWithRules('Agreement received, thanks. Two comments from our legal person, forwarding her line as-is:\n\n---------- Forwarded message ---------\nFrom: Saskia de Wit\n"Clause 4 says usage rights run 180 days but doesn\'t say from when. Please have them add \'from the date each video is first published\'."\n\nI\'ll add: the second point is a nice-to-have, not a dealbreaker. Is it going to cost extra?\n\nImogen', { lastProposal: null, knownVideos: 3, inThread: true, phase: 'agreed', agreedFee: 4300 })
    expect(r.questions.map(q => q.text).join(' ')).toMatch(/cost extra/)
  })
})


describe('the replies are written as the creator, in the first person', () => {
  const threads = readdirSync(new URL('./corpus/play/', import.meta.url)).filter(f => f.endsWith('.json'))
  it('never refers to the creator as someone else in any recorded thread', async () => {
    let replies = 0
    for (const f of threads) {
      const emails = JSON.parse(readFileSync(new URL('./corpus/play/' + f, import.meta.url), 'utf8')) as string[]
      const { steps } = await replay(emails)
      for (const s of steps) {
        if (!s.reply) continue
        replies++
        // a question quoted back as a list item is in the brand's own words
        expect(s.reply.split('\n').filter(l => !l.startsWith('- ')).join('\n'), f).not.toMatch(/@maya|\bthe creator\b|\bon behalf\b|\b(?:she|her|hers)\b|Partnerships for|\bAlex\b/i)
        expect(s.reply.trimEnd().endsWith('Maya'), f).toBe(true)
      }
    }
    expect(replies).toBeGreaterThan(500)
  }, 120_000)

  it('says so honestly when asked whether a person or a program is writing', () => {
    const t = handleInbound(newDeal('v1'), 'Hi Maya, we would like 2 videos for $1,500. Quick one first: is this a bot or are you a real person?', creator)
    expect(t.email).toMatch(/I use an automated assistant/)
    expect(t.email).not.toMatch(/@maya/)
  })

  it('still writes as a named representative when the creator is set up that way', () => {
    const rep = { ...creator, voice: 'representative' as const, signoff: 'Alex\nPartnerships for @maya.cooks' }
    const t = handleInbound(newDeal('v2'), 'Hi, Kofi here from Ember & Ash hot sauce. We would love 2 videos for our new sauce, budget $1,100. Could Maya also come to our launch party in Leeds?', rep)
    expect(t.email).toMatch(/with @maya\.cooks/)
    expect(t.email!.trimEnd().endsWith('Partnerships for @maya.cooks')).toBe(true)
  })
})


describe('round sixteen: a yes that names a higher fee, and payments reported above the fee', () => {
  it('reads "1400 + 10%" as the fee, closes at our lower quote and says which figure stands', async () => {
    const emails = JSON.parse(readFileSync(new URL('./corpus/play/r15-founder.json', import.meta.url), 'utf8')) as string[]
    const { steps } = await replay(emails.slice(0, 12))
    const last = steps.at(-1)!
    expect(last.action).toBe('ACCEPT')
    expect(last.reply).toMatch(/\$1,300 plus 10% commission/)
    expect(last.reply).toMatch(/your email says \$1,400, and my offer was \$1,300/)
  })

  it('never shows a negative balance when the payments reported add up to more than the fee', async () => {
    const emails = JSON.parse(readFileSync(new URL('./corpus/play/r8-rights.json', import.meta.url), 'utf8')) as string[]
    const { steps } = await replay(emails)
    for (const s of steps) expect(s.reply ?? '').not.toMatch(/\$-\d/)
  })
})

describe('round seventeen: several questions in one casual email are each answered', () => {
  const load = () => JSON.parse(readFileSync(new URL('./corpus/play/r15-founder.json', import.meta.url), 'utf8')) as string[]

  it('greets a first name typed in lower case, explains how it works, and sends the creator no non-question', async () => {
    const { steps } = await replay(load().slice(0, 1))
    expect(steps[0]!.reply).toMatch(/^Hi Kofi,/)
    expect(steps[0]!.reply).toMatch(/How it works: we settle the terms by email/)
    expect(steps[0]!.tasks.filter(t => t.startsWith('question'))).toEqual([])
  })

  it('answers platform, timing and who pays shipping in the same reply', async () => {
    const { steps } = await replay(load().slice(0, 2))
    const r = steps[1]!.reply!
    expect(r).toMatch(/The videos are posted on TikTok, on my account/)
    expect(r).toMatch(/goes live within 14 days of the product arriving/)
    expect(r).toMatch(/Shipping the product to me is covered by the sender/)
    expect(steps[1]!.tasks.filter(t => t.startsWith('question'))).toEqual([])
  })

  it('answers questions restated in a chase without a question mark', async () => {
    const { steps } = await replay(load().slice(0, 3))
    expect(steps[2]!.reply).toMatch(/The videos are posted on TikTok, on my account/)
    expect(steps[2]!.reply).toMatch(/On timing: the content goes live within 14 days/)
  })

  it('does not take "come to our launch party" for a question about price', () => {
    const t = handleInbound(newDeal('r17'), 'Hi, Kofi here from Ember & Ash. We would love 2 videos, budget $1,100 in total. Could Maya also come to our launch party in Leeds?', creator)
    expect(t.reading.questions).toEqual([{ text: 'Could Maya also come to our launch party in Leeds?', category: 'other' }])
    expect(t.escalations.length).toBe(1)
  })
})

describe('round seventeen: a non-answer gets concrete options, not the same question again', () => {
  const play = (emails: string[]) => { let deal = newDeal('r17b'); return emails.map((e) => { const t = handleInbound(deal, e, creator); deal = t.deal; return t }) }

  it('suggests priced packages when the brand answers a clarifying question with "what do you suggest?"', () => {
    const [a, b] = play(['Hi Maya, Sam from Brightleaf Tea. We want some videos and usage rights, budget around $2,000. Thoughts?', 'not sure really, what do you suggest?'])
    expect(a!.decision.action).toBe('CLARIFY')
    expect(a!.email).toMatch(/^Hi Sam,/)
    expect(b!.decision.action).toBe('COUNTER')
    expect(b!.decision.suggested).toBe(true)
    expect(b!.email).toMatch(/Option A: 1 video, usage rights for 30 days: \$800/)
    expect(b!.email).toMatch(/Option B: 2 videos, usage rights for 30 days: \$1,575/)
    expect(b!.escalations).toEqual([])
  })

  it('prices both ends of "2 or 3 videos" at once and takes "ok B then" as the choice', () => {
    const [a, b] = play(['Hi Maya, Jo from Peak Oats here. We would like 2 or 3 videos, what would that cost?', 'ok B then'])
    expect(a!.decision.action).toBe('COUNTER')
    expect(a!.email).toMatch(/Option A: 2 videos: \$1,300/)
    expect(a!.email).toMatch(/Option B: 3 videos: \$1,950/)
    expect(b!.decision.action).toBe('ACCEPT')
    expect(b!.deal.agreed!.terms.videos).toBe(3)
  })

  it('does not send the starting-rates note twice: the second empty message gets a proposal', () => {
    const [a, b, c] = play(['hi do you do collabs', 'cool what are your rates', 'A pls'])
    expect(a!.decision.action).toBe('INFO')
    expect(b!.decision.action).toBe('COUNTER')
    expect(b!.email).toMatch(/Option A: 1 video: \$650/)
    expect(c!.decision.action).toBe('ACCEPT')
    expect(c!.deal.agreed!.terms).toMatchObject({ videos: 1, totalFee: 650 })
  })

  it('asks about a wide range without offering only its two ends', () => {
    const [a] = play(['Hi, we need 2-4 videos. Budget to be decided.'])
    expect(a!.email).toMatch(/How many videos exactly, between 2 and 4\?/)
  })

  it('never greets a place or a common noun as a person', () => {
    for (const e of ['Hello! Fans from Germany here, we love the channel. Priya with Oat Co. 2 videos for $900?', 'Hi Maya! Proposal from Oat Co attached, 2 videos for $900?'])
      expect(play([e])[0]!.email).toMatch(/^Hi,/)
  })
})

describe('round seventeen: a new brief after a finished deal, and how payment works', () => {
  const done = () => {
    let deal = newDeal('r17c')
    for (const e of ['Hi, Sam from Kestrel & Pine. 3 videos for $1,950 total?', 'Yes, confirmed, that works.']) deal = handleInbound(deal, e, creator).deal
    return { ...deal, status: 'complete' as const, closing: { ...deal.closing!, contractSigned: true, productShipped: true, contentApproved: true, paid: true, depositPaid: true } }
  }

  it('negotiates a full new brief sent after the first deal is finished, and keeps the finished deal on record', () => {
    const t = handleInbound(done(), "Good morning,\n\nI'm Sam from Kestrel & Pine, we make a vitamin C serum.\nWe're launching on March 1.\n\nDeliverables: 3 videos Compensation: USD 1,200 Payment is 50% upfront and the balance net 30.\n\nBest,\nSam", creator)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.deal.status).toBe('open')
    expect(t.deal.finished).toHaveLength(1)
    expect(t.deal.finished![0]!.agreed.terms.totalFee).toBe(1950)
    expect(t.deal.finished![0]!.closing.paid).toBe(true)
  })

  it('answers "how do payments usually work" from the agreed terms', () => {
    let deal = newDeal('r17d')
    for (const e of ['Hi, Sam from Kestrel & Pine. 3 videos for $1,950 total?', 'Yes, confirmed, that works.']) deal = handleInbound(deal, e, creator).deal
    const t = handleInbound(deal, 'How do payments usually work on your side?', creator)
    expect(t.email).toMatch(/Payment is 50% upfront with the balance due net 30 from invoice\./)
    expect(t.escalations).toEqual([])
  })
})

describe('round seventeen: "2 versus 3", and a loose reply to our own suggestion', () => {
  const play = (emails: string[]) => { let deal = newDeal('r17e'); return emails.map((e) => { const t = handleInbound(deal, e, creator); deal = t.deal; return t }) }

  it('prices both when asked what 2 versus 3 videos would cost', () => {
    const [a] = play(['Hi Maya, Jo from Peak Oats. what would 2 versus 3 videos cost?'])
    expect(a!.decision.action).toBe('COUNTER')
    expect(a!.email).toMatch(/Option A: 2 videos: \$1,300/)
    expect(a!.email).toMatch(/Option B: 3 videos: \$1,950/)
  })

  it('restates its suggestion instead of asking "how many videos?" again, then takes a clean offer', () => {
    const t = play(['Hi Maya, Jo from Peak Oats. we want some content, a few bits, flexible', 'like a handful of things idk', 'some vids and maybe stuff for ads', '2 videos for $1,300 total'])
    expect(t.map(x => x.decision.action)).toEqual(['INFO', 'COUNTER', 'REPLY', 'CONFIRM'])
    expect(t[2]!.email).toMatch(/Option B: 2 videos: \$1,300/)
    expect(t[2]!.email).not.toMatch(/How many videos/)
  })
})

describe('round eighteen: budgets, deadlines, bonuses, other platforms and unanswered checks', () => {
  it('reads "budget is $1500" for two videos as the total and answers the deadline question', () => {
    const t = say(newDeal('r18a'), 'Hi Maya, Sam from Brightleaf Tea here. We would love 2 TikTok videos for our launch on the 20th of next month. Budget is $1500. Can you post by then?')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.email).toContain('2 videos: $1,500')
    expect(t.email).toMatch(/On timing: content goes live within 14 days of the product arriving/)
    expect(t.escalations.length).toBe(0)
  })

  it('acknowledges a bonus, says who is paid, and tells the creator about the bonus', () => {
    let t = say(newDeal('r18b'), 'Hi Maya, Sam from Brightleaf Tea here. 2 TikTok videos, $1500 total.')
    t = say(t.deal, 'Great. We can also add a $200 bonus if a video passes 100k views. Who do we send the payment to?')
    expect(t.email).toMatch(/Thank you for the bonus offer/)
    expect(t.email).toMatch(/Payment is made to me directly, against the invoice I send/)
    expect(t.email).not.toMatch(/\$200/)
    expect(t.email).not.toMatch(/need to check on your question/)
    expect(t.escalations.length).toBe(1)
  })

  it('says stories on another platform are not included and keeps the TikTok terms', () => {
    let t = say(newDeal('r18c'), 'Hello Maya! Priya at Nordlys Skincare. 1 TikTok video, $900, 30 days usage.')
    t = say(t.deal, 'We could do $1000 if you can also add 2 stories on IG. Thoughts?')
    expect(t.email).toMatch(/On other platforms: this offer covers TikTok videos on my TikTok account only/)
    expect(t.email).toContain('$900')
    expect(t.email).not.toContain('$1,000')
  })

  it('answers a tentative line about ads with how Spark Ads access works', () => {
    let t = say(newDeal('r18d'), 'Hi Maya, Sam from Brightleaf Tea here. 2 TikTok videos, $1500 total.')
    t = say(t.deal, 'Ok and maybe stuff for ads later??')
    expect(t.email).toMatch(/On ads: Spark Ads access is available and priced by how long you want it/)
  })

  it('puts an unanswered per-video-or-total check once more, then prices the lower reading', () => {
    let t = say(newDeal('r18e'), 'Hi Maya, Jo at Peakline. 3 videos, $700. Interested?')
    expect(t.decision.action).toBe('CLARIFY')
    t = say(t.deal, 'Great! When can you start? We ship tomorrow.')
    expect(t.decision.action).toBe('CLARIFY')
    expect(t.email).toMatch(/Is the \$700 per video/)
    t = say(t.deal, 'ok cool, shipping now')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/3 videos: \$/)
  })

  it('still takes the answer when the check is answered', () => {
    let t = say(newDeal('r18f'), 'Hi Maya, Jo at Peakline. 3 videos, $700. Interested?')
    t = say(t.deal, 'Per video.')
    expect(t.email).toContain('$2,100')
  })
})

describe('round nineteen: a monthly package, a year of usage, a bare length, a stated deadline', () => {
  it('does not take "like 4 videos a month" for a paid-to-like scam, and reads the package', () => {
    const t = say(newDeal('r19a'), 'Hi, is this Maya? My manager wants to know if you would be open to a long term ambassador thing, like 4 videos a month for 3 months at $300 each. Also do you have a media kit?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.reading.terms.videos?.value).toBe(12)
    expect(t.reading.terms.totalFee?.value).toBe(3600)
  })

  it('prices "a year of usage" as 365 days, in a statement or a question', () => {
    let t = say(newDeal('r19b'), 'Hi Maya, 1 video with a year of usage rights.')
    expect(t.reading.terms.usageRightsDays?.value).toBe(365)
    t = say(newDeal('r19c'), 'Hi Maya, 1 video. How much with a year of usage?')
    expect(t.email).toContain('usage rights for 365 days')
  })

  it('ties "ok 90 days is fine" to the one length under discussion and prices it', () => {
    let t = say(newDeal('r19d'), 'Could you do 1 video for $400?')
    t = say(t.deal, 'Fine, $500. But we want to own the content forever. Deal?')
    t = say(t.deal, 'ok 90 days is fine. deal. whats next')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toContain('1 video, usage rights for 90 days')
    expect(t.email).not.toMatch(/Which option/)
  })

  it('answers a deadline that is stated rather than asked', () => {
    let t = say(newDeal('r19e'), 'Could you do 1 video for $400?')
    t = say(t.deal, 'Fine, $500. But we need the video by Dec 20.')
    expect(t.email).toMatch(/On timing: content goes live within 14 days of the product arriving/)
  })
})

describe('round nineteen: a new contact who introduces themselves, and a parcel that "went out"', () => {
  const agreed = (): Turn => {
    let t = say(newDeal('r19f'), 'Hi Maya, Lena from Koru Coffee. 2 videos for $1400 total, 30 days usage. Works?')
    t = say(t.deal, 'Yes confirmed. Legal name Koru Coffee Ltd, signer Lena Ortiz, lena@koru.example')
    expect(t.deal.status).toBe('agreed')
    return t
  }

  it('greets "Hi Maya, Tom here." by name and answers where to send the product', () => {
    const t = say(agreed().deal, 'Hi Maya, Tom here. Where do I send the product?')
    expect(t.email).toMatch(/^Hi Tom,/)
    expect(t.email).toMatch(/shipping address/)
  })

  it('reads "the parcel went out" as the product being sent, and a payment that "went out" as not', () => {
    let t = say(agreed().deal, 'Hi Maya, just to say the parcel went out.')
    expect(t.email).toMatch(/Thanks for sending the product/)
    t = say(agreed().deal, 'Payment of $700 for the deposit went out today via ACH.')
    expect(t.email).not.toMatch(/Thanks for sending the product/)
  })
})

describe('round twenty: product instead of a fee, a bare figure as a yes, and asks about the content', () => {
  it('says product-only is not taken and quotes a paid video', () => {
    const t = say(newDeal('r20a'), 'hi! saw ur vids, we r a new protein bar brand. wld u do a vid for free product? we dont have much budget rn')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/I do not take on product-only collaborations/)
    expect(t.email).toContain('1 video: $650')
  })

  it('reads "ok fine 650" as a figure and never takes more than its own quote', () => {
    let t = say(newDeal('r20b'), 'hi! wld u do a vid for free product? we dont have much budget rn')
    t = say(t.deal, 'hmm ok. can u do $300 and 10% commission then?')
    const quoted = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'ok fine 650. but can we see the script first and can u mention our discount code BAR20')
    expect(t.reading.terms.totalFee?.value).toBe(650)
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]!.terms.totalFee).toBe(quoted)
    expect(t.email).toMatch(/You see a draft of the video before anything is posted/)
    expect(t.email).toMatch(/Yes on the discount code/)
  })

  it('takes a reduced offer before agreement as an offer, not a cancellation', () => {
    let t = say(newDeal('r20d'), 'Hi Maya, Anna from Solstice Swim. 3 videos for $2400 total, 60 days spark ads.')
    t = say(t.deal, 'Actually my boss just told me the budget got cut. We can only do 2 videos now for $1500. Sorry!')
    expect(t.decision.action).not.toBe('HOLD')
    expect(t.email).toMatch(/2 videos/)
  })

  it('reads a copyright transfer as rights without end, caps it, and does not repeat its opener', () => {
    let t = say(newDeal('r20e'), 'Hello, I am reaching out on behalf of Lumen Lighting. We would like to book Maya for 2 TikTok videos and 1 live stream in March. Our budget is USD 3,000 all in including 90 days usage. Please send your terms.')
    t = say(t.deal, 'Thanks. Our legal team requires net 60 payment and full copyright transfer. Is that possible?')
    expect(t.email).toMatch(/the most I can offer on usage rights is 365 days/)
    expect(t.email).toMatch(/Likewise, the most I can offer on payment terms is 30 days/)
    t = say(t.deal, 'Understood on copyright. Net 30 is ok. Can we do 100% payment after posting instead of upfront?')
    expect(t.decision.unchanged).toBe(true)
    expect(t.email).toMatch(/the options stay as they were/)
    expect(t.email).toMatch(/the least I can work with on upfront payment is 50%/)
  })

  it('does not read a year as a fee', () => {
    let t = say(newDeal('r20c'), '1 video for $700?')
    t = say(t.deal, 'ok 2026 works better for us, will come back then')
    expect(t.reading.terms.totalFee).toBeUndefined()
  })
})

describe('round twenty-one: a yes with a figure beside it, a held first email, and questions that went unanswered', () => {
  it('does not take "B sounds good but can you do it for 1200?" as a yes at our price', () => {
    let t = say(newDeal('r21a'), 'Hi Maya! Tessa from Brightside Tea. We have $1,200 set aside for creators this quarter and would love to do something with you. What can we get for that?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([1, 2])
    t = say(t.deal, 'B sounds good but can you do it for 1200?')
    expect(t.reading.terms.totalFee?.value).toBe(1200)
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.agreed).toBeNull()
  })

  it('asks what a lone figure next to a yes means', () => {
    let t = say(newDeal('r21b'), 'We want 2 videos, what are your rates?')
    t = say(t.deal, 'Sounds good, but my boss says 950 max, is that ok?')
    expect(t.decision.action).toBe('CLARIFY')
    expect(t.email).toMatch(/Is \$950 the total fee you are proposing\?/)
    expect(t.deal.agreed).toBeNull()
  })

  it('takes a yes with a street address or an order number as a yes', () => {
    let t = say(newDeal('r21c'), 'We want 2 videos, what are your rates?')
    t = say(t.deal, 'Agreed. Ship to 455 Oak Ave, Austin TX 78701.')
    expect(t.decision.action).toBe('ACCEPT')
    t = say(say(newDeal('r21d'), 'We want 2 videos, what are your rates?').deal, 'Yes, confirmed. Our PO is 4521 and the office is at 1200 Main Street.')
    expect(t.decision.action).toBe('ACCEPT')
  })

  it('keeps a thread held until the creator has looked at its first email', () => {
    const first = 'We want to send you our new blender (retail $250) and pay $600 for a video. We also need the right to use the video on our Amazon listing forever.'
    let t = say(newDeal('r21e'), first)
    expect(t.decision.action).toBe('HOLD')
    const held = t.deal
    t = say(held, 'Hi, just following up on my email. Would love to hear your thoughts on 1 video for $600.')
    expect(t.decision.action).toBe('HOLD')
    expect(t.email).toBeNull()
    // the creator says it is genuine: the first email is read again and answered
    t = handleInbound(held, first, creator, null, { creatorSays: { confirm: [] } })
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/usage rights for 365 days/)
    t = say(t.deal, 'What about 1 year on Amazon instead?')
    expect(t.decision.action).not.toBe('HOLD')
  })

  it('counts a live with a length in front of it, and one video after a month name', () => {
    let t = say(newDeal('r21f'), "Hello Maya, we're interested in a TikTok LIVE to launch our new palette. 1 hour live plus 1 video recap. What's the cost?")
    expect(t.reading.terms.liveStreams?.value).toBe(1)
    expect(t.reading.terms.videos?.value).toBe(1)
    expect(t.decision.options[0]!.terms.liveStreams).toBe(1)
    t = say(newDeal('r21g'), 'Hey, we have a campaign for our new protein bar launching in March. 1 video, $400, live by March 10th. Interested?')
    expect(t.reading.terms.videos?.value).toBe(1)
    expect(t.reading.terms.liveStreams).toBeUndefined()
    expect(t.decision.action).toBe('COUNTER')
  })

  it('drops a right the brand says is not a must', () => {
    let t = say(newDeal('r21h'), 'Hello! 3 videos. We pay $450 per video. We also need 30 day exclusivity.')
    expect(t.decision.options[0]!.terms.exclusivityDays).toBe(30)
    t = say(t.deal, "Can you do $500 per video then? That's our ceiling. Exclusivity is not a must.")
    expect(t.decision.options[0]!.terms.exclusivityDays).toBe(0)
    expect(t.decision.options[0]!.terms.videos).toBe(3)
  })

  it('takes "take it or leave it" as the last offer said again, without apologising for it', () => {
    let t = say(newDeal('r21i'), "Hi, we'd like to book 2 videos. Our standard creator rate is $400 per video, non-negotiable. Please confirm.")
    const before = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'As I said, the rate is non-negotiable. Take it or leave it.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.totalFee).toBeLessThanOrEqual(before)
    expect(t.email).not.toMatch(/sorry you had to say this more than once/)
    t = say(t.deal, "Fine. What's the absolute minimum you'd do 2 videos for?")
    expect(t.email).toMatch(/On price:/)
    expect(t.escalations).toHaveLength(0)
  })

  it('answers raw footage, unposted content, a bundle discount, content rules and whether this is the right address', () => {
    let t = say(newDeal('r21j'), 'We want 2 videos. rates?')
    t = say(t.deal, 'Could you do $900 for both? Also, can we get the raw footage?')
    expect(t.email).toMatch(/On raw footage: the fee covers the finished videos/)
    t = say(newDeal('r21k'), "Hi there, quick q - do you do UGC only (not posted on your account)? We'd need 5 clips for our ads.")
    expect(t.email).toMatch(/On content that is not posted: what I offer here is videos posted on my TikTok account/)
    t = say(say(newDeal('r21l'), 'We want 2 videos with spark ads for 60 days. What would that cost?').deal, 'Can you do a bundle discount if we commit to 4?')
    expect(t.email).toMatch(/There is no fixed volume discount/)
    t = say(newDeal('r21m'), "Hi, is this still the right email for partnerships? We sent a brief last week and haven't heard back.")
    expect(t.email).toMatch(/Yes, this is the right address for partnerships\./)
    t = say(say(say(newDeal('r21n'), "we'd like 1 TikTok video. Budget $700.").deal, "Confirmed, let's go.").deal, 'Product is on its way. Can you make sure to mention the code MAYA10 and not show any competitor candles?')
    expect(t.email).toMatch(/Yes on the discount code/)
    expect(t.email).toMatch(/no competing products will appear in the video/)
  })

  it('answers a stated deadline together with a script request, and a question passed on from a boss', () => {
    let t = say(newDeal('r21o'), 'Budget is $2,000 for 3 videos.')
    t = say(t.deal, 'They need the videos by end of month, and they want to approve scripts. Also 2 rounds of revisions.')
    expect(t.email).toMatch(/On timing: content goes live within 14 days of the product arriving/)
    expect(t.email).toMatch(/You see a draft of each video/)
    t = say(say(newDeal('r21p'), '3 videos, $450 per video.').deal, 'Great. Yes to 3 videos at $1,650. My boss wants to know if you can invoice monthly instead of 50% upfront.')
    expect(t.reading.questions.length).toBeGreaterThan(0)
  })
})

describe('round twenty-two: a yes with a condition, counts with the noun left out, and deals that come back', () => {
  const quoted = (id: string) => say(newDeal(id), 'We want 2 videos, what are your rates?')
  const closed = (id: string) => {
    let t = say(newDeal(id), 'We want 1 video for $900.')
    t = say(t.deal, 'Confirmed. Company: Zest Co, signer Amy Lin, amy@zest.co')
    expect(t.deal.status).toBe('agreed')
    return t
  }

  it('does not close on "let me confirm with my manager"', () => {
    const t = say(quoted('r22a').deal, 'Sounds good, let me confirm with my manager and get back to you.')
    expect(t.decision.action).toBe('WAIT')
    expect(t.deal.agreed).toBeNull()
  })

  it('takes "my manager says yes" as a yes', () => {
    const t = say(quoted('r22b').deal, 'My manager says yes.')
    expect(t.decision.action).toBe('ACCEPT')
  })

  it('does not close on a yes that asks for something extra for free', () => {
    const t = say(quoted('r22c').deal, 'Yes, as long as you throw in a giveaway for our followers.')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/anything on top of it is not included/)
  })

  it('does not close on a yes that hangs on a condition, and passes the condition on', () => {
    const t = say(quoted('r22d').deal, 'Yes, as long as you can deliver before Christmas.')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/On your condition/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })

  it('reads "ok lets do 4" as four videos, not as a yes to two', () => {
    let t = say(newDeal('r22e'), 'Hi Maya, what would 2 videos cost?')
    t = say(t.deal, 'Hmm. And what about 4? Is there a discount if we pay everything upfront?')
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([2, 4])
    expect(t.email).toMatch(/no discount for paying in full upfront/)
    t = say(t.deal, 'Ok lets do 4, paid upfront in full.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.videos).toBe(4)
  })

  it('reprices when the brand names a count we have not priced', () => {
    let t = say(newDeal('r22f'), 'Hi Maya, what would 2 videos cost?')
    t = say(t.deal, 'Ok lets do 4.')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.options[0]?.terms.videos).toBe(4)
  })

  it('reads "3 for 1500" as three videos for $1,500', () => {
    let t = say(newDeal('r22g'), 'What would 2 videos cost?')
    t = say(t.deal, 'Can we do 3 for 1500?')
    expect(t.reading.terms.videos?.value).toBe(3)
    expect(t.reading.terms.totalFee?.value).toBe(1500)
    expect(t.decision.action).toBe('COUNTER')
  })

  it('adds a second video at the price the brand names for it', () => {
    let t = say(newDeal('r22h'), 'We want 1 video for $800.')
    t = say(t.deal, 'That works for one video. For the second we would pay $400.')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 2, totalFee: 1200 })
  })

  it('hears "make it work with 1000" as an offer of $1,000', () => {
    let t = say(newDeal('r22i'), 'We want 2 videos for $1,000.')
    t = say(t.deal, 'Yes but only if you can make it work with 1000.')
    expect(t.reading.terms.totalFee?.value).toBe(1000)
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/\$1,000 in mind/)
  })

  it('says no to a free extra video', () => {
    for (const ask of ['Can you do 4 for the price of 3?', 'Can you throw in an extra video for free?']) {
      const t = say(quoted('r22j').deal, ask)
      expect(t.email).toMatch(/cannot include one for free/)
      expect(t.deal.agreed).toBeNull()
    }
  })

  it('takes "ok lets add it" after a priced what-if as the change, and confirms it first', () => {
    let t = closed('r22k')
    t = say(t.deal, 'What would it cost to add 30 days of usage rights?')
    expect(t.email).toMatch(/\$1,100/)
    t = say(t.deal, 'Ok lets add it.')
    expect(t.decision.options[0]?.terms).toMatchObject({ usageRightsDays: 30, totalFee: 1100 })
    expect(t.deal.agreed?.terms.totalFee).toBe(900)
  })

  it('reinstates a cancelled deal when the brand comes back', () => {
    let t = closed('r22l')
    t = say(t.deal, 'Sorry, budget freeze, we have to cancel.')
    t = say(t.deal, 'Good news, the freeze is lifted. Can we pick this back up?')
    expect(t.email).toMatch(/the deal is on, on the terms we agreed/)
    expect(t.email).not.toMatch(/need to check on your question/)
  })

  it('answers a later shipping date itself', () => {
    const t = say(closed('r22m').deal, 'Heads up, the product will ship two weeks later than planned. Is that a problem?')
    expect(t.email).toMatch(/On the later shipping date: that is fine/)
  })

  it('reads a company given under a label, without a legal suffix', () => {
    expect(closed('r22n').deal.details.legalName).toBe('Zest Co')
  })

  it('prices "same deal as last time" at the last agreed fee', () => {
    let t = say(newDeal('r22o'), 'We want 2 videos for $1,400 total.')
    for (const e of ['Confirmed. Legal name: Petal & Pine LLC. Signer: Dana Wu, dana@petalpine.com', 'Signed and returned!', 'Product shipped today. Brief attached.', 'Both videos approved!', 'Final payment sent, the full $1,400.']) t = say(t.deal, e)
    expect(t.deal.status).toBe('complete')
    const again = say(t.deal, 'Hi again! Ready for round two? Same deal as last time, 2 videos.')
    expect(again.decision.options[0]?.terms).toMatchObject({ videos: 2, totalFee: 1400 })
    const more = say(t.deal, 'We would love 3 more videos, same rate as before.')
    expect(more.decision.options[0]?.terms).toMatchObject({ videos: 3, totalFee: 2100 })
  })
})

describe('round twenty-two: the same doubt twice, and an option named by what it carries', () => {
  it('does not ask "per video or in total?" twice for a raised figure', () => {
    let t = say(newDeal('r22p'), 'yo maya, 2 vids, 700 bucks, u in?')
    expect(t.decision.action).toBe('CLARIFY')
    t = say(t.deal, 'k fine 1100 then')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 2, totalFee: 1100 })
    t = say(t.deal, 'bet. send contract')
    expect(t.deal.agreed?.terms.totalFee).toBe(1100)
  })

  it('picks the option with, or without, the rights when the brand names it that way', () => {
    const open = () => {
      const t = say(newDeal('r22q'), 'We want 3 videos. Budget is between $1,500 and $2,000 depending on usage.')
      return say(t.deal, 'Usage would be 60 days paid ads.')
    }
    expect(open().decision.options.length).toBe(2)
    const withIt = say(open().deal, 'Go with the usage one.')
    expect(withIt.deal.agreed?.terms.sparkAdsDays).toBe(60)
    const without = say(open().deal, 'lets do the one without ads')
    expect(without.deal.agreed?.terms).toMatchObject({ videos: 3, sparkAdsDays: 0 })
  })
})

describe('round twenty-two: two questions answered without the creator', () => {
  it('says partnerships are handled directly', () => {
    const t = say(newDeal('r22r'), 'We would like 2 TikTok videos. Could you share your rates? Also do you work with a manager or directly?')
    expect(t.email).toMatch(/I handle partnerships directly/)
    expect(t.escalations).toEqual([])
  })

  it('says when the product is needed', () => {
    let t = say(newDeal('r22s'), 'We want 1 video for $900.')
    t = say(t.deal, 'Confirmed. Company: Zest Co, signer Amy Lin, amy@zest.co')
    t = say(t.deal, 'When do you need the product by?')
    expect(t.email).toMatch(/Posting is within 14 days of the product arriving/)
  })
})

describe('round twenty-two: a yes to our question about a figure, and a small brand walking away', () => {
  const asked = (id: string) => {
    let t = say(newDeal(id), 'We want 2 videos, what are your rates?')
    t = say(t.deal, 'Sounds good, but my boss says 950 max, is that ok?')
    expect(t.decision.action).toBe('CLARIFY')
    return t
  }

  it('takes "yes" to "is $950 the total you are proposing?" as an offer of $950, not a yes to our price', () => {
    for (const yes of ['yes', 'Yes thats the total']) {
      const t = say(asked('r22t').deal, yes)
      expect(t.deal.agreed).toBeNull()
      expect(t.reading.terms.totalFee?.value).toBe(950)
      expect(t.decision.action).toBe('COUNTER')
    }
  })

  it('keeps that question open across "will get back to you"', () => {
    let t = say(asked('r22u').deal, 'Thanks, will get back to you')
    t = say(t.deal, 'yes it is')
    expect(t.deal.agreed).toBeNull()
    expect(t.reading.terms.totalFee?.value).toBe(950)
  })

  it('closes at our price when the brand drops the figure', () => {
    const t = say(asked('r22v').deal, 'no sorry ignore that, your price is fine. confirmed.')
    expect(t.deal.agreed?.terms.totalFee).toBe(1300)
  })

  it('reads "950 is for one video" as a price per video, and keeps both videos', () => {
    const t = say(asked('r22w').deal, 'no, 950 is for one video')
    expect(t.decision.options[0]?.terms.videos).toBe(2)
    expect(t.deal.agreed).toBeNull()
  })

  it('reads "1,200 and we have a deal?" as an offer', () => {
    let t = say(newDeal('r22x'), 'We want 2 videos for $1,400.')
    t = say(t.deal, 'Wait, I made a typo. I meant $1,040.')
    t = say(t.deal, 'Hmm ok. 1,200 and we have a deal?')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]?.terms.totalFee).toBe(1200)
  })

  it('hears "best we can do is 250", answers a story mention, and takes "nevermind then, thanks anyway" as a no', () => {
    let t = say(newDeal('r22y'), 'Hi! We love your page. We sell protein bars. Would you do 1 video? We can offer $150 plus a box of bars.')
    t = say(t.deal, 'That is way too much for us, we are a small business. Best we can do is 250.')
    expect(t.reading.terms.totalFee?.value).toBe(250)
    expect(t.email).toMatch(/\$250 in mind/)
    t = say(t.deal, 'ok what about just a story mention for 150?')
    expect(t.email).toMatch(/covers TikTok videos on my TikTok account only/)
    t = say(t.deal, 'nevermind then, thanks anyway')
    expect(t.decision.action).toBe('CLOSE')
  })
})

describe('round twenty-three: ranges, deadlines by weekday, and more answers', () => {
  const quoted = (id: string) => say(newDeal(id), 'What are your rates for 1 video?')

  it('reads "around 400-500" as an offer at the top of the range', () => {
    const t = say(quoted('r23a').deal, 'Is that negotiable? We were hoping for something around 400-500.')
    expect(t.reading.terms.totalFee?.value).toBe(500)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/\$500 in mind/)
  })

  it('reads exclusivity "in the snack category for 3 months" beside a year of usage', () => {
    const t = say(quoted('r23b').deal, 'We want exclusivity in the snack category for 3 months and usage for a year')
    expect(t.reading.terms.exclusivityDays?.value).toBe(90)
    expect(t.reading.terms.usageRightsDays?.value).toBe(365)
    expect(t.decision.action).toBe('COUNTER')
  })

  it('answers "we need it by Friday"', () => {
    const t = say(quoted('r23c').deal, 'We need it by Friday. Possible?')
    expect(t.email).toMatch(/On timing: content goes live within 14 days/)
  })

  it('answers instalments, refunds and guarantees itself', () => {
    let t = say(quoted('r23d').deal, 'Can we pay in 3 installments?')
    expect(t.email).toMatch(/payment is in two parts, 50% upfront and the balance net 30/)
    expect(t.escalations).toEqual([])
    for (const ask of ['What if the video underperforms, do we get a refund?', 'Do you offer a money back guarantee?', 'Can you guarantee 100k views?']) {
      t = say(quoted('r23e').deal, ask)
      expect(t.email).toMatch(/no refund or guarantee on views or sales/)
      expect(t.escalations).toEqual([])
    }
  })

  it('prices Spark Ads access asked about after agreement, and adds it only on a yes', () => {
    let t = say(newDeal('r23f'), 'We want 1 video for $900.')
    t = say(t.deal, 'Confirmed. Company: Zest Co, signer Amy Lin, amy@zest.co')
    t = say(t.deal, 'Can we boost it as an ad? What would that cost?')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.email).toMatch(/possible with Spark Ads access/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, '30 days of spark ads access would be good')
    expect(t.email).toMatch(/For reference only/)
    expect(t.deal.agreed?.terms.sparkAdsDays).toBe(0)
    t = say(t.deal, 'ok add it')
    expect(t.deal.agreed?.terms.sparkAdsDays).toBe(0)
    t = say(t.deal, 'yes confirmed')
    expect(t.deal.agreed?.terms.sparkAdsDays).toBe(30)
    expect(t.deal.agreed!.terms.totalFee).toBeGreaterThan(900)
  })

  it('acknowledges a payment promised for later without recording it as paid', () => {
    let t = say(newDeal('r23g'), 'We want 1 video for $900.')
    t = say(t.deal, 'Confirmed. Company: Zest Co, signer Amy Lin, amy@zest.co')
    t = say(t.deal, 'I see you signed. Deposit goes out Monday.')
    expect(t.email).toMatch(/Thanks for the update on the payment, noted/)
    expect(t.deal.closing?.depositPaid ?? false).toBe(false)
    expect(t.escalations).toEqual([])
  })

  it('stays quiet on "will get back to you by Friday"', () => {
    let t = say(newDeal('r23h'), 'What are your rates for 1 video?')
    t = say(t.deal, 'Thanks for this. I need to run it past my boss and will get back to you by Friday.')
    expect(t.decision.action).toBe('WAIT')
    expect(t.email).toBeNull()
  })

  it('reads "a pair of videos" as two', () => {
    const t = say(newDeal('r23i'), 'Hi Maya - we have 1.5k for a pair of videos, plus we would cover a $200 grocery budget for ingredients. Usage 3 months on our socials. Thoughts?')
    expect(t.reading.terms.videos?.value).toBe(2)
    expect(t.decision.action).toBe('COUNTER')
  })

  it('prices both counts for "rate for a single TikTok? Also rate for 3?"', () => {
    const t = say(newDeal('r23j'), 'Hi! Rate for a single TikTok? Also rate for 3?')
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([1, 3])
  })

  it('suggests packages when the brand leaves the deliverables to us', () => {
    const t = say(newDeal('r23k'), 'Budget: $2,000. Deliverables: you tell us. Timeline: ASAP.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.length).toBeGreaterThan(0)
  })

  it('says the fee is paid in money when part of it is offered in product', () => {
    let t = say(newDeal('r23l'), 'We would like half the fee paid in product (our stand mixer retails for $400) and half in cash, for 2 videos at $1,200 total.')
    expect(t.email).toMatch(/the fee is paid in money/)
    expect(t.deal.agreed).toBeNull()
    t = say(say(newDeal('r23m'), 'What are your rates for 2 videos?').deal, 'Could we pay part in store credit?')
    expect(t.email).toMatch(/the fee is paid in money/)
  })

  it('holds the agreed price against "$1,000 or we walk", and tells the creator', () => {
    let t = say(newDeal('r23n'), 'We want 2 videos for $1,400.')
    t = say(t.deal, 'confirmed')
    t = say(t.deal, 'Our new marketing director wants to renegotiate. $1,000 for the 2 videos or we walk.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms.totalFee).toBe(1400)
    expect(t.escalations.join(' ')).toMatch(/cut the agreed fee from \$1,400 to \$1,000/)
    t = say(t.deal, 'Fine. We will honor the original deal.')
    expect(t.deal.agreed?.terms.totalFee).toBe(1400)
  })

  it('does not take "yes to 2 videos, no to that price" as a yes, and asks for their budget', () => {
    const q = () => say(newDeal('r23o'), 'What are your rates for 2 videos?')
    for (const no of ['yes to 2 videos, no to that price', 'That is too expensive.', 'Love it, but the price is too high for us.', 'Great, 2 videos works. Cant do that fee though.']) {
      const t = say(q().deal, no)
      expect(t.deal.agreed).toBeNull()
      expect(t.email).toMatch(/Tell me the budget you are working with/)
      expect(t.decision.options[0]?.terms.totalFee ?? t.deal.lastProposal?.[0]?.terms.totalFee).toBe(1300)
    }
    for (const yes of ['The price is fine, lets go.', 'No issue with the price. Confirmed.']) expect(say(q().deal, yes).decision.action).toBe('ACCEPT')
  })

  it('answers "is that USD?" beside a yes', () => {
    let t = say(newDeal('r23p'), 'What are your rates for 2 videos?')
    t = say(t.deal, 'Sounds good!! One question though - is that USD?')
    expect(t.email).toMatch(/all figures are in US dollars/)
    expect(t.escalations).toEqual([])
  })

  it('does not close on a yes that carries an exception, an assumption or another currency', () => {
    const q = () => say(newDeal('r23q'), 'What are your rates for 2 videos?')
    for (const m of ['That works, assuming usage rights are included.', 'Yes to everything except the upfront payment.']) {
      const t = say(q().deal, m)
      expect(t.deal.agreed).toBeNull()
      expect(t.email).toMatch(/On your condition: I need to check that/)
      expect(t.escalations.length).toBe(1)
    }
    let t = say(q().deal, 'Agreed at $1,300 CAD.')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/my prices are in US dollars/)
    t = say(t.deal, 'USD is fine. confirmed')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.totalFee).toBe(1300)
  })

  it('does not close on a yes that is taken back or still needs sign-off', () => {
    for (const m of ['I think we can make that work, let me confirm budget first', 'Yes... actually no, let me check something first.']) {
      const t = say(say(newDeal('r23r'), 'What are your rates for 2 videos?').deal, m)
      expect(t.deal.agreed).toBeNull()
      expect(t.decision.action).not.toBe('ACCEPT')
    }
  })

  it('reads "we would say yes at 1,000" as an offer of $1,000', () => {
    const t = say(say(newDeal('r23s'), 'What are your rates for 2 videos?').deal, 'We would say yes at 1,000.')
    expect(t.reading.terms.totalFee?.value).toBe(1000)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.deal.agreed).toBeNull()
  })

  it('records nothing from a returned deposit, an unsure approval or a corrected amount, and passes each on', () => {
    const live = () => say(say(say(newDeal('r23t'), 'We want 2 videos for $1,400 total.').deal, 'Confirmed. Legal name: Petal & Pine LLC. Signer: Dana Wu, dana@petalpine.com').deal, 'Signed and returned!')
    for (const m of ['Have you received the deposit? Our bank says it was returned.', 'I think the video is approved? Checking with my boss.', 'We paid $700. Wait, no, $70. Typo.', 'Payment failed, we will retry tomorrow.']) {
      const before = live()
      const t = say(before.deal, m)
      expect(t.deal.closing?.depositPaid).toBe(before.deal.closing?.depositPaid)
      expect(t.deal.closing?.approvedVideos ?? []).toEqual(before.deal.closing?.approvedVideos ?? [])
      expect(t.deal.agreed?.terms.totalFee).toBe(1400)
      expect(t.escalations.length).toBe(1)
    }
    const t = say(live().deal, 'The first video is approved, the second needs work.')
    expect(t.deal.closing?.approvedVideos).toEqual([1])
  })

  it('passes a reported mistake in the contract to the creator', () => {
    let t = say(say(newDeal('r23u'), 'We want 2 videos for $1,400 total.').deal, 'Confirmed. Legal name: Petal & Pine LLC. Signer: Dana Wu, dana@petalpine.com')
    t = say(t.deal, 'The contract has a mistake: it says 3 videos.')
    expect(t.email).toMatch(/I will check it against the terms we agreed/)
    expect(t.escalations.length).toBe(1)
    expect(t.deal.agreed?.terms.videos).toBe(2)
  })
})

describe('round twenty-four: fees said plainly, pay per view, and asks with no figure', () => {
  const quoted = () => say(newDeal('r24'), 'What are your rates for 2 videos?')

  it('reads "the fee is $600 for one video" as an offer, and not a bank fee as one', () => {
    for (const m of ['The fee is $600 for one video.', 'Our fee is $900 for one video.']) expect(say(newDeal('r24a'), m).reading.terms.totalFee?.value).toBe(Number(/\$(\d+)/.exec(m)![1]))
    expect(say(newDeal('r24b'), 'We want one video. The wire fee is $25 on our side.').reading.terms.totalFee).toBeUndefined()
  })

  it('keeps the fee and the video count when a bonus is tacked on', () => {
    for (const m of ['$700 for 1 video and a bonus of $100 per 100k views', 'We can pay $600 for one video with a $200 bonus.']) {
      const t = say(newDeal('r24c'), m)
      expect(t.reading.terms.videos?.value).toBe(1)
      expect(t.reading.terms.totalFee?.value).toBe(Number(/\$(\d+)/.exec(m)![1]))
    }
    const t = say(quoted().deal, 'I can do $1,200 now and another $200 if the videos perform.')
    expect(t.reading.terms.totalFee?.value).toBe(1200)
  })

  it('says the fee is fixed when pay per view is offered, and does not read the cap as a fee', () => {
    const t = say(newDeal('r24d'), 'We pay creators $50 per 1,000 views, capped at $2,000. Interested?')
    expect(t.reading.terms.totalFee).toBeUndefined()
    expect(t.email).toMatch(/fixed fee per video, not for pay per view/)
  })

  it('asks for a figure when asked to split the difference or meet in the middle', () => {
    for (const m of ['Can we split the difference?', 'Meet me in the middle?', 'Is $1,300 your best price?', 'Any wiggle room on that?']) {
      const t = say(quoted().deal, m)
      expect(t.email).toMatch(/Tell me the budget you are working with/)
      expect(t.escalations).toEqual([])
      expect(t.deal.agreed).toBeNull()
      expect(t.decision.options[0]?.terms.totalFee).toBe(1300)
      expect(t.reading.signals).not.toContain('handoff')
    }
  })

  it('reads "no more than 1k" as their figure', () => {
    for (const m of ['My boss says no more than 1k. Sorry :(', 'No more than 1,000.']) expect(say(quoted().deal, m).reading.terms.totalFee?.value).toBe(1000)
    expect(say(quoted().deal, 'We cannot go higher than $1,100.').reading.terms.totalFee?.value).toBe(1100)
  })

  it('takes a what-if with its own price as an offer for that count', () => {
    const t = say(quoted().deal, 'What if we did 3 videos, would you do $1,700?')
    expect(t.reading.terms.videos?.value).toBe(3)
    expect(t.reading.terms.totalFee?.value).toBe(1700)
    expect(t.decision.options[0]?.terms.videos).toBe(3)
    const w = say(quoted().deal, 'What if we did 3 videos?')
    expect(w.decision.options.map(o => o.terms.videos)).toEqual([2, 3])
  })

  it('answers short questions about the quote instead of repeating it', () => {
    const ask = (m: string) => say(quoted().deal, m)
    for (const m of ['Is that per video??', 'Is that for both?', 'ok, is that the total?']) {
      const t = ask(m)
      expect(t.email).toMatch(/The \$1,300 is the total for both videos, not a price per video/)
      expect(t.escalations).toEqual([])
    }
    expect(ask('Does that include usage rights?').email).toMatch(/No: the \$1,300 covers the videos posted on my TikTok account\. Usage rights are priced on top/)
    expect(ask('Does that include whitelisting?').email).toMatch(/Spark Ads access is priced on top/)
    const withRights = say(say(newDeal('r24u'), 'What are your rates for 2 videos with 30 days usage rights?').deal, 'Does that include usage rights?')
    expect(withRights.email).toMatch(/Yes: the \$[\d,]+ includes usage rights for 30 days/)
    expect(ask('Sorry for the delay, I was on vacation. Is the offer still valid?').email).toMatch(/Yes, it is\./)
    expect(ask('Wait, does that include tax?').escalations.length).toBe(1)
  })

  it('gives a breakdown of the fee when finance asks for one', () => {
    for (const m of ['I forwarded your quote to finance. They asked for a breakdown of the fee.', 'Can you send a breakdown of the fee?']) {
      const t = say(quoted().deal, m)
      expect(t.email).toMatch(/On the breakdown: the \$1,300 is 2 videos at \$650 each/)
      expect(t.escalations).toEqual([])
    }
  })

  it('takes "way more than we paid the last creator" as a price objection', () => {
    const t = say(quoted().deal, "lol that's way more than we paid the last creator")
    expect(t.email).toMatch(/Tell me the budget you are working with/)
    expect(t.deal.agreed).toBeNull()
  })

  it('reads the signer from "I\'ll sign, I\'m Dana Wu", a slash line and a changed signer', () => {
    const live = () => say(say(newDeal('r24v'), 'We want 2 videos for $1,400 total.').deal, 'confirmed')
    let t = say(live().deal, "Company: Petal & Pine LLC. I'll sign, I'm Dana Wu (dana@petalpine.com).")
    expect(t.deal.details).toMatchObject({ legalName: 'Petal & Pine LLC', signerName: 'Dana Wu', signerEmail: 'dana@petalpine.com' })
    expect(t.email).toMatch(/that is everything I need for the agreement/)
    t = say(live().deal, 'petal & pine llc / dana wu / dana@petalpine.com')
    expect(t.deal.details.signerName).toBe('Dana Wu')
    t = say(live().deal, "Actually the signer changed: it's now Mark Lee, mark@petalpine.com, not Dana.")
    expect(t.deal.details.signerName).toBe('Mark Lee')
    t = say(live().deal, 'Why do you need our legal name?')
    expect(t.email).toMatch(/the agreement names the company as the contracting party/)
    expect(t.escalations).toEqual([])
  })

  it('prices "add a third video" and "one more video" after agreement as a change to confirm', () => {
    const live = () => say(say(newDeal('r24w'), 'We want 2 videos for $1,400 total.').deal, 'Confirmed. Legal name: Petal & Pine LLC. Signer: Dana Wu, dana@petalpine.com')
    for (const m of ['Add a third video. Same rate.', 'Can we add a third video at the same per-video rate?', 'Please add one more video.']) {
      const t = say(live().deal, m)
      expect(t.decision.action).toBe('COUNTER')
      expect(t.decision.options[0]?.terms).toMatchObject({ videos: 3, totalFee: 2100 })
      expect(t.deal.agreed?.terms.videos).toBe(2)
    }
    for (const m of ['How much would a third video cost?', 'What would it cost to add another video?']) {
      const t = say(live().deal, m)
      expect(t.email).toMatch(/For reference only, and without changing anything we have agreed, that would be:\s+3 videos: \$2,100/)
      expect(t.escalations).toEqual([])
    }
    const t = say(live().deal, 'Can you add a fourth video?')
    expect(t.deal.closing?.revisionsUsed ?? 0).toBe(0)
    expect(t.escalations.length).toBe(1)
    const w = say(live().deal, 'Add whitelisting for 30 days please. Send the updated total.')
    expect(w.decision.action).toBe('COUNTER')
    expect(w.decision.options[0]?.terms.sparkAdsDays).toBe(30)
  })

  it('re-prices when the brand drops the ads, instead of keeping the budget named for more', () => {
    let t = say(newDeal('r24x'), 'We were thinking 2 videos and we would want to run them as ads for a month. What would that be?')
    expect(t.decision.options[0]?.terms.sparkAdsDays).toBe(30)
    t = say(t.deal, 'Hmm, that is above what we planned. Our budget is $1,500. Is there anything you can do?')
    expect(t.decision.options[0]?.terms.totalFee).toBe(1500)
    expect(t.escalations).toEqual([])
    t = say(t.deal, 'What if we drop the ads and just do the 2 videos?')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 2, sparkAdsDays: 0 })
    expect(t.decision.options[0]!.terms.totalFee).toBeLessThanOrEqual(1300)
    expect(t.escalations).toEqual([])
  })

  it('splits the difference when the brand has named a figure', () => {
    let t = say(quoted().deal, 'we can do 1000')
    t = say(t.deal, 'Can we split the difference?')
    expect(t.decision.options[0]?.terms.totalFee).toBe(1140)
    expect(t.email).not.toMatch(/Tell me the budget/)
  })

  it('reads "with ads for a month" as paid-ad access', () => {
    for (const [m, d] of [['What do you charge for 2 videos with ads for a month?', 30], ['We want 2 videos plus paid ads for 30 days.', 30], ['2 videos, and we will run ads on them for 60 days', 60]] as const)
      expect(say(newDeal('r24y'), m).reading.terms.sparkAdsDays?.value).toBe(d)
    expect(say(newDeal('r24z'), 'Our ads team will review. 2 videos for $1,400, payment in 30 days.').reading.terms.sparkAdsDays).toBeUndefined()
  })

  it('follows an agency through a shrinking package and closes at the figure they approved', () => {
    let t = say(newDeal('r24ag'), 'Hi Maya - Jordan at Brightside Agency. We rep a DTC cookware brand. Q1 campaign: 3 TikToks, 60 days whitelisting, 90 days category exclusivity (cookware). Budget TBD. Can you send rates + your media kit?')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 3, sparkAdsDays: 60, exclusivityDays: 90 })
    t = say(t.deal, 'That is steep. The client has $2,800 all-in. They care most about the whitelisting. Could we lose the exclusivity to get there?')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 3, sparkAdsDays: 60, exclusivityDays: 0, totalFee: 2800 })
    t = say(t.deal, 'Client came back: they can do $2,400 for 3 videos + 60 days whitelisting. That is their ceiling.')
    expect(t.decision.options[0]?.terms.exclusivityDays).toBe(0)
    t = say(t.deal, 'What about 2 videos + 60 days whitelisting for $2,000?')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 2, sparkAdsDays: 60, totalFee: 2000 })
    t = say(t.deal, 'OK 2 videos + whitelisting at 2,000 is approved on our side. Two questions before we paper it: 1) can the client review scripts before filming? 2) what happens if a video underperforms?')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms).toMatchObject({ videos: 2, sparkAdsDays: 60, exclusivityDays: 0, totalFee: 2000 })
    t = say(t.deal, 'Legal has a redline: they want net 60 instead of net 30. Standard for agency clients.')
    expect(t.deal.agreed?.terms.netDays).toBe(30)
  })

  it('carries a small business from a gifted ask to a signed deal', () => {
    let t = say(newDeal('r24sb'), 'hey maya!! love ur vids. we make hot sauce (small batch, family biz). would u be down to try some and post about it? we can send a box')
    expect(t.decision.action).toBe('INFO')
    expect(t.email).toMatch(/a single video starts at \$650/)
    t = say(t.deal, 'ah ok makes sense. whats the cheapest option then')
    expect(t.email).toMatch(/The smallest package is a single video/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, '650 is a lot for us tbh. could u do 400? we could also give u a discount code for ur followers')
    t = say(t.deal, 'hmm ok. what do we actually get for 650')
    expect(t.email).toMatch(/What the fee covers: 1 video, filmed and edited by me and posted on my TikTok account/)
    t = say(t.deal, 'alright lets do it. 600?')
    expect(t.decision.action).toBe('CONFIRM')
    t = say(t.deal, 'fine 650. but can it be up by the 20th? we have a farmers market that weekend')
    expect(t.deal.agreed?.terms.totalFee).toBe(600)
    expect(t.email).toMatch(/Let me check the date against my schedule/)
    expect(t.escalations.join(' ')).toMatch(/live on the 20th/)
    t = say(t.deal, 'we can ship tmrw. how much extra for the rush')
    expect(t.email).toMatch(/tell me how many days from arrival you need and I will quote the change/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, 'its just me lol. Firebird Sauce Co, Tomas Reyes, tomas@firebirdsauce.com')
    expect(t.deal.details).toMatchObject({ legalName: 'Firebird Sauce Co', signerName: 'Tomas Reyes', signerEmail: 'tomas@firebirdsauce.com' })
    t = say(t.deal, 'signed. do i pay now? how')
    expect(t.email).toMatch(/the upfront part, \$300, is due once the agreement is signed/)
  })

  it('prices a rush after agreement, and only quotes it when asked what it would cost', () => {
    const live = () => say(say(newDeal('r24ru'), 'We want 1 video for $650.').deal, 'confirmed')
    let t = say(live().deal, 'Rush it, we need it in 3 days.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms).toMatchObject({ turnaroundDays: 3, totalFee: 825 })
    expect(t.deal.agreed?.terms.turnaroundDays).toBe(14)
    t = say(live().deal, 'How much for a 3 day turnaround?')
    expect(t.email).toMatch(/For reference only, and without changing anything we have agreed/)
    expect(t.deal.agreed?.terms.turnaroundDays).toBe(14)
    t = say(live().deal, 'ok do the rush. 5 days')
    expect(t.decision.options[0]?.terms.turnaroundDays).toBe(5)
    expect(say(live().deal, 'The turnaround on the last draft was great, thanks!').decision.action).toBe('WAIT')
  })

  it('carries a formal procurement thread from quote to a paid extension', () => {
    let t = say(newDeal('r24en'), 'Dear Maya, Nordhaven Appliances is planning a Q1 campaign. We would require 2 TikTok videos with usage rights for 90 days. Please provide your pricing.')
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'Thank you. Does the usage licence cover Meta and YouTube placements, or TikTok only? And is the 90 days counted from posting?')
    expect(t.email).toMatch(/usage rights let you post the videos on your own channels and site on any platform/)
    expect(t.email).toMatch(/The 90 days of usage rights run from the first post/)
    expect(t.email).not.toMatch(/Content goes live within/)
    expect(t.escalations.join(' ')).toMatch(/usage licence cover Meta and YouTube placements/)
    t = say(t.deal, `We can proceed at $${fee + 200} provided payment terms are net 45, which is our company policy for all suppliers.`)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.map(o => o.terms.totalFee)).toEqual([fee])
    t = say(t.deal, 'Very well, net 30. Please proceed. Our legal entity is Nordhaven Appliances GmbH. The agreement should be signed by our Marketing Director, Dr. Ingrid Solberg (ingrid.solberg@nordhaven.example). Please reference PO 77120 on all invoices.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms).toMatchObject({ totalFee: fee, netDays: 30, usageRightsDays: 90 })
    expect(t.deal.details).toMatchObject({ legalName: 'Nordhaven Appliances GmbH', signerName: 'Ingrid Solberg', signerEmail: 'ingrid.solberg@nordhaven.example' })
    t = say(t.deal, 'Both videos approved. Separately, we would like to extend usage rights by three months, what would that cost?')
    expect(t.email).toMatch(/Extending the usage rights by 90 days would be about \$/)
    expect(t.deal.agreed?.terms.usageRightsDays).toBe(90)
    t = say(t.deal, 'Yes please, go ahead.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms.usageRightsDays).toBe(180)
    expect(t.email).not.toMatch(/glad you are happy/)
  })

  it('reads an extension in weeks or months, and lets the brand drop it once priced', () => {
    const live = () => say(say(newDeal('r24ex'), 'We want 2 videos with usage rights for 90 days. Pricing?').deal, 'Please proceed.')
    expect(live().decision.action).toBe('ACCEPT')
    let t = say(live().deal, 'Please extend the usage rights for another month.')
    expect(t.decision.options[0]?.terms.usageRightsDays).toBe(120)
    t = say(live().deal, 'We want to keep using the videos for a further 6 weeks.')
    expect(t.decision.options[0]?.terms.usageRightsDays).toBe(132)
    t = say(live().deal, 'Can we extend the usage by another 3 months? What is the cost?')
    expect(t.email).toMatch(/Extending the usage rights by 90 days would be about/)
    t = say(t.deal, 'That is too much, leave it.')
    expect(t.email).toMatch(/nothing changes, and the terms we agreed stay exactly as they are/)
    expect(t.escalations).toEqual([])
    expect(t.deal.agreed?.terms.usageRightsDays).toBe(90)
  })

  it('does not take "we can proceed at a lower price" or "go ahead and post" as a yes to the quote', () => {
    const open = () => say(newDeal('r24pr'), 'We want 2 videos with usage rights for 90 days. Pricing?')
    expect(say(open().deal, 'We can proceed at $900 if you include whitelisting.').decision.action).not.toBe('ACCEPT')
    expect(say(open().deal, 'We would like to proceed. Could you do $1,500?').decision.action).not.toBe('ACCEPT')
  })
})

describe('round twenty-five: whole threads with small brands', () => {
  it('greets the person, not "Hi", and answers the closing questions itself', () => {
    let t = say(newDeal('r25a'), "Hey Maya! Priya here from Glow Theory skincare. We'd love 3 videos. What are your rates?")
    t = say(t.deal, 'Hi again, boss says we can do $2,400 for the three videos with 30 days of spark ads. Does that work?')
    expect(t.email).toMatch(/^Hi Priya,/)
    t = say(t.deal, "Ok fine, let's go with that. Do you need anything from us?")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.email).toMatch(/could you send me the company's legal name/)
    expect(t.email).not.toMatch(/I need to check on your question/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, "Glow Theory Inc. I'll be signing, priya@glowtheory.example")
    expect(t.email).toMatch(/could you send me your full name, as it should appear on the agreement\?/)
  })

  it('reads contract details given as person, company, address', () => {
    const open = () => say(newDeal('r25b'), 'We want 1 video. Pricing?')
    for (const m of ["Deal. I'm the owner, Marcus Hale, TrailForge Outdoors LLC, marcus@trailforge.example.", "Deal. I'm Marcus Hale, owner of TrailForge Outdoors LLC. marcus@trailforge.example"]) {
      const t = say(open().deal, m)
      expect(t.decision.action).toBe('ACCEPT')
      expect(t.deal.details).toMatchObject({ legalName: 'TrailForge Outdoors LLC', signerName: 'Marcus Hale', signerEmail: 'marcus@trailforge.example' })
    }
  })

  it('answers what it can after agreement and hands the creator what only they know', () => {
    const live = () => say(say(newDeal('r25c'), 'We want 1 video. Pricing?').deal, 'Confirmed. Glow Inc, Priya Shah, p@glow.example')
    let t = say(live().deal, "Quick question before I sign - what happens if the video doesn't get many views? Do we get a refund?")
    expect(t.email).toMatch(/there is no refund or guarantee on views or sales/)
    expect(t.email).not.toMatch(/I need to check on your question/)
    t = say(live().deal, 'Signed and sent back. Boots ship Monday, size 9 right?')
    expect(t.escalations.join(' ')).toMatch(/size 9 right\?/)
    t = say(live().deal, 'How long would we be able to use the video?')
    expect(t.email).toMatch(/needs usage rights, which are not part of what we agreed/)
    t = say(live().deal, 'Perfect, approved. When do we pay the second half?')
    expect(t.email).toMatch(/glad you are happy with it/)
    t = say(live().deal, 'Paid the balance just now. Would you be up for doing this again in the spring with our SPF?')
    expect(t.email).toMatch(/Thanks for the payment update/)
    expect(t.email).toMatch(/On working together again: yes, I would be glad to/)
    expect(t.escalations.join(' ')).toMatch(/work together again/)
    expect(t.deal.agreed?.terms.videos).toBe(1)
    t = say(live().deal, 'Can you do the intro again but shorter?')
    expect(t.email).not.toMatch(/On working together again/)
  })
})

describe('round twenty-five: an agency thread', () => {
  const thread = () => {
    let t = say(newDeal('r25ag'), "Hi Maya, I'm Dana at BrightSide Media, we rep Lumo (smart desk lamps). Client wants 2 TikToks + 60 days whitelisting + 6 month exclusivity in home office lighting. Budget is 3k all in.")
    t = say(t.deal, "Ok so if we drop exclusivity to 90 days what are we at?")
    t = say(t.deal, 'Client approved $3,400 for 2 videos, 60 days whitelisting, 90 days exclusivity. But they need net 60 payment terms and want to pay 100% after posting. Standard for them.')
    return t
  }

  it('offers no cheaper alternatives to a brand already above the quote that only asks for longer payment terms', () => {
    let t = thread()
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'Fine, 50% upfront. Net 45?')
    expect(t.decision.options.map(o => o.terms.totalFee)).toEqual([fee])
    expect(t.email).toMatch(/the most I can offer on payment terms is 30 days/)
    t = say(t.deal, 'ok net 30 then. confirmed. contracting entity is Lumo Lighting Inc, signer is Raj Mehta, raj.mehta@lumo.example, invoices go to ap@lumo.example')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms).toMatchObject({ totalFee: fee, netDays: 30, upfrontPct: 50 })
  })

  it('does not read the audience discount code in a brief as a discount on the fee', () => {
    let t = thread()
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'Brief attached. Key messages: 1) flicker free 2) app control 3) 20% off with code MAYA20. Please no mention of competitor brands. Draft due by March 10.')
    expect(t.decision.options.every(o => o.terms.totalFee === fee)).toBe(true)
    expect(t.deal.position.totalFee === null || t.deal.position.totalFee >= fee).toBe(true)
    const one = say(say(newDeal('r25dc'), 'We want 1 video. Pricing?').deal, 'Sounds good. The CTA should be 15% off for your followers with code MAYA15.')
    expect(one.decision.options.every(o => o.terms.totalFee === 650) && one.deal.position.totalFee !== 553).toBe(true)
    const ask = say(say(newDeal('r25dd'), 'We want 1 video. Pricing?').deal, 'Can you do 10% off?')
    expect(ask.reading.terms.totalFee?.value).toBe(585)
  })

  it('prices more boosting after agreement, and books it only on a go-ahead', () => {
    let t = thread()
    t = say(t.deal, 'ok net 30 then. confirmed. contracting entity is Lumo Lighting Inc, signer is Raj Mehta, raj.mehta@lumo.example')
    const fee = t.deal.agreed!.terms.totalFee
    t = say(t.deal, 'Understood on the extra revision. Go ahead with one round.')
    expect(t.decision.options.length).toBe(0)
    expect(t.deal.agreed?.terms.revisions).toBe(1)
    t = say(t.deal, 'Video 1 is live and doing great! Client wants to boost it for an extra 30 days beyond the 60. Cost?')
    expect(t.email).toMatch(/Extending Spark Ads access by 30 days would be about \$/)
    expect(t.email).not.toMatch(/It will go live as agreed/)
    t = say(t.deal, 'Approved, add the 30 days. Send updated paperwork to Raj.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms.sparkAdsDays).toBe(90)
    expect(t.decision.options[0]!.terms.totalFee).toBeGreaterThan(fee)
    expect(t.deal.agreed?.terms.sparkAdsDays).toBe(60)
  })
})

describe('round twenty-five: prices meant for the audience', () => {
  it('does not take a product price, a shipping threshold or a bundle price as the fee offered', () => {
    const open = () => say(newDeal('r25pp'), 'We want 2 videos. Pricing?')
    for (const m of [
      'Talking points: 30% off sitewide, free shipping over $50.',
      'The lamp is $129 and your code takes 15% off.',
      'The product retails at $249 but followers get it for $199 with your link.',
      'Fine with us. Mention the 2 for $30 bundle deal in the video.',
      'Yes. Also our Black Friday sale is 40% off everything.'
    ]) {
      const t = say(open().deal, m)
      expect(t.reading.terms.totalFee, m).toBeUndefined()
      expect(t.reading.terms.videos, m).toBeUndefined()
      expect(t.decision.options.every(o => o.terms.totalFee === 1300), m).toBe(true)
    }
    expect(say(open().deal, 'Could you do 3 for $1,500?').reading.terms).toMatchObject({ videos: { value: 3 }, totalFee: { value: 1500 } })
    expect(say(open().deal, 'We can pay $900 for the two.').reading.terms.totalFee?.value).toBe(900)
  })
})

describe('round twenty-six: a seller writing in plain, non-native English', () => {
  const open = () => say(newDeal('r26a'), 'We want 1 video. Pricing?')

  it('reads "ok 550 we can accept" as their figure, and "use on amazon listing forever" as usage rights', () => {
    const t = say(open().deal, 'ok 550 we can accept but you must give us video file without watermark and we can use on amazon listing forever')
    expect(t.reading.terms.totalFee?.value).toBe(550)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms.usageRightsDays).toBe(365)
    expect(t.email).toMatch(/the most I can offer on usage rights is 365 days/)
    expect(t.email).toMatch(/On the video file: the fee covers the video posted on my TikTok account/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })

  it('asks how long when the brand says it will use the video on its own listing', () => {
    const t = say(open().deal, 'ok but we use the video on our amazon listing')
    expect(t.decision.action).toBe('CLARIFY')
    expect(t.email).toMatch(/How long would you need usage rights for\?/)
  })

  it('says plainly that nothing is agreed when a payment or parcel is reported first', () => {
    const t = say(open().deal, 'payment sent 50%. please check. we ship sample by DHL today tracking 4839201745')
    expect(t.email).toMatch(/we have not settled the terms yet, so nothing is agreed or booked on my side/)
    expect(t.escalations.join(' ')).toMatch(/a payment and a shipment before any terms were agreed/)
    expect(t.deal.agreed).toBeFalsy()
  })
})

describe('round twenty-six: a yes that waits on questions', () => {
  it('keeps the option the brand named on the table and answers what it can', () => {
    let t = say(newDeal('r26q'), 'Hi Maya, Jordan from Peak Protein here. We want 3 TikTok videos with 30 days of Spark Ads. What would that run us?')
    t = say(t.deal, "That's a bit steep. Could we do $2,000 for the three with the spark ads?")
    expect(t.decision.options.length).toBe(2)
    const a = t.decision.options[0]!
    t = say(t.deal, 'Option A works. Before we sign, a few questions: 1) can you guarantee posting dates of Jan 5, Jan 12 and Jan 19? 2) do you offer a kill fee if we cancel? 3) is the content exclusive to us or can you work with other protein brands?')
    expect(t.decision.action).toBe('REPLY')
    expect(t.decision.options.map(o => o.terms.totalFee)).toEqual([a.terms.totalFee])
    expect(t.email).toMatch(/Noted which option you are leaning to/)
    expect(t.email).toMatch(/On exclusivity: the offer does not include exclusivity/)
    expect(t.escalations.length).toBe(2)
    expect(t.deal.agreed).toBeFalsy()
    t = say(t.deal, "OK understood. Let's go ahead with option A then. Legal name Peak Protein Co. Signer: Jordan Ellis, jordan@peakprotein.example.")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.totalFee).toBe(a.terms.totalFee)
    t = say(t.deal, "Fine, we'll keep all three. Sorry for the back and forth.")
    expect(t.email).toMatch(/nothing changes, and the terms we agreed stay exactly as they are/)
    expect(t.deal.agreed?.terms.videos).toBe(3)
  })

  it('still answers "can you work with that?" with the quote, not with an exclusivity line', () => {
    const t = say(say(newDeal('r26w'), 'We want 1 video. Pricing?').deal, 'Our budget is tight. Can you work with that?')
    expect(t.email).not.toMatch(/On exclusivity/)
    expect(t.escalations).toEqual([])
  })
})

describe('round twenty-six: add-ons after agreement, and rights named in brackets', () => {
  it('reads "30 days paid usage (Spark Ads)" as Spark Ads, not usage rights', () => {
    const t = say(newDeal('r26s'), 'Hi Maya, scope:\n- 2 x TikTok videos\n- 30 days paid usage (Spark Ads)\nOur budget for this is $1,800.')
    expect(t.reading.terms.sparkAdsDays?.value).toBe(30)
    expect(t.reading.terms.usageRightsDays).toBeUndefined()
    expect(t.decision.action).not.toBe('CLARIFY')
  })

  it('takes "Company, me (Name), address" after a confirmation as the yes and the details', () => {
    let t = say(newDeal('r26d'), 'We want 1 video for $700.')
    expect(t.decision.action).toBe('CONFIRM')
    t = say(t.deal, 'Great. Sunday Slow LLC, me (Hannah Brooks), hannah@sundayslow.example')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.details).toMatchObject({ legalName: 'Sunday Slow LLC', signerName: 'Hannah Brooks', signerEmail: 'hannah@sundayslow.example' })
  })

  it('prices a live stream asked about after agreement, and reads a figure for it as the price of the add-on', () => {
    const live = () => say(say(newDeal('r26l'), 'We want 1 video. Pricing?').deal, 'Confirmed. Glow Inc, Priya Shah, p@glow.example')
    let t = say(live().deal, 'Would you be open to doing a TikTok Live with us for our Black Friday drop? How much would that be?')
    expect(t.email).toMatch(/For reference only, and without changing anything we have agreed/)
    expect(t.email).toMatch(/1 video, 1 live stream: \$1,700/)
    expect(t.escalations).toEqual([])
    expect(t.deal.agreed?.terms.liveStreams).toBe(0)
    const asked = t.deal
    t = say(asked, 'Could you do it for $600?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 1, liveStreams: 1 })
    expect(t.decision.options[0]!.terms.totalFee).toBeGreaterThan(650 + 600)
    expect(t.deal.agreed?.terms.totalFee).toBe(650)
    t = say(t.deal, "Ok let's skip the live for now.")
    expect(t.email).toMatch(/the terms we originally agreed stay in place/)
    expect(t.deal.agreed?.terms).toMatchObject({ liveStreams: 0, totalFee: 650 })
    t = say(live().deal, "We'd like to add one live stream.")
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]?.terms.liveStreams).toBe(1)
    expect(say(live().deal, 'When does the video go live?').reading.terms.liveStreams).toBeUndefined()
  })
})

describe('round twenty-six: other currencies, and a long haggle', () => {
  it('never reads a figure in another currency as dollars', () => {
    for (const b of ['15 000 NOK', '15,000 NOK', '2000 AUD', '90,000 INR', '5000 zł', '20000 pesos', '3000 dirhams (AED)', 'A$2,000', 'CAD 2,000', '12 000 kr']) {
      const t = say(newDeal('r26c'), `We would like 2 TikTok videos. Budget is ${b}.`)
      expect(t.reading.terms.totalFee, b).toBeUndefined()
      expect(t.decision.action, b).toBe('COUNTER')
      expect(t.decision.options[0]!.terms.totalFee, b).toBe(1300)
      expect(t.email, b).toMatch(/all of my figures are in US dollars\. If you have a budget in mind, send it to me in US dollars/)
    }
    const t = say(newDeal('r26c2'), 'We would like 2 TikTok videos. Budget is 15,000 NOK (about $1,400).')
    expect(t.reading.terms.totalFee?.value).toBe(1400)
    expect(say(newDeal('r26c3'), 'We would like 2 TikTok videos, is a $900 budget ok?').reading.terms.totalFee?.value ?? say(newDeal('r26c3'), 'We would like 2 TikTok videos, is a $900 budget ok?').reading.budgetMax?.value).toBe(900)
  })

  it('answers why usage costs extra, what the final number is, and keeps a budget option when asked what a figure buys', () => {
    let t = say(newDeal('r26h'), 'Need 4 TikToks, 60 day usage, 30 day exclusivity in energy drinks. Rate?')
    t = say(t.deal, 'We pay creators your size $300 a video. $1,200 for the 4, usage and exclusivity included.')
    t = say(t.deal, 'Other creators include usage for free. Why do you charge for it?')
    expect(t.email).toMatch(/Usage rights are a separate licence/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, 'Fine. $1,800 all in.')
    t = say(t.deal, 'What can I get for $2,000 then?')
    expect(t.decision.options.length).toBe(2)
    expect(t.decision.options[1]!.terms.totalFee).toBeLessThanOrEqual(2000)
    t = say(t.deal, "OK what's your absolute final number for 4 videos + 60 days usage + 30 days exclusivity?")
    expect(t.email).toMatch(/On price:/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, 'Split the difference at $2,400?')
    expect(t.escalations).toEqual([])
  })

  it('keeps the agreed payment terms when a longer cycle is asked for afterwards, and tells the creator', () => {
    const agreed = () => say(say(newDeal('r26p'), 'Need 2 TikToks. Rate?').deal, "Ok that works, let's do it. Send the contract.")
    let t = say(agreed().deal, 'Actually wait, can we do net 60 on payment?')
    expect(t.email).toMatch(/On payment terms: I would like to keep to what we agreed, with the balance due net 30/)
    expect(t.escalations.join(' ')).toMatch(/asks to change the agreed payment terms \(net 60\)/)
    expect(t.deal.agreed?.terms.netDays).toBe(30)
    t = say(agreed().deal, "Invoice received. We'll pay within 30 days as agreed. Thanks for everything!")
    expect(t.escalations).toEqual([])
    t = say(say(say(newDeal('r26p2'), 'We want 1 video. Pricing?').deal, 'Confirmed. Glow Inc, Priya Shah, p@glow.example').deal, "Invoice received. We'll pay within 30 days as agreed.")
    expect(t.email).toMatch(/noted on the payment/)
    expect(t.escalations).toEqual([])
  })

  it('says yes to a discount mentioned in the video, and passes a request to repost on to the creator', () => {
    let t = say(say(newDeal('r26m'), 'Need 2 TikToks. Rate?').deal, 'One question: do you film in English only? And can you mention the 20% launch discount in the video?')
    expect(t.email).toMatch(/Yes, I can mention a discount or code in the video/)
    expect(t.reading.terms.totalFee).toBeUndefined()
    t = say(say(say(newDeal('r26m2'), 'Need 2 TikToks. Rate?').deal, "Ok that works, let's do it. Send the contract.").deal, 'Can you at least repost it at a better time?')
    expect(t.email).not.toMatch(/reshare the original post/)
    expect(t.escalations.length).toBe(1)
  })
})

describe('round twenty-six: a small brand writing in shorthand', () => {
  it('reads "ok ok 500 final", answers the Instagram question, and prices usage once a length is named', () => {
    let t = say(newDeal('r26s'), 'hey maya!! love ur content. we r a small candle biz, cant pay much but would love to send u some candles?? lmk')
    t = say(t.deal, 'ok what about $100 + candles for 1 vid')
    t = say(t.deal, 'hmm thats a lot for us lol. 300?')
    t = say(t.deal, 'ok ok 500 final. and can we use it on our insta too?')
    expect(t.reading.terms.totalFee?.value).toBe(500)
    expect(t.email).toMatch(/needs usage rights, which are not part of the current offer/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, 'how long is the usage?')
    expect(t.email).toMatch(/Usage rights are not part of the current offer\. They are priced by duration/)
    expect(t.escalations).toEqual([])
    t = say(t.deal, '30 days is fine. so 500 + usage?')
    expect(t.reading.terms.usageRightsDays?.value).toBe(30)
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 1, usageRightsDays: 30 })
    expect(t.decision.options[0]!.terms.totalFee).toBeGreaterThan(500)
    t = say(t.deal, 'ugh ok. whats the total then')
    expect(t.email).toMatch(/1 video, usage rights for 30 days: \$/)
  })

  it('takes "sent the candles!!" as the product shipped, and not "sent the address" or "sent some feedback"', () => {
    const agreed = () => say(say(newDeal('r26t'), 'need 1 tiktok, rate?').deal, 'ok deal. wick & wonder llc, sam ortiz, sam@wickwonder.example')
    let t = say(agreed().deal, 'sent the candles!! also can u post by dec 1? holiday rush')
    expect(t.events).toContain('product_shipped')
    expect(t.email).toMatch(/Thanks for sending the product/)
    for (const b of ['i sent the address.', 'we sent some feedback.', 'sent the invoice today', 'I sent the team your video.', 'we sent the brief to your email']) {
      t = say(agreed().deal, b)
      expect(t.events, b).not.toContain('product_shipped')
      expect(t.events, b).not.toContain('payment_sent')
    }
  })
})

describe('round twenty-six: an agency with legal redlines', () => {
  it('answers the media kit beside the rate, and does not escalate "is there a version that fits?"', () => {
    let t = say(newDeal('r26a'), "We're planning a Q1 campaign: 3 TikTok videos, 90 days paid usage. Could you share your rate and media kit?")
    expect(t.email).toMatch(/media kit/)
    t = say(t.deal, "Thanks. The client's budget for this is $1,800. Is there a version of this package that fits?")
    expect(t.escalations).toEqual([])
    expect(t.decision.options.length).toBe(2)
  })

  it('reads the company after the signer and their title', () => {
    let t = say(newDeal('r26a2'), 'We need 3 TikTok videos. Rate?')
    t = say(t.deal, 'OK deal. Please send the contract to legal@lumenagency.example, the signatory is Dana Whitfield (Managing Director), Lumen Agency Ltd.')
    expect(t.deal.details).toMatchObject({ signerName: 'Dana Whitfield', signerEmail: 'legal@lumenagency.example' })
    expect(t.deal.details.legalName).toMatch(/^Lumen Agency Ltd\.?$/)
  })

  it('passes contract redlines to the creator without repricing anything, and treats campaign stats as a request', () => {
    const agreed = () => say(say(newDeal('r26a3'), 'Need 3 TikTok videos, 90 days usage. Rate?').deal, 'ok deal. Lumen Agency Ltd, Dana Whitfield, dana@lumen.example')
    let t = say(agreed().deal, 'Our legal team has a few redlines: 1) they want a 2-week kill fee clause, 2) unlimited revisions, 3) the client owns the raw footage. Can you accept these?')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.email).toMatch(/On the contract points: I will go through each of them/)
    expect(t.escalations.length).toBe(1)
    expect(t.reading.terms.revisions).toBeUndefined()
    expect(t.deal.agreed?.terms.revisions).toBe(1)
    t = say(agreed().deal, 'Can we get the performance stats after 7 days? Views, engagement, link clicks.')
    expect(t.email).toMatch(/share the numbers for the content once it has been live/)
    expect(t.email).not.toMatch(/followers/)
    expect(t.escalations.length).toBe(1)
  })
})

describe('round twenty-seven: a yes that carries something else', () => {
  it('does not take "Deal at $1,150?" or "ok $1,200. done." as a yes to $1,300 once that is agreed', () => {
    const agreed = () => say(say(newDeal('r27a'), 'Need 2 TikTok videos. Rate?').deal, 'Fine, 2 regular videos then.')
    expect(agreed().deal.agreed?.terms.totalFee).toBe(1300)
    let t = say(agreed().deal, "Deal at $1,150? That's what I've got approved.")
    expect(t.email).toMatch(/Those are not quite the figures we agreed/)
    expect(t.email).toMatch(/2 videos: \$1,300/)
    expect(t.escalations.join(' ')).toMatch(/restated the agreed terms differently \(fee\)/)
    t = say(agreed().deal, "ok $1,200. done. PeakFuel Nutrition Inc. I'll be signing - Tom Reilly, tom@peakfuel.example")
    expect(t.email).toMatch(/Those are not quite the figures we agreed/)
    expect(t.deal.agreed?.terms.totalFee).toBe(1300)
    expect(t.deal.details).toMatchObject({ signerName: 'Tom Reilly', signerEmail: 'tom@peakfuel.example' })
    // the deposit named after agreement is not a dispute
    t = say(agreed().deal, 'Ok, so $650 upfront then. Deal.')
    expect(t.email).not.toMatch(/not quite the figures/)
  })

  it('takes a yes that hangs only on a posting date as a yes, and puts the date to the creator', () => {
    for (const b of ['Ok deal, but both have to go live the week of March 10.', 'Fine, 2 videos then. But we need them both posted in the same week, March 10-14.']) {
      const t = say(say(newDeal('r27d'), 'Need 2 TikTok videos. Rate?').deal, b)
      expect(t.decision.action, b).toBe('ACCEPT')
      expect(t.email, b).toMatch(/Noted on the timing/)
      expect(t.escalations.join(' '), b).toMatch(/wants the content live/)
    }
    let t = say(say(newDeal('r27d2'), 'Need 2 TikTok videos. Rate?').deal, 'Ok deal, but we can only do $900 if they go live March 10.')
    expect(t.decision.action).toBe('COUNTER')
    t = say(say(newDeal('r27d3'), 'Need 2 TikTok videos. Rate?').deal, 'Sounds good, but I need to check with my boss before March 10.')
    expect(t.decision.action).toBe('WAIT')
  })

  it('prices "either 1 video or 3", then "And 2?", and passes a duet request to the creator', () => {
    let t = say(newDeal('r27e'), 'Hey Maya, Tom from PeakFuel. Still interested in a collab?')
    t = say(t.deal, "We're thinking either 1 video at around $600, or 3 videos if you can do a package deal. What would 3 cost?")
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([1, 3])
    t = say(t.deal, 'Hmm. And 2?')
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([2])
    t = say(t.deal, "Can one of them be a duet with our athlete's video instead of a regular video?")
    expect(t.escalations.length).toBe(1)
    expect(t.decision.action).not.toBe('ACCEPT')
  })
})

describe('round twenty-seven: a first-time founder', () => {
  const thread = [
    "Hi! I'm Nora, founder of Petal & Pine (handmade soap). I saw your video about morning routines and loved it. I don't really know how this works - do you do paid posts? What do you charge?",
    "Oh wow ok. I was thinking more like $150 and I send you a gift box worth $80. I'm tiny, just me and my sister.",
    'Could I pay $200 now and $200 after it does well?',
    "OK. I talked to my sister. We can do $450 for one video, that's our absolute max. If that doesn't work I totally understand.",
    "Alright, we'll stretch to it. One video. What happens now?",
    "It's just me - Nora Lindqvist, Petal & Pine (we're not an LLC or anything, is that a problem?), nora@petalandpine.example",
  ]
  const closed = (): Turn => {
    let t = say(newDeal('r27n'), thread[0]!)
    for (const m of thread.slice(1)) t = say(t.deal, m)
    return t
  }
  it('takes her own name, trading name and address as the yes to the one offer standing', () => {
    const t = closed()
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.videos).toBe(1)
    expect(t.deal.details).toMatchObject({ signerName: 'Nora Lindqvist', legalName: 'Petal & Pine', signerEmail: 'nora@petalandpine.example' })
  })
  it('answers who writes the script, takes talking points as the brief and "the rest of the money" as payment', () => {
    let t = say(closed().deal, 'Sent the deposit! And the box goes out tomorrow. Do you want me to tell you what to say or do you come up with it?')
    expect(t.email).toMatch(/I write and film it myself/)
    expect(t.escalations).toHaveLength(0)
    t = say(t.deal, "Here's a few things I'd love you to mention: handmade in Vermont, palm oil free, the lavender one is our bestseller. Is that ok?")
    expect(t.deal.closing?.briefReceived).toBe(true)
    expect(t.email).toMatch(/Thanks for the brief/)
    t = say(t.deal, "Just saw the draft!!! I love it so much I'm crying. Only thing - you said 'Petal and Pine soap' but can you say 'Petal and Pine handmade soap'? If it's too much trouble don't worry.")
    expect(t.email).toMatch(/Thanks for the feedback/)
    t = say(t.deal, 'Perfect. Post it!')
    expect(t.deal.closing?.contentApproved).toBe(true)
    t = say(t.deal, "It's live!! We already got 12 orders!! Thank you thank you. I sent the rest of the money. Can I put the video on my website?")
    expect(t.deal.closing?.paid).toBe(true)
    expect(t.email).toMatch(/needs usage rights, which are not part of what we agreed/)
  })
  it('prices a late add-on as what it costs on top of the agreed fee', () => {
    const base = closed()
    const fee = base.deal.agreed!.terms.totalFee
    const t = say(base.deal, 'How much for a year on the website?')
    expect(t.decision.options[0]?.terms.usageRightsDays).toBe(365)
    expect(t.decision.addOn).toEqual({ extra: t.decision.options[0]!.terms.totalFee - fee, agreed: fee })
    expect(t.email).toMatch(/on top of the \S+ we agreed/)
    expect(t.deal.agreed?.terms.totalFee).toBe(fee)
  })
})

describe('round twenty-seven: an agency that trims the package and books again', () => {
  const opening = [
    "Hello Maya, I'm Priyanka from Kettle & Co's influencer team. We're planning our spring campaign and want 3 TikTok videos plus one TikTok LIVE in April. Budget is flexible but we need 60 days of paid usage and whitelisting. Can you share a quote?",
    "Thanks. That's a bit higher than we planned. If we drop the live, what does it look like? Also, is the usage 60 days per video or from the first post?",
    'OK. My manager says we can do $2,400 all in for the 3 videos with 60 days usage and spark ads. Can you meet us there?',
    'Understood. What if we commit to a second campaign in June - would that get us to $2,400?',
    "Fine, let's go with your last number. Before I send for signature: can you confirm you haven't worked with any other kettle or tea brands in the last 3 months? And can you add 30 days exclusivity for tea/kettles?",
  ]
  const play = (msgs: string[]): Turn[] => {
    const turns: Turn[] = []
    let deal = newDeal('r27k')
    for (const m of msgs) { const t = say(deal, m); turns.push(t); deal = t.deal }
    return turns
  }
  it('answers the questions asked along the way and gives nothing for a promise of later work', () => {
    const t = play(opening)
    expect(t[1]!.email).toMatch(/usage period runs once, from the first post/)
    expect(t[1]!.escalations).toHaveLength(0)
    expect(t[2]!.reading.questions).toHaveLength(0)
    expect(t[3]!.email).toMatch(/I price each campaign when it is booked/)
    // whether she has worked with a competitor is hers to say
    expect(t[4]!.email).not.toMatch(/Recent partners/)
    expect(t[4]!.escalations.length).toBeGreaterThan(0)
    expect(t[4]!.decision.options[0]?.terms.exclusivityDays).toBe(30)
  })
  it('closes without the add-on, at the price already quoted without it, when the brand drops it in its yes', () => {
    const t = play(opening)
    const before = t[3]!.decision.options[0]!.terms
    const withExcl = t[4]!.decision.options[0]!.terms
    expect(withExcl.totalFee).toBeGreaterThan(before.totalFee)
    const yes = say(t[4]!.deal, "Hmm, that's more than I expected for exclusivity. Leave exclusivity out then. We're agreed on the rest.")
    expect(yes.decision.action).toBe('ACCEPT')
    expect(yes.deal.agreed?.terms.exclusivityDays).toBe(0)
    expect(yes.deal.agreed?.terms.totalFee).toBe(before.totalFee)
    expect(yes.deal.agreed?.terms.usageRightsDays).toBe(60)
  })
  it('answers invoicing, the script and a referral, hears "all three approved", and rebooks the same package', () => {
    let t = say(play(opening)[4]!.deal, "Hmm, that's more than I expected for exclusivity. Leave exclusivity out then. We're agreed on the rest.")
    const fee = t.deal.agreed!.terms.totalFee
    t = say(t.deal, 'Legal entity: Kettle & Co Ltd. Signatory: James Okafor, Head of Marketing, james.okafor@kettleandco.example. Please send the contract to him and cc me.')
    t = say(t.deal, 'James signed this morning. Finance asks: can you invoice us in two parts, and do you need a PO number on it? PO is KC-20417.')
    expect(t.email).toMatch(/invoicing is in two parts/)
    expect(t.email).toMatch(/do not need a purchase order number/)
    t = say(t.deal, "Products shipped via DPD, tracking 15501234567890. Brief attached - note the hook must mention 'boils in 45 seconds'.")
    t = say(t.deal, 'Quick one - our CEO wants to see the script before you film. Is that possible? Not a blocker.')
    expect(t.email).toMatch(/script or outline before filming/)
    t = say(t.deal, 'Deposit was paid yesterday, ref KC-20417-A.')
    t = say(t.deal, 'Unrelated: our sister brand Mugsy wants to work with you too. Who should they contact?')
    expect(t.email).toMatch(/They can write to me directly at this address/)
    t = say(t.deal, 'All three approved now.')
    expect(t.deal.closing?.contentApproved).toBe(true)
    t = say(t.deal, 'Balance paid today, thanks for everything.')
    expect(t.deal.status).toBe('complete')
    t = say(t.deal, "We'd like to book the same again for June. Same terms?")
    expect(t.decision.options[0]?.terms).toMatchObject({ videos: 3, usageRightsDays: 60, sparkAdsDays: 60, exclusivityDays: 0, totalFee: fee })
    t = say(t.deal, 'Yes, go ahead.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.totalFee).toBe(fee)
  })
  it('a rebooking in the same email as the last payment books nothing yet', () => {
    let t = say(play(opening)[4]!.deal, "Leave exclusivity out then. We're agreed on the rest.")
    t = say(t.deal, 'Legal entity: Kettle & Co Ltd. Signatory: James Okafor, james.okafor@kettleandco.example.')
    t = say(t.deal, 'Deposit was paid yesterday.')
    t = say(t.deal, "Balance paid today. It's been a pleasure - we'd like to book the same again for June. Same terms?")
    expect(t.email).toMatch(/On working together again: yes/)
    expect(t.deal.status).not.toBe('open')
  })
})

describe('round twenty-seven: an add-on that is mentioned is not an add-on removed', () => {
  const offer = (): Turn => say(newDeal('r27x'), 'We want 2 videos with 60 days of usage rights and 30 days of exclusivity. Please send a quote.')
  it('keeps the add-on when the brand says it has no changes to it, or tells us not to drop it', () => {
    for (const yes of [
      'That works. No changes to the usage rights.',
      "Agreed. Don't leave the exclusivity out, we need it.",
      'Sounds good. Not sure about exclusivity yet, leave it in for now.',
    ]) {
      const base = offer()
      const o = base.decision.options[0]!.terms
      const t = say(base.deal, yes)
      expect(t.reading.terms.usageRightsDays?.value ?? o.usageRightsDays, yes).toBe(60)
      expect(t.reading.terms.exclusivityDays?.value ?? o.exclusivityDays, yes).toBe(30)
      if (t.deal.agreed) expect(t.deal.agreed.terms, yes).toMatchObject({ usageRightsDays: 60, exclusivityDays: 30, totalFee: o.totalFee })
    }
  })
  it('never closes with an add-on the brand took out, and re-quotes when the smaller package has no price yet', () => {
    for (const yes of [
      'That works. Leave the exclusivity out, we are agreed on the rest.',
      'Please take the exclusivity off, everything else is fine.',
      'We can do without the exclusivity. The rest is agreed.',
      'Agreed, but drop the exclusivity, we will not need it after all.',
    ]) {
      const base = offer()
      const t = say(base.deal, yes)
      expect(t.reading.terms.exclusivityDays?.value, yes).toBe(0)
      expect(t.deal.agreed, yes).toBeNull()
      expect(t.decision.options[0]?.terms.exclusivityDays, yes).toBe(0)
      expect(t.decision.options[0]!.terms.totalFee, yes).toBeLessThan(base.decision.options[0]!.terms.totalFee)
    }
  })
})

describe('round twenty-eight: a handover, a forward and another creator\'s quote', () => {
  const open = (): Turn => say(newDeal('r28a'), "Hey Maya!! Big fan. I run growth at Loop Earbuds. We've got a launch on the 20th and want you in. 2 vids, one before launch and one on the day. What's your rate? - Dev")
  it('takes the name from a dash sign-off and treats a quote to match as the brand\'s figure', () => {
    let t = open()
    expect(t.deal.contactName).toBe('Dev')
    expect(t.email).toMatch(/^Hi Dev,/)
    t = say(t.deal, "ok that's fair tbh. but we've got another creator quoting $900 for the same thing. can you match?")
    expect(t.reading.terms.totalFee?.value).toBe(900)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/I have your \$900 in mind/)
    // without the ask to match, another creator's price is still not an offer
    const u = say(open().deal, 'Another creator would do it for $900, just so you know.')
    expect(u.reading.terms.totalFee).toBeUndefined()
  })
  it('reads a forwarded budget when the forward marker follows "Fwd:"', () => {
    const t = say(open().deal, 'Fwd: ---------- Forwarded message ---------\nFrom: Sam (Finance) <sam@loopearbuds.example>\nSubject: Re: creator budget\n\nDev - max we can approve is $1,100 for both videos. No usage. Net 45 is our standard.\n\nSee above from Sam. So $1,100, net 45. Does that work?')
    expect(t.reading.terms.totalFee?.value).toBe(1100)
    expect(t.email).toMatch(/most I can offer on payment terms is 30 days/)
  })
  it('a yes to the final offer that misquotes it upward closes at our figure', () => {
    let t = say(open().deal, 'We can do $1,100 for both, net 45.')
    for (let i = 0; i < 4 && !t.decision.final; i++) t = say(t.deal, 'Still $1,100 for both on our side, net 45.')
    expect(t.decision.final).toBe(true)
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, "OK forget it, net 30 is fine. Let's lock it in. $" + (fee + 100).toLocaleString('en-US') + ' for the two right?')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.totalFee).toBe(fee)
    expect(t.email).toMatch(/The lower figure is the one I quoted/)
  })
  it('greets the colleague who takes over, restates the terms when asked, and says what is still needed', () => {
    let t = say(open().deal, 'That works, confirmed.')
    expect(t.decision.action).toBe('ACCEPT')
    const fee = t.deal.agreed!.terms.totalFee
    t = say(t.deal, "Hi Maya, Tess here from Loop. Taking over from Dev. Can you resend the terms so I have them in one place? Also our legal name is Loop Audio Inc and I'll sign - tess.marlow@loopearbuds.example.")
    expect(t.deal.contactName).toBe('Tess')
    expect(t.email).toMatch(/^Hi Tess,/)
    expect(t.email).toMatch(/these are the terms we agreed/)
    expect(t.email).toContain('2 videos: $' + fee.toLocaleString('en-US'))
    expect(t.escalations).toHaveLength(0)
    t = say(t.deal, 'My full name is Tess Marlow.')
    t = say(t.deal, 'Thanks! Signed and returned. Do you need anything else from us before the 20th?')
    expect(t.email).toMatch(/Still to come from your side: the product/)
    expect(t.email).not.toMatch(/rush rate/)
    t = say(t.deal, 'Video 2 approved as well. Final payment will go out end of month.')
    expect(t.decision.notes).toContain('pay_noted')
    expect(t.deal.closing?.paid).toBe(false)
  })
})

describe('round twenty-eight: odd replies to a quote', () => {
  const open = (): Turn => say(newDeal('r28b'), "Hi Maya, this is Rhea from Pebble Pet. We'd like 2 TikTok videos for our new harness. What would that cost?")
  it('one video now and maybe a second later is one video, not a yes to two', () => {
    const t = say(open().deal, "Let's do 1 video now and if it performs we'll do the second one next month at the same rate.")
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.options.every(o => o.terms.videos === 1)).toBe(true)
  })
  it('a refund tied to views is declined without changing the package', () => {
    const t = say(open().deal, 'Fine. But I want it in writing that if the video gets under 50k views we get a refund.')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.email).toMatch(/not tied to how a video performs/)
    expect(t.decision.options[0]!.terms.videos).toBe(2)
  })
  it('a yes with an insurance requirement closes and takes the requirement to the creator', () => {
    const t = say(open().deal, 'I accept. Please note our legal team requires that you carry $1M liability insurance.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('an Instagram reel on top is turned down as off platform', () => {
    const t = say(open().deal, '$1,300 is fine but can you throw in an Instagram reel too?')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.email).toMatch(/my TikTok account only/)
  })
  it('a claim of terms agreed by phone is not taken as agreement', () => {
    const t = say(open().deal, 'My colleague already agreed $1,000 with you on the phone yesterday.')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.notes).toContain('no_record')
    expect(t.email).toMatch(/do not have a record of terms being agreed outside this thread/)
  })
  it('a weekday deadline on a yes goes to the creator', () => {
    const t = say(open().deal, 'That works!! Can you start tomorrow? We need both live by Saturday.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.decision.notes).toContain('date_check')
    expect(t.escalations.join(' ')).toMatch(/saturday/)
  })
  it('answers a free third video, a voice note elsewhere and a request to call', () => {
    let t = say(open().deal, "ok deal. oh and my boss wants to know if you'd do a third video for free as a bonus?")
    expect(t.email).toMatch(/cannot include one for free/)
    expect(t.email).not.toMatch(/product-only/)
    t = say(open().deal, 'I left you a voice note on Instagram with our offer, did you get it?')
    expect(t.email).toMatch(/I work from this email thread only/)
    expect(t.escalations).toHaveLength(0)
    t = say(open().deal, 'Can you call me? 555-0142. Easier to discuss by phone.')
    expect(t.email).toMatch(/email is the best way to reach me/)
    expect(t.email).not.toMatch(/check on your question/)
    expect(t.escalations).toHaveLength(0)
  })
  it('a usage ask in a postscript is answered by the new quote alone', () => {
    const t = say(open().deal, 'Sounds good!\n\nPS - can we also get 30 days of usage rights?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(30)
    expect(t.email).not.toMatch(/need to confirm usage/)
  })
})

describe('round twenty-eight: more odd replies to a quote', () => {
  const open = (): Turn => say(newDeal('r28c'), "Hi Maya, this is Rhea from Pebble Pet. We'd like 2 TikTok videos for our new harness. What would that cost?")
  it('a rate per thousand views is not an offer of ten dollars', () => {
    const t = say(open().deal, "We'd rather pay per view. $10 per 1,000 views, uncapped. You could make way more than $1,300!")
    expect(t.decision.action).toBe('REPLY')
    expect(t.decision.notes).toContain('flat_fee')
    expect(t.decision.options[0]!.terms.totalFee).toBe(1300)
  })
  it('paying in instalments is a question about the schedule, not fraud and not a fee', () => {
    const t = say(open().deal, 'Great. Can we pay in three instalments of $433?')
    expect(t.decision.action).toBe('REPLY')
    expect(t.reading.terms.totalFee).toBeUndefined()
    expect(t.email).toMatch(/On paying in instalments/)
    expect(t.deal.agreed).toBeNull()
  })
  it('a condition we cannot weigh goes to the creator', () => {
    const t = say(open().deal, 'ok but only if you delete the videos after 30 days')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/On your condition/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('our figure in Canadian dollars is not our figure', () => {
    const t = say(open().deal, 'I can do $1,300 CAD.')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.notes).toContain('usd_only')
  })
  it('answers whether the figure is each or for both', () => {
    const t = say(open().deal, 'Is that $1,300 each or for both?')
    expect(t.decision.action).toBe('REPLY')
    expect(t.email).toMatch(/The \$1,300 is the total for both videos, not a price per video/)
  })
  it('a base fee with a bonus on top is countered on the base', () => {
    const t = say(open().deal, 'Hmm. What if we did $1,000 now and a $500 bonus if the videos hit 100k views combined?')
    expect(t.reading.terms.totalFee?.value).toBe(1000)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toMatch(/Thank you for the bonus offer/)
  })
  it('an NDA to sign and a three-minute video go to the creator', () => {
    let t = say(open().deal, 'We agree to your price. Please sign the attached NDA before we send the brief.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.escalations.length).toBeGreaterThan(0)
    t = say(open().deal, 'Can you do it for $1,300 but make them 3 minutes each instead of the usual length?')
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('a yes written by a person who is then out of office is a yes', () => {
    const t = say(open().deal, "Approved on our side. I'm out of office until the 12th, my colleague Jon (jon@pebblepet.example) will sort the contract.")
    expect(t.decision.action).toBe('ACCEPT')
    // a plain automatic reply is still left alone
    const u = say(open().deal, 'I am out of office until the 12th with limited access to email. For anything urgent contact jon@pebblepet.example.')
    expect(u.decision.action).toBe('WAIT')
  })
})

describe('round twenty-nine: odd replies after a deal is agreed', () => {
  const agreed = (): Turn => {
    const t = say(newDeal('r29a'), "Hi Maya, this is Rhea from Pebble Pet. We'd like 2 TikTok videos for our new harness. What would that cost?")
    return say(t.deal, 'That works, confirmed.')
  }
  it('takes a signer name that stands alone at the end', () => {
    const t = say(agreed().deal, "Our legal name is Pebble Pet Ltd, I'll sign, rhea@pebblepet.example. Rhea Okafor.")
    expect(t.deal.details.signerName).toBe('Rhea Okafor')
    expect(t.email).toMatch(/everything I need for the agreement/)
  })
  it('a contact who is leaving with no replacement is not greeted as a new contact', () => {
    const t = say(agreed().deal, "I'm leaving Pebble Pet on Friday. Not sure who's picking this up, sorry!")
    expect(t.decision.notes).toContain('leaving')
    expect(t.decision.notes).not.toContain('handoff')
    expect(t.deal.contactName).toBe('Rhea')
    expect(t.email).not.toMatch(/good to meet the new point of contact/)
    expect(t.escalations.join(' ')).toMatch(/leaving/)
  })
  it('a parcel that came back is a parcel problem, not a bounced email', () => {
    const t = say(agreed().deal, 'The parcel came back to us, address not found. Can you confirm your address?')
    expect(t.decision.action).toBe('FOLLOWUP')
    expect(t.escalations.length).toBeGreaterThan(0)
    // a real bounce is still held
    const u = say(agreed().deal, 'Delivery Status Notification (Failure): address not found. The email account that you tried to reach does not exist.')
    expect(u.decision.action).toBe('HOLD')
  })
  it('stopping partway goes to the creator instead of a status summary', () => {
    const t = say(agreed().deal, "Honestly the first video was not what we expected. We don't want the second one. What do we owe you?")
    expect(t.email).toMatch(/On stopping partway/)
    expect(t.email).not.toMatch(/Here is where things stand/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('a renamed product is noted and passed on', () => {
    const t = say(agreed().deal, 'Harness shipped today, tracking 1Z999AA10123456784. Also we changed the name of the product to TrailFit, please use that.')
    expect(t.email).toMatch(/I will use it in the content/)
    expect(t.escalations.join(' ')).toMatch(/TrailFit/)
  })
})

describe('round twenty-nine: a contact writing in a second language', () => {
  const start = (): Turn => {
    let t = say(newDeal('r29b'), 'hello maya. i am Jun from Morii tea, japan. we want make cooperation with you for tiktok. 3 video about our matcha set. how much is price? thank you')
    expect(t.decision.options[0]!.terms.videos).toBe(3)
    t = say(t.deal, 'thank you for fast answer. price is little high for us. our budget is 1500 dollar for 3 video. is possible?')
    t = say(t.deal, 'i understand. how about 1700 and we send you matcha set (value 120 dollar) for free also?')
    expect(t.decision.action).toBe('CONFIRM')
    return t
  }
  it('keeps a question that has no question word', () => {
    const t = say(start().deal, 'thank you!! we are happy. one question, video is english or japanese subtitle possible?')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.reading.questions.length).toBe(1)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('a phone number for customs is not a request for a call, and "tell me when arrive" needs no second answer', () => {
    let t = say(start().deal, 'thank you!! we are happy.')
    t = say(t.deal, 'company name is Morii Tea Co., Ltd. signer is me, Jun Tanaka. email jun@moriitea.example')
    expect(t.deal.details.signerName).toBe('Jun Tanaka')
    t = say(t.deal, 'i signed contract. when do you need product? we ship from osaka, take maybe 10 days. customs maybe need your phone number')
    expect(t.decision.notes).not.toContain('call')
    expect(t.email).toMatch(/On the product: there is no fixed date/)
    expect(t.escalations.length).toBeGreaterThan(0)
    t = say(t.deal, 'shipped today. EMS tracking EJ123456789JP. please tell me when arrive')
    expect(t.email).toMatch(/I will confirm once it has arrived/)
    expect(t.email).not.toMatch(/check on your question/)
  })
})

describe('round thirty: lettered packages on one line, and a yes that goes back a step', () => {
  const open = (): Turn => say(newDeal('r30a'), "Hi Maya - Priyanka here, partnerships lead at Glow Theory (skincare). We're planning our Q1 creator push and you're on our shortlist. Could you share your rates for: (a) 1 TikTok video, (b) 3 TikTok videos, (c) 3 videos + 60 days paid usage + whitelisting? Timeline is flexible. Thanks!")
  it('prices each lettered package instead of adding them up', () => {
    const t = open()
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([1, 3, 3])
    expect(t.decision.options[2]!.terms.usageRightsDays).toBe(60)
    expect(t.decision.options[2]!.terms.sparkAdsDays).toBe(60)
  })
  it('wanting an option that is over budget is not a yes to it', () => {
    const t = say(open().deal, "Thanks Maya. Option C is the one we want but it's above what I can sign off. What's the best you can do on C if we commit this week?")
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.notes).toContain('price_ask')
  })
  it('a figure "for C" is an offer for package C, and "60 days then" closes on the 60-day price', () => {
    let t = say(open().deal, "Thanks Maya. Option C is the one we want but it's above what I can sign off. What's the best you can do on C if we commit this week?")
    t = say(t.deal, "Understood. I can go to $3,400 for C. That's the top of my band without going to my VP.")
    expect(t.decision.options).toHaveLength(1)
    expect(t.decision.options[0]!.terms.videos).toBe(3)
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(60)
    const fee60 = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, "OK, I went to my VP. She'll approve your number but wants 90 days usage instead of 60 for that price. Can you do that?")
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(90)
    expect(t.decision.options[0]!.terms.totalFee).toBeGreaterThan(fee60)
    t = say(t.deal, "Fine, 60 days then at your price. Let's go. Send me the contract.")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed?.terms.usageRightsDays).toBe(60)
    expect(t.deal.agreed?.terms.sparkAdsDays).toBe(60)
    expect(t.deal.agreed?.terms.totalFee).toBe(fee60)
  })
  it('a length we never priced is not closed on', () => {
    let t = say(open().deal, 'I can go to $3,400 for C.')
    t = say(t.deal, 'She wants 90 days usage instead of 60 for that price. Can you do that?')
    t = say(t.deal, "Fine, 45 days then. Let's go.")
    expect(t.deal.agreed).toBeNull()
  })
})

describe('round thirty: a yes to a priced extension after the campaign', () => {
  it('acts on "please add it" instead of going quiet', () => {
    const msgs = [
      "Hi Maya - Priyanka here, partnerships lead at Glow Theory (skincare). Could you share your rates for: (a) 1 TikTok video, (b) 3 TikTok videos, (c) 3 videos + 60 days paid usage + whitelisting? Thanks!",
      'I can go to $3,400 for C.',
      'Confirmed, that is right.',
      'Legal entity: Glow Theory Inc. Signer: Dana Whitfield, VP Marketing, dana.whitfield@glowtheory.example.',
      'Dana signed this morning.',
      'Shipped! FedEx 7712 3456 7890. Brief attached. Key message: barrier-first skincare.',
      'Deposit released today.',
      'All three drafts approved, thank you!',
      "Balance paid today. Thanks for a great campaign! We'd love to extend the usage by another 60 days - what would that cost?",
    ]
    let t = say(newDeal('r30b'), msgs[0]!)
    for (const m of msgs.slice(1)) t = say(t.deal, m)
    expect(t.email).toMatch(/Extending the usage rights by 60 days would be about \$/)
    expect(t.deal.extensionQuoted).toBeTruthy()
    const u = say(t.deal, 'That works. Please add it. Same signer.')
    expect(u.decision.action).toBe('FOLLOWUP')
    expect(u.decision.notes).toContain('extension_go')
    expect(u.escalations.join(' ')).toMatch(/said yes to the extension/)
    expect(u.deal.extensionQuoted).toBeFalsy()
    // a later thank-you does not book it again
    const v = say(u.deal, 'Great, thanks!')
    expect(v.decision.notes).not.toContain('extension_go')
    // and a plain thank-you straight after the price books nothing
    const w = say(t.deal, 'Thanks, let me think about it.')
    expect(w.decision.notes).not.toContain('extension_go')
  })
})

describe('round thirty-two: first emails that are not a plain booking', () => {
  it('"we don\'t have a set budget yet" is not an offer of product', () => {
    const t = say(newDeal('r32a'), "Hi Maya, I'm the founder of an app called Stashly (budgeting for couples). We don't have a set budget yet - could you tell me what a single video would run us? Also do you do app demos?")
    expect(t.reading.productOnly).toBeFalsy()
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).not.toMatch(/product-only/)
  })
  it('"we don\'t have budget, would you do it for free product?" still is', () => {
    const t = say(newDeal('r32b'), "Hi Maya, we love your videos! We don't have much budget right now, but would you do a video in exchange for free product?")
    expect(t.reading.productOnly).toBe(true)
  })
  it('a licence for a video that already exists goes to the creator, with no price given', () => {
    const t = say(newDeal('r32c'), "Hi Maya, I'm from Pinecone Kids. We'd like to license one of your existing videos (the lunchbox one) for our paid ads for 3 months. What would you charge?")
    expect(t.decision.action).toBe('ESCALATE')
    expect(t.escalations.join(' ')).toMatch(/already exists/)
    expect(t.email).not.toMatch(/\$\d/)
  })
  it('a new video with usage rights is still priced', () => {
    const t = say(newDeal('r32d'), "Hi Maya, we'd like 1 TikTok video with 90 days of paid usage for our ads. What would you charge?")
    expect(t.decision.action).toBe('COUNTER')
  })
  it('"rates and recent stats" gets both', () => {
    const t = say(newDeal('r32e'), "Hi Maya, we're an agency (Parallel Social) working with a DTC mattress brand. They're looking for 5 creators for a January campaign: 2 TikToks each, $1,500-$2,500 depending on reach, 60 days paid usage. Can you send your rates and recent stats?")
    expect(t.email).toMatch(/followers/)
    expect(t.email).toMatch(/\$\d/)
  })
})

describe('round thirty-three: a place is not a yes, and a plain yes is', () => {
  const quote = (id: string): Turn => say(newDeal(id), "Hi Maya! Ravi from KettleFit. We want 3 videos with 30 days usage. What's your rate?")
  it('"We\'re in Canada and pay in CAD" does not close the deal', () => {
    const t = say(quote('r33a').deal, "Is that price in USD? We're in Canada and pay in CAD.")
    expect(t.decision.action).not.toBe('ACCEPT')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/US dollars/)
  })
  it('"we\'re in!" still does', () => {
    const t = say(quote('r33b').deal, "Great, we're in!")
    expect(t.deal.agreed).not.toBeNull()
  })
  it('a tax question is answered as the creator\'s to confirm, not dropped', () => {
    const t = say(quote('r33c').deal, 'And is tax included? Do you charge GST?')
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/On tax/)
    expect(t.escalations.join(' ')).toMatch(/tax|GST/i)
  })
  it('"let\'s just do the 2 at your price" picks the two-video option', () => {
    let t = say(newDeal('r33d'), "Hi Maya, this is Tom at Brightleaf Tea. We'd love 2 TikTok videos. Budget is $900 total.")
    expect(t.decision.options.length).toBe(2)
    t = say(t.deal, "Ok let's just do the 2 for now at your price. But can the first one go live before Dec 20?")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.videos).toBe(2)
  })
  it('"Pawprint Pet Co, signer Elise Martin, <email>" is everything the agreement needs', () => {
    let t = say(newDeal('r33e'), 'Hi Maya, Elise at Pawprint (pet food). 2 TikTok videos for $1,300?')
    t = say(t.deal, 'Yes that works for us!')
    t = say(t.deal, 'Pawprint Pet Co, signer Elise Martin, elise@pawprint.example')
    expect(t.deal.details.legalName).toBe('Pawprint Pet Co')
    expect(t.email).toMatch(/everything I need/)
  })
})

describe('round thirty-four: after the deal is signed', () => {
  const agreed = (id: string, details: string): Turn => {
    let t = say(newDeal(id), 'Hi Maya, Nora from Petal Skincare. 3 videos, $1,950 total.')
    t = say(t.deal, 'Confirmed!')
    return say(t.deal, details)
  }
  it('reads "Petal Skincare GmbH, Nora Weiss signs, <email>" in one go', () => {
    const t = agreed('r34a', 'Petal Skincare GmbH, Nora Weiss signs, nora@petal.example')
    expect(t.deal.details.legalName).toBe('Petal Skincare GmbH')
    expect(t.deal.details.signerName).toBe('Nora Weiss')
    expect(t.email).toMatch(/everything I need/)
  })
  it('reads "Moss & Fern LLC. Signer: Lena Ortiz, <email>"', () => {
    const t = agreed('r34b', 'Moss & Fern LLC. Signer: Lena Ortiz, lena@mossfern.example')
    expect(t.deal.details.legalName).toBe('Moss & Fern LLC')
    expect(t.email).toMatch(/everything I need/)
  })
  it('a named successor is greeted, and their request for the contract and the terms is met', () => {
    let t = agreed('r34c', 'Petal Skincare GmbH, Nora Weiss signs, nora@petal.example')
    t = say(t.deal, "I signed. I'm leaving Petal next week - my colleague Jonas (jonas@petal.example) takes over.")
    expect(t.email).toMatch(/new point of contact/)
    t = say(t.deal, "Hi Maya, Jonas here. I can't find the contract Nora signed. Can you resend? Also what did you two agree on?")
    expect(t.email).toMatch(/send a copy over again/)
    expect(t.email).toMatch(/3 videos: \$1,950/)
    expect(t.escalations.join(' ')).toMatch(/agreement again/)
  })
  it('"paused until further notice" is a hold, and "we\'re back" lifts it', () => {
    let t = agreed('r34d', 'Petal Skincare GmbH, Nora Weiss signs, nora@petal.example')
    t = say(t.deal, "Bad news: the campaign is paused until further notice. We'll be in touch.")
    expect(t.deal.status).toBe('agreed')
    expect(t.decision.notes).toContain('paused')
    t = say(t.deal, "We're back! Campaign is on again. Can we pick up where we left off?")
    expect(t.decision.notes).toContain('resumed')
    expect(t.email).toMatch(/back on/)
    expect(t.deal.agreed!.terms.totalFee).toBe(1950)
    // said twice, it is not announced twice
    t = say(t.deal, 'As I said, we are back on. Product ships Monday.')
    expect(t.decision.notes).not.toContain('resumed')
  })
  it('"we\'re back" with no hold before it changes nothing', () => {
    let t = agreed('r34e', 'Petal Skincare GmbH, Nora Weiss signs, nora@petal.example')
    t = say(t.deal, "We're back from the trade show. Product ships Monday.")
    expect(t.decision.notes).not.toContain('resumed')
  })
})

describe('round thirty-five: a trade asked for is not a term given', () => {
  const quote = (id: string): Turn => say(newDeal(id), "Hello Maya, Greg at Tundra Coolers. We'd like 2 videos. Our budget is flexible. What do you need from us to give a quote?")
  it('"100% upfront for 5% off" does not move the deal to full payment upfront at the same fee', () => {
    let t = say(quote('r35a').deal, 'OK. 100% upfront for 5% off - can you do that?')
    expect(t.reading.terms.upfrontPct).toBeUndefined()
    expect(t.email).toMatch(/no discount for paying in full upfront/)
    t = say(t.deal, 'Understood, standard terms then. We accept.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.upfrontPct).toBe(50)
    expect(t.deal.agreed!.terms.totalFee).toBe(1300)
  })
  it('a plain "we can pay 100% upfront" is still taken', () => {
    const t = say(quote('r35b').deal, 'We can pay 100% upfront if that helps.')
    expect(t.reading.terms.upfrontPct?.value).toBe(100)
  })
  it('"is the $1,300 negotiable?" and the upfront-discount question are both answered', () => {
    const t = say(quote('r35c').deal, 'Is the $1,300 negotiable at all? And do you offer a discount for paying 100% upfront?')
    expect(t.email).toMatch(/On price:/)
    expect(t.email).toMatch(/no discount for paying in full upfront/)
    expect(t.deal.agreed).toBeNull()
  })
  it('a go-live date stated before agreement gets the timing answer', () => {
    const t = say(quote('r35d').deal, "No usage rights needed for now, organic only. Timeline: we'd like both live by end of January.")
    expect(t.reading.provides.postDate).toBe('end of january')
    expect(t.email).toMatch(/On timing:/)
  })
  it('"I want to speak to Maya directly" is answered and passed on', () => {
    const t = say(quote('r35e').deal, 'Are you a bot? These replies sound automated. I want to speak to Maya directly.')
    expect(t.email).toMatch(/automated assistant/)
    expect(t.email).toMatch(/On speaking directly/)
    expect(t.escalations.join(' ')).toMatch(/speak to Maya directly/)
  })
  it('"want to do another one? Same price?" after a finished deal opens the same package again', () => {
    const msgs = ['Hi Maya, Yuki from Sora Stationery. 1 video for $650?', 'Yes', 'Sora Stationery KK, Yuki Tanaka, yuki@sora.example', 'Signed', 'Shipped', 'Paid deposit', 'Draft looks good', 'Approved', 'Paid']
    let t = say(newDeal('r35f'), msgs[0]!)
    for (const m of msgs.slice(1)) t = say(t.deal, m)
    t = say(t.deal, 'Hey, six months later - want to do another one? Same price?')
    expect(t.decision.options[0]!.terms.videos).toBe(1)
    expect(t.decision.options[0]!.terms.totalFee).toBe(650)
    expect(t.email).toMatch(/1 video: \$650/)
  })
})

describe('round thirty-six: work in person, and a rush', () => {
  it('a budget that also pays for an event is not taken as the fee for the videos', () => {
    const t = say(newDeal('r36a'), "Hi Maya, Priya from Solstice Swim. We want 3 TikToks, plus you'd attend our launch event in Miami on Feb 14. Budget $4,000 all in, travel covered.")
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.totalFee).toBe(1950)
    expect(t.email).toMatch(/On the event: appearing in person is not something I can quote/)
    expect(t.escalations.join(' ')).toMatch(/launch event/)
  })
  it('"live by this Friday - product arrives Wednesday" is a two-day turnaround, held to the minimum', () => {
    const t = say(newDeal('r36b'), 'Hi Maya, Ines from Casa Verde plants. 1 video, $700. But we need it live by this Friday - product arrives Wednesday.')
    expect(t.reading.terms.turnaroundDays?.value).toBe(2)
    expect(t.decision.options[0]!.terms.turnaroundDays).toBe(3)
    expect(t.email).toMatch(/the least I can work with on turnaround is 3 days/)
  })
  const rush = (id: string): Turn => {
    const t = say(newDeal(id), 'Hi Maya, Jo from Peak. 1 video, what is your rate?')
    return say(t.deal, 'How much is the rush?')
  }
  it('"how much is the rush?" prices it beside the standard quote, each with its own posting time', () => {
    const t = rush('r36c')
    expect(t.decision.options.map(o => o.terms.turnaroundDays)).toEqual([14, 3])
    expect(t.email).toMatch(/Option A: 1 video, posted within 14 days of receiving the product: \$650/)
    expect(t.email).toMatch(/Option B: 1 video, posted within 3 days of receiving the product: \$825/)
    expect(t.email).not.toMatch(/Posting within/)
  })
  it('"no rush, standard timing is fine. Confirmed." closes on the standard option', () => {
    const t = say(rush('r36d').deal, 'no rush on our side, standard timing is fine. Confirmed.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.turnaroundDays).toBe(14)
    expect(t.deal.agreed!.terms.totalFee).toBe(650)
  })
  it('"let\'s do the rush one. Confirmed." closes on the rush option', () => {
    const t = say(rush('r36e').deal, "Let's do the rush one. Confirmed.")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.turnaroundDays).toBe(3)
    expect(t.deal.agreed!.terms.totalFee).toBe(825)
  })
  it('a bare "confirmed" with both on the table is asked which', () => {
    const t = say(rush('r36f').deal, 'Confirmed.')
    expect(t.deal.agreed).toBeNull()
  })
})

describe('round thirty-eight: the brand\'s own contract, and a yes that waits on sign-off', () => {
  it('a contract with ownership and a two-year non-compete is not waved through', () => {
    let t = say(newDeal('r38a'), 'Hi Maya, Tess at Orbit Phone Cases. 1 video for $650?')
    t = say(t.deal, 'Yes')
    t = say(t.deal, 'Orbit Accessories LLC, Tess Wynn, tess@orbit.example')
    t = say(t.deal, "I've sent over our standard influencer agreement instead of yours - legal insists. Key points: net 90 payment, we own all content outright, and you can't work with any phone accessory brand for 2 years.")
    expect(t.decision.notes).toContain('contract_differs')
    expect(t.email).toMatch(/goes beyond what we agreed/)
    expect(t.email).not.toMatch(/review and sign/)
    expect(t.email).not.toMatch(/Thanks for the brief/)
    expect(t.escalations.join(' ')).toMatch(/ownership of the content.*non-compete|should not be signed/)
    expect(t.deal.agreed!.terms.netDays).toBe(30)
  })
  it('a plain "contract attached" is still acknowledged as before', () => {
    let t = say(newDeal('r38b'), 'Hi Maya, Tess at Orbit Phone Cases. 1 video for $650?')
    t = say(t.deal, 'Yes')
    t = say(t.deal, 'Orbit Accessories LLC, Tess Wynn, tess@orbit.example')
    t = say(t.deal, 'Contract attached for your signature, same terms as we agreed.')
    expect(t.decision.notes).toContain('contract_received')
  })
  const quote = (id: string): Turn => say(newDeal(id), 'Hi Maya, Jo from Peak. 3 videos, what is your rate?')
  it('"let\'s do 3. I need to get sign-off first" does not close the deal; "signed off" does', () => {
    let t = say(quote('r38c').deal, "Let's do 3. I need to get sign-off first.")
    expect(t.deal.agreed).toBeNull()
    t = say(t.deal, 'Signed off! Go ahead.')
    expect(t.decision.action).toBe('ACCEPT')
  })
  it('"can you hold the price until Friday while I get sign-off?" is answered, and nothing is closed', () => {
    const t = say(quote('r38d').deal, "Let's do 3. Can you hold the price until Friday while I get sign-off?")
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toMatch(/the quote stands while you get sign-off/)
  })
  it('ten questions in one email: rates for 1 and 3 videos are both priced, and policy questions are answered', () => {
    const t = say(newDeal('r38e'), "Hi Maya, Finn from Kettle & Co. A few questions before we make an offer: 1) What's your engagement rate? 2) Where is your audience based? 3) Do you have a media kit? 4) Have you worked with tea brands? 5) Can you do voiceover? 6) Do you allow whitelisting? 7) What's your turnaround? 8) Do you require a deposit? 9) Can we approve the script? 10) What are your rates for 1 and 3 videos?")
    expect(t.decision.options.map(o => o.terms.videos)).toEqual([1, 3])
    expect(t.email).toMatch(/On whitelisting: yes, Spark Ads access is available/)
    expect(t.email).toMatch(/On a deposit: yes, 50% of the fee is due upfront/)
    expect(t.email).toMatch(/engagement rate/)
  })
})

describe('round thirty-nine: disputes once the deal is agreed', () => {
  const agreedDeal = (id: string): Turn => {
    let t = say(newDeal(id), 'Hi Maya, Abe from Rivet Tools. 2 videos for $1,300?')
    t = say(t.deal, 'Yes')
    t = say(t.deal, 'Rivet Tools Inc, Abe Stone, abe@rivet.example')
    return say(t.deal, 'Signed and deposit of $650 sent.')
  }
  it('"we\'ll pay the balance, but minus $100 for the delay" is not waved through', () => {
    const t = say(agreedDeal('r39a').deal, "Both approved. We'll pay the balance, but minus $100 for the delay.")
    expect(t.decision.notes).toContain('fee_stands')
    expect(t.decision.notes).not.toContain('pay_noted')
    expect(t.email).toMatch(/the fee we agreed is \$1,300 and it stays as it is/)
    expect(t.escalations.join(' ')).toMatch(/\$100 less than the agreed fee/)
    expect(t.deal.agreed!.terms.totalFee).toBe(1300)
  })
  it('"we want our deposit back" is acknowledged and goes to the creator; nothing is promised', () => {
    const t = say(agreedDeal('r39b').deal, "It's been 3 weeks. This is unacceptable. We want our deposit back.")
    expect(t.decision.notes).toContain('refund_ask')
    expect(t.email).toMatch(/A refund is not something I can settle in a quick reply/)
    expect(t.escalations.join(' ')).toMatch(/asks for its money back/)
  })
  it('"Paid $650 in full then. Can we get a receipt?" books the fee as paid and answers the receipt', () => {
    const t = say(agreedDeal('r39c').deal, 'Paid $650 in full then. Can we get a receipt?')
    expect(t.deal.closing!.paid).toBe(true)
    expect(t.email).toMatch(/receipt/i)
  })
  it('"3 videos + 30 days usage for $2,350?" is a total, and dropping to two videos is repriced lower', () => {
    let t = say(newDeal('r39d'), 'Hi Maya, Cleo from Halo Haircare. 3 videos + 30 days usage for $2,350?')
    expect(t.decision.action).toBe('CONFIRM')
    expect(t.decision.options[0]!.terms.totalFee).toBe(2350)
    t = say(t.deal, 'Confirmed')
    expect(t.deal.agreed!.terms.totalFee).toBe(2350)
    t = say(t.deal, 'Halo Haircare Ltd, Cleo Banks, cleo@halo.example')
    t = say(t.deal, 'Signed. Change of plan - we only have budget for 2 videos now. Can we amend to 2 videos + 30 days usage?')
    expect(t.decision.options[0]!.terms.videos).toBe(2)
    expect(t.decision.options[0]!.terms.totalFee).toBeLessThan(2350)
    t = say(t.deal, 'OK that works, amend it.')
    expect(t.deal.agreed!.terms.videos).toBe(2)
    expect(t.deal.agreed!.terms.totalFee).toBeLessThan(2350)
  })
  it('a figure we asked about for three videos is not carried onto two', () => {
    let t = say(newDeal('r39e'), 'Hi Maya, Cleo from Halo. 3 videos, $800?')
    t = say(t.deal, 'ok')
    t = say(t.deal, 'Actually we only have budget for 2 videos now. Can we do 2 videos?')
    for (const o of t.decision.options) if (o.terms.videos === 2) expect(o.terms.totalFee).not.toBe(2400)
    expect(t.deal.agreed).toBeNull()
  })
})

describe('round forty: split payments, a yes to their own request, and small shops', () => {
  it('"$300 now and $300 in 60 days" is one fee of $600 with its own payment terms', () => {
    let t = say(newDeal('r40a'), "Hello, I'm Tom, I run a small candle shop. 1 video for $150?")
    t = say(t.deal, 'Ok what if I pay $300 now and $300 in 60 days')
    expect(t.reading.terms.totalFee?.value).toBe(600)
    expect(t.reading.terms.netDays?.value).toBe(60)
    for (const o of t.decision.options) expect(o.terms.totalFee + (o.terms.commissionPct ? 100 : 0)).toBeGreaterThanOrEqual(600)
  })
  it('"what\'s the lowest you could do?" is a price question, not a question about package size', () => {
    let t = say(newDeal('r40b'), "Hello, I'm Tom, I run a small candle shop. 1 video for $150?")
    t = say(t.deal, "I understand. What's the lowest you could do? I'm a one man shop.")
    expect(t.decision.notes).toContain('price_ask')
    expect(t.email).not.toMatch(/smallest package/)
  })
  it('a sole trader\'s details are read, and close the one offer on the table', () => {
    let t = say(newDeal('r40c'), 'Hi Maya, Tom from Wick & Wax. 1 video, what is your rate?')
    t = say(t.deal, 'Tom Baker, sole trader, trading as Wick & Wax. tom@wickwax.example')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.details.signerName).toBe('Tom Baker')
    expect(t.deal.details.legalName).toMatch(/Tom Baker/)
  })
  it('"Deal. Let\'s go with that." after their own what-if picks the option they asked for', () => {
    let t = say(newDeal('r40d'), 'Hey Maya! Priya here from Lumen Skincare. Budget is around $500-700 per creator for one TikTok. Is that in your range?')
    t = say(t.deal, 'Ok. What would it be with 60 days of paid ads usage?')
    t = say(t.deal, "Hmm that's more than I expected. What if we do 30 days of ads?")
    expect(t.decision.options.length).toBe(2)
    expect(t.decision.options[0]!.terms.sparkAdsDays).toBe(30)
    t = say(t.deal, "Deal. Let's go with that.")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.sparkAdsDays).toBe(30)
  })
  it('a bare yes to two options we put forward ourselves still asks which', () => {
    let t = say(newDeal('r40e'), 'Hi Maya, Jo from Peak. Budget is $900, what can we get?')
    if (t.decision.options.length > 1) {
      t = say(t.deal, 'Deal.')
      expect(t.deal.agreed).toBeNull()
    }
  })
  it('"would you be open to us reposting on our Instagram?" is answered', () => {
    let t = say(newDeal('r40f'), 'Hey Maya! Priya here from Lumen Skincare. One TikTok, what is your rate?')
    t = say(t.deal, 'Great. And would you be open to us reposting on our Instagram?')
    expect(t.email).toMatch(/needs usage rights/)
  })
  it('"is that in your range?" is answered by the quote itself', () => {
    const t = say(newDeal('r40g'), 'Hey Maya! Priya here from Lumen Skincare. Budget is around $500-700 per creator for one TikTok. Is that in your range?')
    expect(t.email).not.toMatch(/check on your question/)
    expect(t.decision.options.length).toBeGreaterThan(0)
  })
  it('a posting schedule longer than the limit is not dropped in silence', () => {
    const t = say(newDeal('r40h'), "Hi Maya, Dana at Northwind Agency for Solara Sunscreen. We'd like 4 videos over 4 months (one per month), 90 days usage on each. Client budget is $6,000 all in. Thoughts?")
    expect(t.email).toMatch(/On the schedule: posting spread over about 4 months/)
    expect(t.escalations.join(' ')).toMatch(/posted over about 4 months/)
  })
  it('"who owns the content after the usage period ends?" is answered once', () => {
    let t = say(newDeal('r40i'), 'Hi Maya, Jo from Peak. 2 videos + 30 days usage for $1,700?')
    t = say(t.deal, 'Confirmed')
    t = say(t.deal, 'Also who owns the content after the usage period ends?')
    expect(t.email).toMatch(/I keep ownership of the content throughout/)
    expect(t.email).not.toMatch(/contract points/)
  })
})

describe('round forty-one: a trip folded into an offer, and details in three short sentences', () => {
  const quoted = (id: string): Turn => say(newDeal(id), "Hi Maya, Leo from Brightline Luggage. We'd like 2 videos. What do you charge?")
  it('"that\'s a bit steep" is heard as a price objection', () => {
    const t = say(quoted('r41a').deal, "That's a bit steep. We paid another creator with 200k followers $400 per video last month.")
    expect(t.decision.notes).toContain('price_ask')
    expect(t.deal.agreed).toBeNull()
  })
  it('an offer that includes flying out to film on location says the trip is not in the terms, and raises it', () => {
    const t = say(quoted('r41b').deal, 'OK how about this: $1,100 for 2 videos, and we cover a round trip flight for you to shoot at our Lisbon pop-up?')
    expect(t.email).toMatch(/On the trip: travelling to film on location is not something I can confirm/)
    expect(t.escalations.length).toBeGreaterThan(0)
    expect(t.deal.agreed).toBeNull()
  })
  it('"Brightline Travel Goods Ltd. Leo Marsh. leo@brightline.example." gives all three signing details', () => {
    let t = say(quoted('r41c').deal, 'Yes, confirmed.')
    t = say(t.deal, 'Brightline Travel Goods Ltd. Leo Marsh. leo@brightline.example. Also can you invoice us in GBP?')
    expect(t.deal.details).toMatchObject({ signerName: 'Leo Marsh', signerEmail: 'leo@brightline.example' })
    expect(t.deal.details.legalName).toMatch(/^Brightline Travel Goods Ltd\.?$/)
    expect(t.email).not.toMatch(/could you send me the company's legal name/)
  })
  it('"Contract signed. ... the deposit may arrive in 2 weeks. Can you start anyway?" records the signature and asks the creator', () => {
    let t = say(quoted('r41d').deal, 'Yes, confirmed.')
    t = say(t.deal, 'Brightline Travel Goods Ltd. Leo Marsh. leo@brightline.example.')
    t = say(t.deal, 'Contract signed. One issue: our finance team pays on the 15th of the month only, so the deposit may arrive in 2 weeks. Can you start anyway?')
    expect(t.deal.closing!.contractSigned).toBe(true)
    expect(t.email).toMatch(/On starting before the upfront payment is in/)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
})

describe('round forty-two: a campaign brief in bullets, a director on cc, and a casual first message', () => {
  const brief = "Hi Maya,\n\nHope you're well! I'm reaching out from Fernway (sustainable activewear).\n\nCampaign overview:\n- Deliverables: 2x TikTok videos (30-45s)\n- Timeline: live by end of May\n- Usage: 90 days organic + paid\n- Exclusivity: none\n- Budget: $1,800\n\nLet me know if this works!\n\nBest,\nHollis Grant\nInfluencer Marketing Manager | Fernway\nhollis@fernway.example | +1 415 555 0134"
  it('reads "Usage: 90 days organic + paid" and "Exclusivity: none" from a bulleted brief', () => {
    const t = say(newDeal('r42a'), brief)
    expect(t.reading.terms.usageRightsDays?.value).toBe(90)
    expect(t.reading.terms.exclusivityDays?.value).toBe(0)
    expect(t.reading.terms.netDays).toBeUndefined()
    expect(['COUNTER', 'CONFIRM']).toContain(t.decision.action)
    expect(t.decision.options[0]!.terms).toMatchObject({ videos: 2, usageRightsDays: 90, exclusivityDays: 0 })
  })
  it('"my director needs to approve anything over $2k" is not an offer, and our price does not move on it', () => {
    let t = say(newDeal('r42b'), brief)
    const fees = t.decision.options.map(o => o.terms.totalFee)
    t = say(t.deal, "Hi Maya,\n\nThanks for the quick reply. I've looped in my director Petra (cc'd) who needs to approve anything over $2k.\n\nPetra - Maya's quote is below. I think option A is worth it.\n\nHollis")
    expect(t.reading.terms.totalFee).toBeUndefined()
    expect(t.deal.lastProposal!.map(o => o.terms.totalFee)).toEqual(fees)
    expect(t.deal.agreed).toBeNull()
  })
  it('"$2,200 for option A if you can add a third video. Otherwise option B": the offer is answered and B stays as quoted', () => {
    let t = say(newDeal('r42c'), 'Hi Maya, Hollis from Fernway. 2 videos with 90 days usage and 90 days of Spark Ads. Budget is $1,800.')
    expect(t.decision.options.length).toBe(2)
    const b = t.decision.options.find(o => o.label === 'B')!
    t = say(t.deal, "Hi Maya, Petra here. I've reviewed. We can approve $2,200 for option A if you can add a third video. Otherwise we'll go with option B.")
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options.find(o => o.label === 'A')!.terms.videos).toBe(3)
    expect(t.decision.options.find(o => o.label === 'B')!.terms).toEqual(b.terms)
    t = say(t.deal, 'Understood. Option B then. Hollis will handle the paperwork from here.')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms).toEqual(b.terms)
  })
  it('a casual first message asking for rates is answered, not held', () => {
    let t = say(newDeal('r42d'), 'hey is this maya?? saw ur tiktok. i have a clothing brand. how much for a post')
    expect(t.decision.action).toBe('INFO')
    t = say(t.deal, 'can u do 2 for 800')
    t = say(t.deal, 'bet. 1000 for 2?')
    expect(t.reading.terms.totalFee?.value).toBe(1000)
    expect(t.decision.action).toBe('COUNTER')
  })
  it('"its called DRIPT. im the owner. deshawn carter. <email>" gives the signing details', () => {
    let t = say(newDeal('r42e'), 'hey i have a clothing brand. 1 video, how much')
    t = say(t.deal, 'fine 650')
    t = say(t.deal, 'its called DRIPT. im the owner. deshawn carter. dript.official@gmail.example')
    expect(t.deal.details).toMatchObject({ legalName: 'DRIPT', signerName: 'Deshawn Carter', signerEmail: 'dript.official@gmail.example' })
  })
  it('"Draft 1 looks great, approved! For draft 2 can you reshoot the opening" approves one and takes the change for the other', () => {
    let t = say(newDeal('r42f'), 'Hi Maya, Wren from Tidepool Swim. 2 videos for $1,300?')
    t = say(t.deal, 'Yes, confirmed.')
    t = say(t.deal, 'Tidepool Swim Co, Wren Abbott, wren@tidepool.example')
    t = say(t.deal, 'Draft 1 looks great, approved! For draft 2 can you reshoot the opening with the blue suit instead of the green?')
    expect(t.decision.notes).toContain('approved_part')
    expect(t.decision.notes).toContain('revision')
    expect(t.deal.closing!.contentApproved).toBeFalsy()
  })
})

describe('round forty-three: an agency net fee, equity, and payment on posting', () => {
  it('"We take 15% so your net would be $2,550": the fee is what reaches the creator', () => {
    const t = say(newDeal('r43a'), 'Hi! We are an agency representing a mobile game client. Budget is $3,000 for 3 videos. We take 15% so your net would be $2,550. Is that OK?')
    expect(t.reading.terms.totalFee?.value).toBe(2550)
    expect(t.reading.terms.commissionPct).toBeUndefined()
    expect(t.decision.options[0]!.terms.totalFee).toBeLessThanOrEqual(2550)
    expect(t.email).not.toContain('$3,000')
  })
  it('"can\'t go above $3,000. Could you do 2 videos for that instead?": the figure named is the price of the new count', () => {
    let t = say(newDeal('r43b'), 'Hi Maya, we want 3 videos with 90 days of usage rights and 60 days of Spark Ads. What is your rate?')
    t = say(t.deal, "The client can't go above $3,000 gross. Could you do 2 videos for that instead?")
    expect(t.reading.terms.totalFee?.value).toBe(3000)
    expect(t.reading.terms.videos?.value).toBe(2)
    expect(t.reading.unresolved).toEqual([])
  })
  it('equity instead of a fee is declined in words, and "$300 plus equity" is read as an offer of $300', () => {
    let t = say(newDeal('r43c'), "Hey Maya! Love your content. We're a startup and can't pay cash yet, but we can give you 0.1% equity for 4 videos. Interested?")
    expect(t.email).toContain('rather than equity')
    expect(t.email).not.toContain('offer of product')
    t = say(t.deal, 'What if we did $300 plus equity?')
    expect(t.reading.terms.totalFee?.value).toBe(300)
    expect(t.decision.action).toBe('COUNTER')
    expect(t.email).toContain('On equity')
    expect(t.deal.agreed).toBeNull()
  })
  it('"what\'s the lowest you\'d go?" is answered on price, not with the smallest package', () => {
    let t = say(newDeal('r43d'), 'Hi Maya, we would like 1 video. What is your rate?')
    t = say(t.deal, "What's the lowest you'd go? We really are bootstrapped.")
    expect(t.email).toContain('On price')
    expect(t.email).not.toContain('smallest package')
  })
  it('"yes to your price for 1 video. Let\'s do it. I\'m Sam Liu, company is Brightloop Inc": accepted, with the signer read', () => {
    let t = say(newDeal('r43e'), 'Hi Maya, we would like 1 video. What is your rate?')
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, "We're back! Cofounder says yes to your price for 1 video. Let's do it. I'm Sam Liu, company is Brightloop Inc, sam@brightloop.example")
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.totalFee).toBe(fee)
    expect(t.reading.provides).toMatchObject({ legalName: 'Brightloop Inc', signerName: 'Sam Liu', signerEmail: 'sam@brightloop.example' })
  })
  it('"Agreed at your number. But we want to pay 50% on posting and 50% 30 days after": no deal until the payment terms are answered', () => {
    let t = say(newDeal('r43f'), 'Hi Maya, we would like 2 videos. What is your rate?')
    t = say(t.deal, 'Fine. Agreed at your number. But we want to pay 50% on posting and 50% 30 days after.')
    expect(t.reading.terms.upfrontPct?.value).toBe(0)
    expect(t.deal.agreed).toBeNull()
    expect(t.email).toContain('upfront')
    t = say(t.deal, 'OK standard terms then. Contract goes to Wren Castillo, Alder & Oak Ltd, wren@alderoak.example')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.upfrontPct).toBe(50)
    expect(t.reading.provides).toMatchObject({ legalName: 'Alder & Oak Ltd', signerName: 'Wren Castillo' })
  })
  it('"must not mention any other sunscreen brand for 2 weeks" is exclusivity for 14 days', () => {
    let t = say(newDeal('r43g'), 'Hello Maya, this is Renata from Solara Suncare. We would like 1 TikTok. What is your rate?')
    t = say(t.deal, "OK. I spoke with finance and we can do $500, but we'd need the video live before June 1 and it must not mention any other sunscreen brand for 2 weeks.")
    expect(t.reading.terms.exclusivityDays?.value).toBe(14)
    expect(t.decision.options.some(o => o.terms.exclusivityDays === 14)).toBe(true)
  })
})

describe('round forty-four: halting English, a payment reported early, and a parcel that arrived', () => {
  it('"OK. Agree. Company name … Sign people is Li Wei." is an acceptance with the signer read', () => {
    let t = say(newDeal('r44a'), 'Hello, I am Li Wei from Shenzhen Brightstar Electronics. We want 1 video. How much?')
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'OK. Agree. Company name Shenzhen Brightstar Electronics Co., Ltd. Sign people is Li Wei. Email liwei@brightstar.example. How to pay you? Paypal OK?')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms.totalFee).toBe(fee)
    expect(t.reading.provides).toMatchObject({ signerName: 'Li Wei', signerEmail: 'liwei@brightstar.example' })
  })
  it('"We paid 200 USD by Paypal already" before any agreement is not an offer of $200', () => {
    let t = say(newDeal('r44b'), 'Hello, I am Li Wei from Shenzhen Brightstar Electronics. We want 1 video. How much?')
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, 'We paid 200 USD by Paypal already. Please check. Sample sent by DHL, tracking 4455667788.')
    expect(t.reading.terms.totalFee).toBeUndefined()
    expect(t.deal.agreed).toBeNull()
    expect(t.deal.lastProposal![0]!.terms.totalFee).toBe(fee)
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  it('"before we talk numbers - are you working with any other skincare brands?" goes to the creator, not answered with audience figures', () => {
    const t = say(newDeal('r44c'), 'Hi Maya, quick question before we talk numbers - are you currently working with any other skincare brands? We need category exclusivity for 3 months.')
    expect(t.email).not.toContain('followers')
    expect(t.escalations.length).toBeGreaterThan(0)
  })
  const agreed = () => {
    let t = say(newDeal('r44d'), "Hi Maya, Noor from Kettle & Leaf tea. 2 videos, 30 days usage. What's your rate?")
    t = say(t.deal, 'That works, confirmed. Legal name Kettle & Leaf Trading Ltd, signer Noor Haddad, noor@kettleleaf.example.')
    expect(t.deal.agreed).not.toBeNull()
    return t
  }
  it('"Deposit sent today, ref KL-8841." in a longer message is recorded as a payment', () => {
    let t = agreed()
    t = say(t.deal, "Deposit sent today, ref KL-8841. Also our CEO wondered if you could come to our London pop-up on the 14th and film there? We'd cover the train.")
    expect(t.reading.signals).toContain('payment_sent')
    expect(t.email).toContain('upfront payment')
  })
  it('"Payment sent once the video is live" states how payment works: no payment is recorded', () => {
    let t = agreed()
    t = say(t.deal, 'Just to check how this works on our side: payment sent once the video is live, correct?')
    expect(t.reading.signals).not.toContain('payment_sent')
  })
  it('"it\'s been 10 days since the product arrived": the parcel is recorded as delivered and no longer asked for', () => {
    let t = agreed()
    t = say(t.deal, "Hi Maya, any update on the first draft? It's been 10 days since the product arrived.")
    expect(t.deal.closing!.productShipped).toBe(true)
    expect(t.email).not.toContain('with tracking details once it ships')
  })
})

describe('round forty-five: a right they insist on, answers typed under our lines, and a deal this thread never saw', () => {
  it('"Can\'t do without exclusivity" keeps the exclusivity in the offer, and "what\'s the max you can do?" gets the limit', () => {
    let t = say(newDeal('r45a'), 'Hi Maya, Imogen at Pellow Sleep. We would like 2 videos. What would you charge?')
    t = say(t.deal, 'One thing: our legal team needs 12 months exclusivity in the sleep category. Standard for us.')
    expect(t.decision.options[0]!.terms.exclusivityDays).toBe(90)
    const fee = t.decision.options[0]!.terms.totalFee
    t = say(t.deal, "Can't do without exclusivity I'm afraid. What's the max you can do?")
    expect(t.deal.lastProposal![0]!.terms.exclusivityDays).toBe(90)
    expect(t.deal.lastProposal![0]!.terms.totalFee).toBe(fee)
    expect(t.email).toContain('the longest I can offer is 90 days')
    t = say(t.deal, 'OK 90 days works. Send the contract to Imogen Farr, Pellow Sleep Ltd, imogen@pellow.example')
    expect(t.decision.action).toBe('ACCEPT')
    expect(t.deal.agreed!.terms).toMatchObject({ exclusivityDays: 90, totalFee: fee })
  })
  it('"We need 7 days." typed under our quoted posting line is a posting time of 7 days', () => {
    let t = say(newDeal('r45b'), 'Hi Maya! What is your rate for 1 video? Thanks, Bea @ Mossy Oak Soap')
    t = say(t.deal, 'Thanks Maya. Answers inline:\n\n> 1 video: $650\nCan you do $600?\n\n> Posting within 14 days of receiving the product.\nWe need 7 days.\n\n> 1 round of revisions included.\nFine.')
    expect(t.reading.terms.turnaroundDays?.value).toBe(7)
    expect(t.decision.options[0]!.terms.turnaroundDays).toBe(7)
  })
  it('"We agreed last month … the contract is signed" in a thread with no deal is held for the creator, not confirmed', () => {
    const t = say(newDeal('r45c'), "Hi Maya, Hugo from Trailmix Bars here. We agreed last month on 2 videos for $1,300 - the contract is signed. I'm taking over from Leah. Can you remind me where we are?")
    expect(t.decision.action).toBe('HOLD')
    expect(t.escalations.length).toBe(1)
    expect(t.email ?? '').not.toContain('$1,300')
    expect(t.deal.agreed).toBeNull()
  })
  it('"once the contract is signed we will ship" is not a claim of an earlier deal', () => {
    const t = say(newDeal('r45d'), 'Hi Maya, we would like 2 videos for $1,300. Once the contract is signed we will ship the product.')
    expect(t.decision.action).not.toBe('HOLD')
  })
})

describe('round forty-six: a no that is not a yes, and rights they refuse to give up', () => {
  const open = (id: string) => say(newDeal(id), 'Hi Maya, we would like 1 video. What is your rate?')
  for (const no of ["That won't work for us.", "That doesn't work for us.", 'Not sure that works.', "We can't agree to that.", 'This does not work for us', "Hmm, I don't think that is going to work for us."]) {
    it(`"${no}" is never a yes: nothing is agreed and the price does not move`, () => {
      let t = open('r46a')
      const fee = t.decision.options[0]!.terms.totalFee
      t = say(t.deal, no)
      expect(t.reading.affirms).toBe(false)
      expect(t.decision.action).toBe('REPLY')
      expect(t.deal.agreed).toBeNull()
      expect(t.deal.lastProposal![0]!.terms.totalFee).toBe(fee)
      expect(t.email).toContain('does not work for you as it stands')
    })
  }
  it('"I don\'t think we can do $650" is not an offer of our own price back to us', () => {
    let t = open('r46b')
    const fee = t.decision.options[0]!.terms.totalFee
    for (const m of [`I don't think we can do $${fee}.`, `$${fee} is not going to happen.`, `No way we can do $${fee}, sorry.`, `I doubt we can stretch to $${fee}.`]) {
      const u = say(t.deal, m)
      expect(u.reading.terms.totalFee).toBeUndefined()
      // "is not going to happen" may also read as the deal ending, which is held for the creator
      expect(['REPLY', 'HOLD']).toContain(u.decision.action)
      expect(u.deal.agreed).toBeNull()
    }
  })
  it('"That works for us", "No objections from our side" and "I don\'t see why not" are still a yes', () => {
    for (const yes of ['That works for us.', 'No objections from our side.', "I don't see why not.", "I can't say no to that.", "We don't have any issues with that."]) {
      const t = say(open('r46c').deal, yes)
      expect(t.decision.action).toBe('ACCEPT')
    }
  })
  it('"Tuesday won\'t work for a call" is about a date, not the offer', () => {
    const t = say(open('r46d').deal, "Tuesday won't work for a call, how about Wednesday?")
    expect(t.reading.pushback).toBeFalsy()
    expect(t.deal.agreed).toBeNull()
  })
  it('rights they refuse to give up stay in the offer', () => {
    let t = say(newDeal('r46e'), 'Hi Maya, 2 videos with 60 days usage rights and 30 days exclusivity. What would that be?')
    const fee = t.decision.options[0]!.terms.totalFee
    for (const m of ["We can't drop the usage rights, sorry.", 'Not without usage rights.', "We don't want to lose the usage rights.", 'We never said no exclusivity.', 'Happy to go ahead, but not if it means losing the usage rights.']) {
      const u = say(t.deal, m)
      expect(u.reading.terms.usageRightsDays?.value).not.toBe(0)
      expect(u.reading.terms.exclusivityDays?.value).not.toBe(0)
      expect(u.deal.lastProposal![0]!.terms).toMatchObject({ usageRightsDays: 60, exclusivityDays: 30, totalFee: fee })
    }
    t = say(t.deal, 'Too much. Drop the price, not the usage rights. Exclusivity we can live without.')
    expect(t.decision.options[0]!.terms).toMatchObject({ usageRightsDays: 60, exclusivityDays: 0 })
    expect(t.decision.options[0]!.terms.totalFee).toBeLessThan(fee)
  })
  it('"Sounds good but can you add a second video?" is a new package to price, not a yes to one video', () => {
    let t = open('r46f')
    t = say(t.deal, 'Sounds good but can you add a second video?')
    expect(t.deal.agreed).toBeNull()
    expect(t.decision.options[0]!.terms.videos).toBe(2)
    expect(t.escalations).toEqual([])
  })
})

describe('round forty-six: sixty-six ways of saying no, none of them a yes', () => {
  const NO = ["Neither of those works for us.", "None of these work for us.", "Nothing here works for us.", "Sorry, that's not going to fly.", "That's a no from us.", "No can do.", "No thanks.", "Not happening at that price.", "We're not ok with that.", "We are not happy with that.", "I'm not good with that number.", "We're not fine with those terms.", "That isn't a deal we can take.", "We aren't on board with that.", "Not a deal.", "It's not a deal yet.", "We don't accept.", "We do not accept those terms.", "Not approved, sorry.", "Legal has not approved this.", "This hasn't been approved.", "We're not aligned yet.", "Not confirmed yet - waiting on finance.", "I can't confirm that.", "We can't go ahead with that.", "We won't go with that.", "We are not going with A.", "Let's not do this.", "Let's not go ahead.", "I'm afraid we're not in.", "Not sounding good on our side.", "That doesn't sound good to us.", "It doesn't look good, budget-wise.", "Far from perfect.", "That is not perfect for us.", "Hardly a deal.", "Not all good I'm afraid.", "We were happy with it until we saw the price.", "We'd be happy with half that.", "Happy to proceed if you halve the price.", "We would go ahead at $300.", "We'll take it if you include usage rights for free.", "Don't send the contract yet.", "Please do not send the agreement.", "Not ready to lock it in.", "We haven't agreed to anything.", "Nobody here agreed to that.", "I never said yes.", "That's not correct.", "Not exactly.", "Not done yet.", "No deal.", "Not fine.", "It's not a yes.", "Not yes, not no - let me check.", "Yes? No. Sorry.", "ok no", "yeah no that's too much", "yeah, no.", "Yeah right. $600 for one video?", "Sure, if it were half the price.", "Fine by me if it's $300.", "Deal? Not at that price.", "sounds good in theory but no", "Looks good but we can't do it.", "All good except the price, which is a dealbreaker."]
  it('with one offer on the table, no refusal closes a deal', () => {
    const base = say(newDeal('r46n1'), 'Hi Maya, we would like 1 video. What is your rate?')
    for (const no of NO) {
      const t = say(structuredClone(base.deal), no.replace('$600', '$' + base.decision.options[0]!.terms.totalFee))
      expect(t.deal.agreed, no).toBeNull()
      expect(t.decision.action, no).not.toBe('ACCEPT')
    }
  })
  it('with two options on the table, no refusal closes a deal', () => {
    const base = say(newDeal('r46n2'), 'Hi Maya, 2 videos with 60 days usage rights. Budget is $1,000.')
    expect(base.decision.options.length).toBe(2)
    for (const no of NO) {
      const t = say(structuredClone(base.deal), no)
      expect(t.deal.agreed, no).toBeNull()
      expect(t.decision.action, no).not.toBe('ACCEPT')
    }
  })
})

describe('round forty-seven: things the brand says have NOT happened are not recorded as done', () => {
  const agreed = (id: string) => {
    let t = say(newDeal(id), 'Hi Maya, Jo at Kettle Co. We would love 1 TikTok video. What is your rate?')
    t = say(t.deal, 'Deal, lets go with that. Contract goes to Jo Park, Kettle Co Ltd, jo@kettle.example')
    expect(t.decision.action).toBe('ACCEPT')
    return t.deal
  }
  const cases: [string, keyof NonNullable<Deal['closing']>, RegExp][] = [
    ["We can't approve this draft yet.", 'contentApproved', /not approved yet/],
    ["Legal hasn't approved the video.", 'contentApproved', /not approved yet/],
    ['The deposit was not sent, sorry - finance missed it.', 'depositPaid', /payment has not gone out/],
    ['Nobody has signed the contract on our side yet.', 'contractSigned', /not signed on your side/],
    ['We have not shipped the product yet.', 'productShipped', /has not gone out yet/],
  ]
  for (const [text, flag, line] of cases) {
    it(`"${text}" leaves ${flag} unset and says what is being waited for`, () => {
      const t = say(agreed('r47' + flag + text.length), text)
      expect(t.deal.closing![flag]).toBeFalsy()
      expect(t.decision.action).toBe('FOLLOWUP')
      expect(t.escalations.length).toBe(0)
      expect(t.email).toMatch(line)
    })
  }
  it('"Brief is not ready." is not a brief, and the reply asks for it when it is', () => {
    const t = say(agreed('r47brief'), 'Brief is not ready.')
    expect(t.reading.signals).not.toContain('brief_sent')
    expect(t.email).toContain('send the brief over when it is ready')
  })
  it('the positive statements still count', () => {
    let t = say(agreed('r47pos'), "We can't wait - contract signed and attached, deposit sent today.")
    expect(t.deal.closing!.contractSigned).toBe(true)
    t = say(t.deal, 'Not only approved, we love it. Go live!')
    expect(t.deal.closing!.contentApproved).toBe(true)
  })
})

describe('round forty-eight: answers to a priced change of agreed terms', () => {
  const pending = (id: string) => {
    let t = say(newDeal(id), 'Hi Maya, Jo at Kettle Co. We would love 1 TikTok video. What is your rate?')
    t = say(t.deal, 'Deal, lets go with that. Contract goes to Jo Park, Kettle Co Ltd, jo@kettle.example')
    t = say(t.deal, 'We would like to change the agreement to extend the usage rights to 90 days.')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.deal.amendFloor).not.toBeNull()
    return t.deal
  }
  for (const no of ["We can't go ahead with that.", "That won't work for us.", 'yeah, no.', "Hmm, that's a lot. No thanks.", 'No.', "We'll pass on the extension."]) {
    it(`"${no}" drops the change and keeps the deal as agreed`, () => {
      const t = say(pending('r48no' + no.length), no)
      expect(t.deal.status).toBe('agreed')
      expect(t.deal.amendFloor).toBeNull()
      expect(t.deal.agreed!.terms.usageRightsDays).toBe(0)
      expect(t.decision.notes).toContain('original_stands')
      expect(t.escalations.length).toBe(0)
    })
  }
  for (const q of ['That is too expensive.', 'Is that the best you can do?', 'Hmm. Can you do it for $50 less?', 'Any wiggle room on that?']) {
    it(`"${q}" is answered: the price for the change stands and the original terms remain available`, () => {
      const t = say(pending('r48q' + q.length), q)
      expect(t.decision.action).toBe('REPLY')
      expect(t.email).toContain('the price below is the best I can do')
      expect(t.deal.status).toBe('agreed')
      expect(t.deal.agreed!.terms.usageRightsDays).toBe(0)
    })
  }
  it('"Can we do 60 days instead?" re-prices the change for 60 days of usage', () => {
    const t = say(pending('r48d'), 'Can we do 60 days instead?')
    expect(t.decision.action).toBe('COUNTER')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(60)
  })
  it('"No problem, go ahead." and "No thanks needed, that works!" agree the change; neither approves a video', () => {
    for (const yes of ['No problem, go ahead.', 'No thanks needed, that works!']) {
      const t = say(pending('r48y' + yes.length), yes)
      expect(t.decision.action).toBe('ACCEPT')
      expect(t.deal.agreed!.terms.usageRightsDays).toBe(90)
      expect(t.deal.closing!.contentApproved).toBe(false)
    }
  })
  it('"let\'s cancel the whole thing" is a cancellation, not a refusal of the change', () => {
    const t = say(pending('r48c'), "We can't do that, let's cancel the whole thing.")
    expect(t.reading.signals).toContain('cancel')
    expect(t.decision.notes).not.toContain('original_stands')
  })
  it('"Fine, go ahead." after a refused change, before anything is signed, approves no content', () => {
    let t = say(newDeal('r48g'), 'Hi Maya, Jo at Kettle Co. We would love 1 TikTok video. What is your rate?')
    t = say(t.deal, 'Deal, lets go with that. Contract goes to Jo Park, Kettle Co Ltd, jo@kettle.example')
    t = say(t.deal, 'We need to amend the agreement: can you do net 60 instead of net 30?')
    t = say(t.deal, 'Fine, go ahead.')
    expect(t.deal.closing!.contentApproved).toBe(false)
    expect(t.reading.signals).not.toContain('content_approved')
  })
})

describe('round forty-nine: money that is not the fee, a yes that is not final, and a bare time after "faster"', () => {
  const open = (id: string) => say(newDeal(id), 'Hi Maya, Dana from Brightleaf Tea. We want 2 TikTok videos. What do you charge?')
  for (const text of ['A $500 deposit works.', 'Late fee of $50 seems harsh.', 'Kill fee of $200 is ok.', 'We paid $700 for 2 videos last time.']) {
    it(`"${text}" offers no fee`, () => {
      const t = say(open('r49m' + text.length).deal, text)
      expect(t.reading.terms.totalFee).toBeUndefined()
      expect(t.deal.status).toBe('open')
    })
  }
  for (const text of ['Yes in principle.', 'I think we can make that work, just need to double check the numbers.', "Let's do it - but invoice in EUR please."]) {
    it(`"${text}" is not yet an agreement`, () => {
      const t = say(open('r49y' + text.length).deal, text)
      expect(t.decision.action).not.toBe('ACCEPT')
      expect(t.deal.status).toBe('open')
    })
  }
  it('the EUR request is answered with the currency the offer is in', () => {
    const t = say(open('r49eur').deal, "Let's do it - but invoice in EUR please.")
    expect(t.email).toContain('US dollars')
  })
  it('"Could you turn it around faster? 10 days." puts 10 days of posting time in the offer', () => {
    const t = say(open('r49t').deal, 'Could you turn it around faster? 10 days.')
    expect(t.reading.terms.turnaroundDays?.value).toBe(10)
    expect(t.decision.options[0]!.terms.turnaroundDays).toBe(10)
    expect(t.escalations.length).toBe(0)
  })
  it('"We have 30 days usage in mind." is usage rights, not a posting deadline', () => {
    const t = say(open('r49u').deal, 'We have 30 days usage in mind.')
    expect(t.reading.terms.usageRightsDays?.value).toBe(30)
    expect(t.reading.terms.turnaroundDays).toBeUndefined()
  })
  for (const text of ['Can you do anything on price?', 'Any discount for a first collab?', 'Could you sharpen your pencil on this?']) {
    it(`"${text}" is answered by asking for their budget, once`, () => {
      const t = say(open('r49p' + text.length).deal, text)
      expect(t.email).toContain('Tell me the budget you are working with')
      expect(t.email).not.toContain('On price: the quote here is for exactly this package')
      expect(t.escalations.length).toBe(0)
    })
  }
})

describe('round fifty: questions that were passed on or ignored, now answered', () => {
  const open = (id: string) => say(newDeal(id), 'Hi Maya, Dana from Brightleaf Tea. We want 2 TikTok videos. What do you charge?')
  const answered: [string, RegExp][] = [
    ['Can we see the video before it goes live?', /only posted once you have approved it/],
    ['Do we get to approve the content?', /only posted once you have approved it/],
    ['Do you disclose it as an ad?', /labelled as a paid partnership/],
    ['Is it marked as sponsored?', /labelled as a paid partnership/],
    ['Do you need us to send product?', /film with the product in hand/],
    ['Should we ship you some samples?', /film with the product in hand/],
    ['How does this work?', /How it works: we settle the terms by email/],
    ['What are the next steps?', /How it works: we settle the terms by email/],
    ['What do you need from us to get started?', /How it works: we settle the terms by email/],
    ['Can we add our CEO to this thread?', /add anyone who needs to be on it/],
  ]
  for (const [q, line] of answered) {
    it(`"${q}" is answered without a task for the creator`, () => {
      const t = say(open('r50a' + q.length + q[4]).deal, q)
      expect(t.email).toMatch(line)
      expect(t.escalations.length).toBe(0)
      expect(t.deal.status).toBe('open')
    })
  }
  it('"Can you post without the #ad tag?" is still told that every sponsored post is disclosed', () => {
    const t = say(open('r50ad').deal, 'Can you post without the #ad tag?')
    expect(t.email).toContain('Every sponsored post is disclosed as an ad')
  })
  it('"Does this work for you?" is not mistaken for a question about the process', () => {
    const t = say(open('r50w').deal, 'Does this work for you?')
    expect(t.email).not.toContain('How it works')
  })
  for (const [q, n] of [['What would 5 videos cost?', 5], ['Do you offer a bundle price for 5 videos?', 5], ['How much would 3 videos be?', 3], ['Any deal on a pack of 4?', 4], ['What is the price for 1 video?', 1]] as const) {
    it(`"${q}" gets a price for ${n} next to the offer on the table, and commits to nothing`, () => {
      const t = say(open('r50n' + q.length).deal, q)
      expect(t.decision.options.map(o => o.terms.videos).sort()).toEqual([2, n].sort())
      expect(t.deal.status).toBe('open')
      expect(t.escalations.length).toBe(0)
    })
  }
})

describe('round fifty-one: one-word replies to an offer', () => {
  const open = (id: string) => say(newDeal(id), 'Hi Maya, Dana from Brightleaf Tea. We want 2 TikTok videos. What do you charge?')
  for (const ok of ['ok', 'sure', 'Okay.', '\u{1F44D}']) {
    it(`"${ok}" is neither assumed to be a yes nor met with silence: it is asked once`, () => {
      let t = say(open('r51ok' + ok.length + ok.charCodeAt(0)).deal, ok)
      expect(t.decision.action).toBe('REPLY')
      expect(t.email).toContain('is that a yes to the terms in my last email?')
      expect(t.deal.status).toBe('open')
      t = say(t.deal, 'yes')
      expect(t.decision.action).toBe('ACCEPT')
    })
  }
  for (const no of ['no', 'nope', 'no thanks', 'No.\n\nDana']) {
    it(`"${no.replace(/\n/g, ' ')}" is a refusal of the offer as it stands, and the reply asks what would work`, () => {
      const t = say(open('r51no' + no.length).deal, no)
      expect(t.reading.pushback).toBe(true)
      expect(t.email).toContain('Tell me what you would need to change')
      expect(t.deal.status).toBe('open')
    })
  }
  it('"No problem!" is not a refusal', () => {
    const t = say(open('r51np').deal, 'No problem!')
    expect(t.reading.pushback).toBeFalsy()
  })
})

describe('round fifty-two: a spelled-out first offer is answered, not held on a faint doubt', () => {
  const offers = [
    "Hey!\n\nI'm Sam from TidyNest, we make a charging dock.\nWe did $45,000 in TikTok Shop sales last quarter.\n\nWe're looking for 3x videos. The fee would be 3150€ all in. Usage: 90 days We'll send you the product (worth $129) to keep. Payment is 50% upfront and the balance net 45.\n\nHow soon could you post once the product arrives?\n\nKind regards,\nSam",
    "Hi there,\n\nI'm Jordan from Hearth & Fig, we make a cat fountain.\n\n- Deliverables: 3x videos and 1 live stream\n- Commission: 15%\n- We'll send you the product (worth $189) to keep.\n\nBest,\nJordan",
    "Hey!\n\nI'm Leo from FrothCo, we make a chore coat.\nThe chore coat retails for $29.\n\nThe ask is 3 TikTok videos. The fee would be $1,400 all in. We'll send you the product (worth $29) to keep.\n\nBest,\nLeo",
  ]
  for (const [i, text] of offers.entries()) {
    it(`offer ${i + 1} gets a reply`, () => {
      const t = say(newDeal('r52o' + i), text)
      expect(t.reading.category).toBe('deal')
      expect(t.decision.action).not.toBe('HOLD')
      expect(t.email).toBeTruthy()
    })
  }
  const scams = [
    "Hi Maya, we'd love 2 videos for $3,000. We'll send a check for $3,500 - deposit it, keep your fee and wire the difference to our photographer.",
    'Hello, we want 3 videos, fee $2,000, usage 90 days. To get started, verify your account at http://brand-collabs.example/login and pay the $50 registration.',
    'Congratulations Maya! You have been selected as our ambassador: 4 videos, $5,000 weekly. Message us on Telegram to receive the gift card payment.',
  ]
  for (const [i, text] of scams.entries()) {
    it(`a scam dressed as an offer (${i + 1}) is still never answered`, () => {
      const t = say(newDeal('r52s' + i), text)
      expect(t.email).toBeFalsy()
    })
  }
})

describe('round fifty-three: a one-person brand, shop listings, and a bare duration after a rights offer', () => {
  it('answers "do you do sponsored TikToks? what does one cost?" with the rates and no task for the creator', () => {
    const t = say(newDeal('r53a'), 'Hi! Do you do sponsored TikToks? What does one cost?\n\nTess')
    expect(t.email).toBeTruthy()
    expect(t.escalations).toHaveLength(0)
    expect(t.email).not.toMatch(/need to check on your question/)
  })
  it('takes an individual with no company as legal name and signer', () => {
    for (const text of [
      "It's just me, no company really. Tess Okafor, tess@kilnandclay.example",
      "I'm a sole trader so it's just my name: Tess Okafor. Email tess@kilnandclay.example",
      "There's no legal entity, please make it out to me personally - Tess Okafor (tess@kilnandclay.example)",
    ]) {
      const t = say(say(confirming().deal, 'Yes, confirmed.').deal, text)
      expect(t.deal.details.legalName, text).toBe('Tess Okafor')
      expect(t.deal.details.signerName, text).toBe('Tess Okafor')
      expect(t.deal.details.signerEmail, text).toBe('tess@kilnandclay.example')
    }
  })
  it('does not take a sign-off or a company still being registered as the legal name', () => {
    for (const text of ["No company yet, we're still registering. I'll get back to you.\n\nBest Regards,\nTess Okafor", "No company, it's just me.\n\nThanks,\nTess Okafor"]) {
      const t = say(say(confirming().deal, 'Yes, confirmed.').deal, text)
      expect(t.deal.details.legalName, text).toBeFalsy()
    }
  })
  it('answers use on a shop listing or newsletter from the usage-rights terms', () => {
    for (const q of ['Can I use the video on my Etsy listing?', 'Can we use the clip in our email newsletter?', 'Are we allowed to use the video on our Amazon listing?']) {
      const t = say(confirming().deal, q)
      expect(t.email, q).toMatch(/needs usage rights/)
      expect(t.escalations, q).toHaveLength(0)
    }
  })
  it('binds a bare duration to the right the last reply offered to price', () => {
    const asked = say(confirming().deal, 'Can I use the video on my Etsy listing?')
    expect(asked.deal.rightAsked).toBe('usageRightsDays')
    const t = say(asked.deal, 'How much to add that for 3 months?')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(90)
    expect(t.decision.options[0]!.terms.totalFee).toBeGreaterThanOrEqual(900)
    const ad = say(confirming().deal, 'Can we use the video in an ad?')
    expect(ad.deal.rightAsked).toBe('sparkAdsDays')
    expect(say(ad.deal, '60 days').decision.options[0]!.terms.sparkAdsDays).toBe(60)
  })
  it('does not bind payment days or a later message to that right', () => {
    const asked = say(confirming().deal, 'Can we put the video on our website?')
    const pay = say(asked.deal, "We'd pay within 30 days. Is that ok?")
    expect(pay.decision.options[0]?.terms.usageRightsDays ?? null).toBeFalsy()
    expect(pay.deal.rightAsked ?? null).toBeNull()
    const later = say(pay.deal, '90 days')
    expect(later.decision.options[0]?.terms.usageRightsDays ?? null).toBeFalsy()
  })
  it('prices the right as a change when the duration comes after agreement', () => {
    const asked = say(agreed().deal, 'Can we put the video on our website?')
    const t = say(asked.deal, '6 months please')
    expect(t.decision.options[0]!.terms.usageRightsDays).toBe(180)
    expect(t.deal.agreed!.terms.usageRightsDays ?? null).toBeFalsy()
  })
})

describe('round fifty-four: an agency thread of 19 emails', () => {
  const offer = 'Hi Maya, Jo at Kettle Co. We would like 2 TikTok videos with 30 days usage rights and 30 days of spark ads. What is your rate?'
  it('never takes turning down one part of the offer as turning down the deal', () => {
    for (const [text, key] of [
      ['We will pass on the usage rights, just the videos please.', 'usageRightsDays'],
      ["We'll pass on the spark ads but keep the usage.", 'sparkAdsDays'],
      ['Client declined the usage rights.', 'usageRightsDays'],
      ['The spark ads are a no from us.', 'sparkAdsDays'],
      ["We're going to hold off on spark ads for now.", 'sparkAdsDays'],
      ["We can't afford the usage rights.", 'usageRightsDays'],
    ] as const) {
      const t = say(say(newDeal('r54a'), offer).deal, text)
      expect(t.deal.status, text).toBe('open')
      expect(t.decision.action, text).toBe('COUNTER')
      expect(t.decision.options[0]!.terms[key], text).toBe(0)
      expect(t.decision.options[0]!.terms.videos, text).toBe(2)
    }
    const gone = say(say(newDeal('r54b'), offer).deal, "We'll pass, thanks.")
    expect(gone.deal.status).toBe('lost')
  })
  it('does not cancel an agreed deal when the brand passes on a quoted extra', () => {
    const quoted = say(agreed().deal, 'Also they would like you to not post for other tea brands for 2 weeks after. Is that a problem?')
    expect(quoted.email).toMatch(/For reference only/)
    expect(quoted.email).toMatch(/category exclusivity for 14 days/)
    expect(quoted.escalations).toHaveLength(0)
    for (const text of ["Thanks. We'll pass on the exclusivity.", "ok skip the exclusivity then, they don't want to pay for it."]) {
      const t = say(quoted.deal, text)
      expect(t.deal.status, text).toBe('agreed')
      expect(t.email, text).toMatch(/nothing changes/)
      expect(t.deal.agreed!.terms.exclusivityDays, text).toBe(0)
    }
  })
  it('prices a right the brand says it needs after agreement, for reference, and keeps the agreement', () => {
    for (const text of ['We need 30 days exclusivity in the tea category.', 'The client would also like 60 days of usage rights.', 'Can you agree not to work with competitors for 30 days?']) {
      const t = say(agreed().deal, text)
      expect(t.email, text).toMatch(/For reference only/)
      expect(t.deal.agreed!.terms.totalFee, text).toBe(900)
      expect(t.escalations, text).toHaveLength(0)
    }
    expect(say(agreed().deal, 'As agreed we need the 30 days exclusivity.').email).not.toMatch(/For reference only/)
  })
  it('reads a signer introduced with a title after "their"', () => {
    const t = say(say(confirming().deal, 'Yes, confirmed.').deal, 'Legal entity is Brisk Hydration Inc. Signer is their CMO Dana Whitfield, dana.whitfield@briskhydration.example. Please cc me on everything.')
    expect(t.deal.details).toMatchObject({ legalName: 'Brisk Hydration Inc.', signerName: 'Dana Whitfield', signerEmail: 'dana.whitfield@briskhydration.example' })
  })
  it('greets the colleague who is covering', () => {
    const t = say(agreed().deal, 'Hi Maya, Marcus here covering for Dana. Has the product arrived? Tracking shows delivered.')
    expect(t.deal.contactName).toBe('Marcus')
    expect(t.email).toMatch(/^Hi Marcus,/)
  })
  it('passes a requested posting day and hour to the creator', () => {
    const t = say(agreed().deal, 'Looks good, approved. Please post Thursday 6pm EST.')
    expect(t.deal.details.postDate).toBe('Thursday 6pm EST')
    expect(t.escalations.join(' ')).toMatch(/Thursday 6pm EST/)
    expect(t.email).toMatch(/Noted on the timing/)
    expect(t.email).not.toMatch(/go live as agreed/)
    const q = say(agreed().deal, 'Approved! Can you post it on Friday morning?')
    expect(q.escalations).toHaveLength(1)
  })
  it('answers a later-season campaign asked about alongside a payment notice', () => {
    const t = say(agreed().deal, 'Payment went out today. Thanks Maya - client is thrilled. Would you be up for a Q2 campaign, maybe 4 videos?')
    expect(t.email).toMatch(/glad to look at more work together/)
    expect(t.escalations.join(' ')).toMatch(/further work/)
    expect(t.deal.agreed!.terms.videos).toBe(1)
  })
  it('explains Spark Ads against usage rights without a task', () => {
    const t = say(confirming().deal, "What's the difference between spark ads and usage rights anyway? Client keeps mixing them up.")
    expect(t.email).toMatch(/Usage rights let you repost/)
    expect(t.escalations).toHaveLength(0)
  })
})
