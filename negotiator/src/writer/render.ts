/** Turns a decision into the email. Every number in the body comes from the decision, formatted here once. */
import type { Creator } from '../domain/creator.ts'
import type { Deal, Option } from '../domain/deal.ts'
import { TERM_LABEL, days, money, plural, type FullTerms } from '../domain/terms.ts'
import type { Decision, Note } from '../engine/engine.ts'
import type { Details, Unresolved } from '../reader/types.ts'
import { statusText, topicLabel, type Answer } from './answers.ts'

export function describeTerms(t: FullTerms, includedRevisions: number): string[] {
  const parts: string[] = []
  if (t.videos) parts.push(plural(t.videos, 'video'))
  if (t.liveStreams) parts.push(plural(t.liveStreams, 'live stream'))
  if (t.usageRightsDays) parts.push(`usage rights ${t.usageRightsDays >= 36500 ? 'in perpetuity' : 'for ' + days(t.usageRightsDays)}`)
  if (t.sparkAdsDays) parts.push(`Spark Ads access for ${days(t.sparkAdsDays)}`)
  if (t.exclusivityDays) parts.push(`category exclusivity for ${days(t.exclusivityDays)}`)
  void includedRevisions // revisions are stated once, on the payment line
  const pay: string[] = [money(t.totalFee)]
  if (t.commissionPct) pay.push(`${t.commissionPct}% commission`)
  if (t.productValue) pay.push(`product worth ${money(t.productValue)}`)
  return [parts.join(', '), pay.join(' plus ')]
}

function optionLine(o: Option, creator: Creator, withLabel: boolean, withPosting = false): string {
  const [what, pay] = describeTerms(o.terms, creator.policy.rateCard.includedRevisions)
  return `${withLabel ? `Option ${o.label}: ` : ''}${what}${withPosting ? `, posted within ${days(o.terms.turnaroundDays)} of receiving the product` : ''}: ${pay}`
}
/** Options that differ in turnaround say so each on its own line, and the shared line leaves posting out. */
const postingDiffers = (opts: Option[]) => opts.length > 1 && new Set(opts.map(o => o.terms.turnaroundDays)).size > 1

let SPREAD: number | undefined
let DATES: string[] | undefined
let WHAT_IF = ''
/** True when the reply is written as the creator, in the first person. */
let ME = true
const v = (representative: string, mine: string) => ME ? mine : representative
const listed = (xs: string[]) => xs.length === 1 ? xs[0]! : xs.slice(0, -1).join(', ') + ' and ' + xs.at(-1)
function paymentLine(t: FullTerms, creator: Creator, noPosting = false): string {
  const upfront = t.upfrontPct >= 100 ? 'Payment in full upfront' : t.upfrontPct <= 0 ? `Payment net ${t.netDays} after posting` : `${t.upfrontPct}% upfront, balance net ${t.netDays}`
  const rev = `${plural(t.revisions, 'round')} of revisions included${t.videos >= 2 ? ' per video' : ''}`
  if (noPosting) return `${upfront}. ${rev}.`
  if (DATES?.length) return `${upfront}. Posting on ${listed(DATES)}, as you asked, provided the product arrives at least ${days(t.turnaroundDays)} before ${DATES.length === 1 ? 'then' : 'the first date'}. ${rev}.`
  if (SPREAD && t.videos >= 2) return `${upfront}. Posting: the first video within ${days(t.turnaroundDays)} of receiving the product and the rest spread out as you asked, the last within ${days(SPREAD)}. ${rev}.`
  return `${upfront}. Posting within ${days(t.turnaroundDays)} of receiving the product. ${rev}.`
}

function clarifyLine(u: Unresolved): string {
  const [a, b] = u.candidates
  switch (u.key) {
    case 'feeBasis':
      return `is the ${money(a!)} per video (${money(b!)} in total) or ${money(a!)} for everything?`
    case 'totalFee':
      if (u.kind === 'range' && a !== undefined && b !== undefined) return `is the ${money(a)} to ${money(b)} per video or for the whole package?`
      if (u.candidates.length > 1) return `I see more than one figure (${u.candidates.map(money).join(', ')}). Which is the total fee you are offering?`
      if (u.stray && a !== undefined) return `is ${money(a)} the total fee you are proposing?`
      return 'what total fee do you have in mind for the full set of deliverables?'
    case 'videos':
      if (u.kind === 'range' && u.candidates.length === 2) return u.candidates[1]! - u.candidates[0]! === 1 ? `how many videos exactly: ${u.candidates.join(' or ')}?` : `how many videos exactly, between ${u.candidates[0]} and ${u.candidates[1]}?`
      return u.candidates.length > 1 ? `how many videos exactly: ${u.candidates.join(' or ')}?` : 'how many videos do you need in total?'
    case 'liveStreams':
      return 'how many live streams do you need?'
    case 'option':
      return 'which option would you like to go with?'
    case 'usageRightsDays':
    case 'sparkAdsDays':
    case 'exclusivityDays':
      return u.candidates.length > 1
        ? `for ${TERM_LABEL[u.key]}, did you mean ${u.candidates.map(days).join(' or ')}?`
        : `how long would you need ${TERM_LABEL[u.key]} for?`
    case 'commissionPct':
      return `which commission rate applies: ${u.candidates.map(c => c + '%').join(' or ')}?`
    default:
      return `could you confirm the ${TERM_LABEL[u.key]}?`
  }
}

/** Fixed wording for everything that is not a number. `who` is the creator's handle, used only by a representative. */
function noteLine(note: Note, who: string, pay?: Decision['money'], live = false): string {
  switch (note) {
    case 'no_record': return 'I do not have a record of terms being agreed outside this thread. I settle everything in writing here, so that we both work from the same record.'
    case 'call': return 'I keep everything in writing so that nothing gets lost between us, so email is the best way to reach me. Happy to answer anything here.'
    case 'attachment': return 'I am not able to open attachments or links from this inbox. Could you paste the key points into your reply: the deliverables, the fee, and any usage rights, Spark Ads access or exclusivity you need?'
    case 'chase': return 'Thanks for following up.'
    case 'nudge': return 'Thanks for the note.'
    case 'extension_go': return 'Thank you, noted. I will confirm the extension and send a short addendum for it; nothing changes until that is signed.'
    case 'leaving': return 'Thank you for letting me know, and all the best with what comes next. Whoever picks this up can reply on this thread and I will carry on from here.'
    case 'handoff': return 'Thanks for the introduction, and good to meet the new point of contact.'
    case 'balance': return pay ? `On the money: the fee is ${money(pay.fee)}; ${pay.paid > 0 ? `${money(pay.paid)} has been reported paid, which leaves ${money(pay.due)}` : `nothing has been reported paid yet, so ${money(pay.due)} is still to come`}.` : 'Nothing has changed on the payments since my last note.'
    case 'english': return 'Thanks for your message. I work in English, so could you send the key points in English? I do not want to misread anything.'
    case 'cancelled': return `Understood, and thank you for letting me know.${v(` I have passed this on to ${who}.`, '')} If any work has already been delivered I will follow up on that separately.`
    case 'restate': return 'So that we stay on the same page, these are the terms we agreed:'
    case 'change_unclear': return 'Could you spell out exactly which of the agreed terms you would like to change, and to what? I will then confirm what is possible.'
    case 'date_check': return v(`Noted on the timing. I am confirming the date with ${who} and will come back to you.`, 'Noted on the timing. Let me check the date against my schedule and I will come back to you.')
    case 'checking': return v(`I am checking this with ${who} and will come back to you shortly.`, 'Let me check on this and I will come back to you shortly.')
    case 'part_paid': return pay
      ? `Thanks for the payment update. By my count that brings what has been sent to ${money(pay.paid)} of the ${money(pay.fee)} fee, which leaves ${money(pay.due)}.${pay.paid < pay.dep - 1 ? ` Of the upfront payment of ${money(pay.dep)}, ${money(pay.dep - pay.paid)} is still to come.` : ''} I will confirm each payment once it has landed.`
      : 'Thanks for the payment update. I will confirm once it has landed.'
    case 'deposit_due': return pay
      ? `A quick note on payment: with the agreement signed, the upfront payment of ${money(pay.dep)} is now due. Let me know once it has been sent and I will confirm when it lands.`
      : 'A quick note on payment: with the agreement signed, the upfront payment is now due. Let me know once it has been sent.'
    case 'not_approved': return 'You are right, and I have corrected the record: no content is marked as approved.'
    case 'wait_approval': return 'Understood, the content is not approved yet. If there is anything you would like changed, send it over and I will get it revised.'
    case 'wait_payment': return 'Thanks for letting me know the payment has not gone out yet. Let me know once it has been sent.'
    case 'wait_brief': return 'No problem, send the brief over when it is ready and I will get started from there.'
    case 'wait_contract': return 'Understood, the agreement is not signed on your side yet. Send the signed copy over when it is done.'
    case 'wait_product': return 'Understood, the product has not gone out yet. Send the tracking details when it does.'
    case 'not_shipped': return 'Understood, I have noted that the product has not gone out yet. Send the tracking details when it does.'
    case 'payment_terms': return `On payment, the schedule stays as we agreed it, including the upfront part. ${v(`I have put your request to ${who}`, 'I have noted your request')}, and unless I confirm a change in writing the agreed payment terms apply.`
    case 'terms_stand': return 'Those are not quite the figures we agreed. The terms both sides confirmed earlier in this thread, and the ones the agreement is drawn up on, are:'
    case 'cancel_check': return 'Sorry to hear things are tight. Nothing is cancelled: the deal stays exactly as agreed unless you tell me you are cancelling. If there is something that would make it easier, such as timing, tell me and I will see what can be done.'
    case 'reinstated': return `Good to hear, and understood: nothing is cancelled and the deal is on, on the terms we agreed.${v(` I have let ${who} know.`, '')}`
    case 'next_enquiry': return `On a further campaign: yes, I would be glad to look at it${v(`, and I have let ${who} know it may be coming`, '')}. The fee depends on the final scope, so send me the deliverables and dates once it is approved on your side and I will quote it then. Nothing is booked or agreed until we have both confirmed terms.`
    case 'nothing_booked': return 'Understood, and apologies for running ahead. Nothing new is agreed and no agreement will go out for it. When you want to pick the idea up again, just write to me here.'
    case 'yes_check': return 'Thanks. Just so I do not assume: is that a yes to the terms in my last email? A one-word yes is all I need, and I will get the agreement ready.'
    case 'resumed': return 'Good to hear the campaign is back on. We carry on from where we left off, and the terms we agreed are unchanged.'
    case 'paused': return `Understood: on hold, not cancelled. ${v(`I have let ${who} know not to start anything`, 'I will not start anything')} until you confirm the campaign is back on, and nothing in our agreement changes in the meantime.`
    case 'limit_stands': return ''
    case 'what_if': return `For reference only, and without changing anything we have agreed, that would be:\n${WHAT_IF}\nNothing changes unless you ask me to change it.`
    case 'fallback_kept': return 'Your fallback option stays open exactly as I quoted it: if the other one does not work for you at this price, say the word and we go with that.'
    case 'fee_stands': return `On the deduction: the fee we agreed${pay ? ` is ${money(pay.fee)} and it` : ''} stays as it is, so the balance is due as agreed. ${v(`I have passed your point to ${who}, who will come back to you on it.`, 'I have heard your point, and I will come back to you on it separately.')}`
    case 'refund_ask': return v(`I understand, and I am sorry it has come to this. I have passed your request for a refund to ${who}, who will come back to you on it directly.`, 'I understand, and I am sorry it has come to this. A refund is not something I can settle in a quick reply, so let me look at exactly where things stand and I will come back to you on it directly.')
    case 'pay_stands': return `On payment terms: I would like to keep to what we agreed${pay ? `, with the balance due net ${pay.netDays} from invoice` : ''}. I have noted your request, and if anything can be done on it I will come back to you.`
    case 'pay_noted': return 'Thank you for confirming, that is noted on the payment.'
    case 'no_change': return 'Understood: nothing changes, and the terms we agreed stay exactly as they are. No new agreement is needed.'
    case 'original_stands': return 'Understood. In that case the terms we originally agreed stay in place:'
    case 'contract_received': return `Thanks for sending the agreement. ${v(`${who} will review and sign, and I`, 'I will review and sign it, and')} will let you know if anything needs changing.`
    case 'contract_signed': return `Thanks for the signed copy, that is everything ${v('we', 'I')} need on the paperwork.`
    case 'shipped': return 'Thanks for sending the product. I will confirm once it has arrived.'
    case 'paid': return 'Thanks for the payment update. I will confirm once it has landed.'
    case 'brief': return v(`Thanks for the brief, I have passed it on to ${who}.`, 'Thanks for the brief, I have it.')
    case 'revision': return v('Thanks for the feedback. I have passed the changes on and a revised cut will follow.', 'Thanks for the feedback. I have noted the changes and a revised cut will follow.')
    case 'revision_extra': return `Thanks for the feedback. That goes beyond the revision rounds in our agreement, so ${v(`I am checking with ${who} how best to handle it and`, 'let me look at how best to handle it and I')} will come back to you.`
    case 'approved': return live ? 'Great, glad you are happy with it, and thanks for confirming it is live.' : 'Great, glad you are happy with it. It will go live as agreed.'
    case 'status': return v(`Thanks for checking in. I am getting an exact update from ${who} and will come back to you with timing.`, 'Thanks for checking in. Let me pull together an exact update and I will come back to you with timing.')
    case 'details_thanks': return 'Thanks for the details, noted.'
    case 'details_done': return 'Thanks for the details, that is everything I need for the agreement. It will come to the signer by email for signature.'
    case 'net_stands': return 'One note on timing: our agreement has the balance due on the payment terms we both confirmed, so I have kept the invoice on those rather than a longer cycle. If that is a problem on your side, tell me and I will ' + v('raise it with ' + who, 'see what can be done') + '.'
    case 'signed_unseen': return `Thanks for letting me know it is signed. I will confirm once the signed copy ${v(`is with ${who}`, 'has reached me')}.`
    case 'approved_part': return 'Great, glad that one is approved; I have marked it as such. The rest stay open until you have approved them too.'
    case 'good_news': return `That is great to hear, thank you for sharing it.${v(` I will make sure ${who} sees it.`, '')}`
    case 'reminder': return 'Just checking in on this, in case my last note got buried.'
    case 'deposit': return 'Thanks for sending the upfront payment. I will confirm once it has landed; the balance follows on the agreed terms.'
    case 'amend_firm': return 'On the change you asked about, the price below is the best I can do for it. If you would rather leave things as they are, just say so and the terms we originally agreed stay in place.'
    case 'final_stands': return 'Thank you for coming back to me. I have gone as far as I can on this one, so the terms below are where I have to stay. They remain open if you would like to go ahead.'
    case 'parked': return 'Understood, and apologies for running ahead. Nothing new is agreed and no agreement will go out for it. When you want to pick the idea up again, just write to me here.'
    case 'not_agreed': return 'Apologies, I read your last note as a yes. Nothing is agreed until you confirm, and no agreement will go out before then. For when you are ready, the offer on the table is:'
    case 'passed_on': return v(`Thanks for this. I have passed it on to ${who} and will come back to you.`, 'Thanks for this. Let me look into it and I will come back to you.')
    case 'agreed_ack': return 'Yes, we are agreed on the terms above in this thread, thank you. The agreement for signature is the next step.'
    case 'refinal': return 'Thanks for coming back to me. For that package, this is the best I can do:'
    case 'contract_differs': return `Thanks for sending the agreement. Before it can be signed I need to flag that it goes beyond what we agreed, so I am ${v(`checking it with ${who}`, 'checking it on my side')} and will come back to you.`
    case 'misaddressed': return 'This one looks as if it was meant for someone else, so I have not acted on anything in it. If it was for me, just let me know.'
    case 'product_problem': return `Sorry to hear about the parcel. ${v(`I have asked ${who} to check it and`, 'Let me check on it and I')} will come back to you on what is needed and on timing.`
    case 'flat_fee': return `One thing to be clear on first: ${v(`${who} works`, 'I work')} for a fixed fee per video, not for pay per view or per result. A bonus for performance on top of the fee is welcome.`
    case 'part_product': return `One thing to be clear on first: the fee is paid in money. ${v(`${who} is glad to receive the product for the content`, 'I am glad to receive the product for the content')}, but it does not count toward the fee.`
    case 'price_ask': return 'Understood that the price is more than you had in mind. Tell me the budget you are working with and I will see what I can fit to it.'
    case 'usd_only': return 'One thing to check before we go ahead: my prices are in US dollars, so the figure in my offer is USD. If that works for you, reply to confirm.'
    case 'condition': return 'Thanks, we are close. One thing first: the price covers exactly what is listed here, so anything on top of it is not included. If you are happy to go ahead on that basis, reply to confirm.'
    case 'frustrated': return 'I am sorry for the frustration, and I do want to make this work.'
    case 'no_worries': return 'No problem at all, and thank you for the note.'
    case 'pending': return ''
    case 'delivered': return 'Thanks, noted that the parcel has been delivered.'
    case 'payment_check': return `Thanks for the payment update. The amount does not match what I have for this stage of the agreement, so I am ${v(`checking it with ${who}`, 'checking it on my side')} and will come back to you.`
    case 'option_noted': return 'Noted which option you are leaning to; I have kept that one on the table, and nothing is fixed until you confirm.'
    case 'not_yet_agreed': return 'One thing first: we have not settled the terms yet, so nothing is agreed or booked on my side. I will look into what you mention and come back to you on it.'
    case 'again_later': return 'On working together again: yes, I would be glad to. When you know what you have in mind, send me the deliverables and timing and I will put a quote together. Nothing is booked until we have both confirmed terms.'
    case 'next_campaign': return `Thank you, I would be glad to look at more work together. Let us get this campaign finished first, and ${v(`I am raising the next one with ${who} so that it`, 'then the next one')} can be planned properly.`
    case 'farewell': return 'Thank you, it has been a pleasure working together. Whenever you would like to plan the next one, just reply here.'
    case 'misquote': return 'One correction first: the figure you quote back is not the one in my last offer. The numbers below are the current ones.'
    case 'what_change': return 'Understood, this does not work for you as it stands. Tell me what you would need to change, or the budget you are working with, and I will see what I can fit to it.'
    case 'equity_only': return `Thank you for the offer. ${v(`${who} works for a fee rather than equity`, 'I work for a fee rather than equity')}, so here is what a paid video looks like:`
    case 'no_equity': return v(`On equity: ${who} works for a fee rather than equity, so the figures here are cash only.`, 'On equity: I work for a fee rather than equity, so the figures here are cash only.')
    case 'product_only': return `Thank you for the offer of product. ${v(`${who} does not take on product-only collaborations`, 'I do not take on product-only collaborations')}, so here is what a paid video looks like:`
    case 'our_price': return 'My quote for this package still stands, so I have kept the fee at that figure.'
    case 'signed': return `Thanks for signing, that is everything ${v('we', 'I')} need on the paperwork.`
  }
}

const DETAIL_LABEL: Record<keyof Details, string> = {
  legalName: 'the company\'s legal name for the agreement',
  signerName: 'the name of the person signing on your side',
  signerEmail: 'the email address of the person signing',
  billingEmail: 'the email address invoices should go to',
  trackingNumber: 'the tracking number',
  postDate: 'the date you would like the content live'
}

function askLine(asks: (keyof Details)[], self = false): string {
  return `To prepare the agreement, could you send me ${asks.map(k => self && k === 'signerName' ? 'your full name, as it should appear on the agreement' : self && k === 'signerEmail' ? 'the email address the agreement should go to' : DETAIL_LABEL[k]).join('; ')}?`
}

/** The same first sentence two replies running reads like a machine: the second time it is said another way. */
const OTHER_WAY: Record<string, string> = {
  'Thanks for the feedback.': 'Understood on the feedback.',
  'Thanks for the payment update.': 'Thank you for letting me know about the payment.',
  'Thanks for checking in.': 'Good to hear from you.',
  'Thanks for following up.': 'I appreciate the follow-up.',
  'Thanks for this.': 'Thank you for the note.',
  'Thanks for the details, noted.': 'Got the details, thank you.',
  'Thanks for the note.': 'Good to hear from you.',
  'Thanks for sending the agreement.': 'The agreement has arrived, thank you.',
  'Thanks for the details.': 'Thank you for laying that out.',
  'Thanks for coming back to me.': 'Thank you for the reply.',
  'Thanks for your message.': 'Thank you for writing.',
  'Here is where things stand.': 'This is where we are at the moment.',
  'That is great to hear, thank you for sharing it.': 'Wonderful news, thank you for telling me.'
}

export function varyOpening(email: string, last: string | null): { email: string, opening: string | null } {
  const lines = email.split('\n')
  const at = lines.findIndex((l, i) => i > 0 && l.trim() !== '')
  if (at < 0) return { email, opening: null }
  const first = /^.*?[.!?:](?=\s|$)/.exec(lines[at]!)?.[0] ?? lines[at]!
  if (first !== last || !OTHER_WAY[first]) return { email, opening: first }
  lines[at] = OTHER_WAY[first] + lines[at]!.slice(first.length)
  return { email: lines.join('\n'), opening: OTHER_WAY[first]! }
}

function pick<T>(xs: T[], seed: string): T {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return xs[h % xs.length]!
}

export function render(decision: Decision, deal: Deal, creator: Creator, answers: Answer[]): string | null {
  if (decision.action === 'IGNORE' || decision.action === 'WAIT' || (decision.action === 'HOLD' && !decision.notes.length)) return null
  const seed = deal.id + deal.round + decision.action
  ME = creator.voice !== 'representative'
  const who = creator.handle
  const noteBlock = (skip: Note[] = []) => { const ls = decision.notes.filter(n => !skip.includes(n)).map(n => (n === 'status' && (decision.money || decision.heard?.annoyed) && !answers.some(x => !!x.text && (x.text.startsWith('Here is where things stand') || x.text.startsWith('Everything on this deal is done'))) ? statusText(deal, creator) : null) ?? noteLine(n, who, decision.money, !!decision.heard?.live)).map(l => decision.notes.includes('date_check') && l === 'Great, glad you are happy with it. It will go live as agreed.' ? 'Great, glad you are happy with it.' : l).filter((l, i, all) => !(l.startsWith('Thanks for checking in') && answers.some(x => !!x.text && (x.text.startsWith('Here is where things stand') || x.text.startsWith('Everything on this deal is done')))) && all.indexOf(l) === i); for (const l of [...ls.filter(l => !l.endsWith(':')), ...ls.filter(l => l.endsWith(':'))]) lines.push(l, '') }
  const lines: string[] = [`Hi${deal.contactName ? ' ' + deal.contactName : ''},`, '']
  const ownLanguage: Record<string, string> = {
    de: 'Auf Deutsch: Ich arbeite auf Englisch. K\u00f6nnten Sie mir die wichtigsten Punkte bitte auf Englisch schicken? So gehe ich sicher, dass ich nichts falsch verstehe.',
    es: 'En espa\u00f1ol: trabajo en ingl\u00e9s. \u00bfPodr\u00eda enviarme los puntos principales en ingl\u00e9s? As\u00ed me aseguro de no entender nada mal.',
    fr: 'En fran\u00e7ais : je travaille en anglais. Pourriez-vous m\u2019envoyer les points essentiels en anglais ? Je veux \u00eatre s\u00fbr de ne rien mal comprendre.',
    it: 'In italiano: lavoro in inglese. Potrebbe inviarmi i punti principali in inglese? Cos\u00ec sono sicuro di non fraintendere nulla.',
    pt: 'Em portugu\u00eas: trabalho em ingl\u00eas. Poderia enviar-me os pontos principais em ingl\u00eas? Assim garanto que n\u00e3o entendo nada mal.',
    nl: 'In het Nederlands: ik werk in het Engels. Kunt u mij de belangrijkste punten in het Engels sturen? Zo weet ik zeker dat ik niets verkeerd begrijp.'
  }
  if (decision.heard?.annoyed === 'repeat') lines.push('I am sorry you had to say this more than once: that is on my side, not yours.', '')
  else if (decision.heard?.annoyed === 'correction' && !decision.notes.includes('terms_stand') && !['DECLINE', 'ESCALATE'].includes(decision.action)) lines.push('Thank you for setting that straight, and my apologies for the mix-up.', '')
  if (decision.heard?.annoyed && deal.agreed && decision.reasons.includes('the brand corrected or repeated something')) lines.push('So that we are reading from the same page, the terms I have on record are: ' + optionLine(deal.agreed, creator, false), '')

  // one answer can cover several questions; it is said once
  // the note already asks for their budget: the stock answer on price would say it a second time
  const answered = answers.filter(a => a.text).filter(a => !(decision.notes.includes('price_ask') && a.text!.startsWith('On price: the quote here is for exactly this package'))).filter((a, i, xs) => xs.findIndex(b => b.text === a.text) === i)
  const pending = answers.filter(a => a.text === null)
  const answerBlock = () => {
    for (const a of answered) lines.push(a.text!, '')
    const topics = [...new Set(pending.map(p => topicLabel(p.question.category)))]
    const named = topics.filter(t => t !== topicLabel('other'))
    const quotable = [...new Set(pending.map(p => p.question.text.trim().replace(/\s+/g, ' ')))].filter(t => !/\d/.test(t) && t.length <= 140 && !/https?:|@/.test(t))
    const distinct = new Set(pending.map(p => p.question.text.trim().replace(/\s+/g, ' '))).size
    if (pending.length >= 2 && quotable.length >= 2 && quotable.length >= distinct - 2) {
      lines.push(v(`These I am checking with ${who}, and I will follow up on them separately:`, 'These I need to check, and I will follow up on them separately:'))
      for (const t of quotable) lines.push('- ' + t)
      if (quotable.length < distinct) lines.push(`- and your other ${distinct - quotable.length > 1 ? 'questions' : 'question'}`)
      lines.push('')
    } else if (pending.length) lines.push(named.length
      ? `${v("I'm confirming", 'I need to confirm')} ${named.join(' and ')}${named.length < topics.length ? ' and your other question' : ''}${v(` with ${who}`, '')} and will follow up on that separately.`
      : `${v("I'm checking", 'I need to check on')} your ${pending.length > 1 ? 'questions' : 'question'}${v(` with ${who}`, '')} and will follow up on that separately.`, '')
  }

  SPREAD = decision.heard?.spread
  DATES = decision.heard?.dates
  WHAT_IF = decision.whatIf ? optionLine(decision.whatIf, creator, false) : ''
  const currencyLine = () => { if (decision.heard?.spreadNew) lines.push('I have set the posting schedule the way you asked: it is in the terms below.', ''); if (decision.heard?.spreadOver) lines.push(`On the schedule: posting spread over about ${Math.round(decision.heard.spreadOver / 30)} months is longer than I normally commit to, so these terms do not include it yet. I will confirm separately whether that schedule works.`, ''); if (decision.heard?.datesNew && decision.options.length) lines.push('The posting dates you asked for are now in the terms.', ''); if (decision.heard?.fx && decision.heard.currency) lines.push(`A note on currency: ${decision.heard.fx.amount.toLocaleString('en-US')} ${decision.heard.currency} comes to roughly ${money(decision.heard.fx.usd)} at the rate I have on file, and all of my figures are in US dollars.`, ''); else if (decision.heard?.currency) lines.push(`A note on currency: you mentioned ${decision.heard.currency}, and all of my figures are in US dollars.${decision.heard.currency === 'another currency' ? ' If you have a budget in mind, send it to me in US dollars and I will work to it.' : ''}`, '') }

  switch (decision.action) {
    case 'INFO': {
      lines.push(pick(['Thanks for reaching out, this sounds like a good fit.', 'Thanks for getting in touch, happy to look at this.', v('Thanks for thinking of us for this.', 'Thanks for thinking of me for this.')], seed), '')
      noteBlock(['chase', 'nudge'])
      answerBlock()
      const q = decision.rateQuote!
      lines.push(`For reference, a single video starts at ${money(q.perVideo)} and a live stream at ${money(q.perLive)}; usage rights, Spark Ads access and exclusivity are priced on top by duration.`, '')
      lines.push('To put an exact quote together, could you tell me how many videos (and any live streams) you have in mind, and whether you need usage rights, Spark Ads access or exclusivity?')
      break
    }
    case 'CLARIFY': {
      lines.push(pick(['Thanks for this. Before I put numbers together, I want to be sure I have it right:', 'Thanks, nearly there. One thing to pin down first:', 'Thanks for the details. A quick check so I quote the right thing:'], seed), '')
      for (const u of decision.clarify) lines.push('- ' + clarifyLine(u).replace(/^./, c => c.toUpperCase()))
      lines.push('')
      currencyLine()
      answerBlock()
      break
    }
    case 'COUNTER': {
      const opts = decision.options
      const opening = deal.round <= 1
      noteBlock()
      if (!decision.notes.includes('refinal') && !decision.notes.includes('product_only') && !decision.notes.includes('equity_only')) lines.push(decision.suggested
        ? (opts.length > 1 ? 'To make this concrete, here are two ways I would suggest doing it:' : 'To make this concrete, here is what I would suggest:')
        : decision.amendment
        ? 'Thanks for flagging the change. Keeping everything else as we agreed, this is what I can do:'
        : decision.unchanged
        ? (opts.length > 1 ? 'Thanks for coming back to me. With that taken into account, the options stay as they were:' : 'Thanks for coming back to me. With that taken into account, the offer stays as it was:')
        : decision.final
        ? 'Thanks for coming back on this. I have very little room left, so this is the best I can put forward:'
        : opening
          ? pick(['Thanks for the details. Here is what I can do:', 'Thanks for sending this over. Based on what you have outlined:', 'Appreciate the detail. Here is how I can make this work:'], seed)
          : pick(['Thanks for coming back to me. I have sharpened the numbers:', 'Understood. Here is where I can get to:', 'Thanks. I have looked at this again and can do the following:'], seed), '')
      for (const o of opts) lines.push(optionLine(o, creator, opts.length > 1, postingDiffers(opts)))
      lines.push('', paymentLine(opts[0]!.terms, creator, postingDiffers(opts)), '')
      const hybrid = opts.find(o => o.kind === 'hybrid')
      if (hybrid && opts.length > 1 && !opts.some(o => o.kind !== 'hybrid' && o.terms.commissionPct)) lines.push(`Option ${hybrid.label} swaps part of the fixed fee for a commission on the sales the content drives.`, '')
      for (const c of decision.changes) {
        lines.push(`${decision.changes.indexOf(c) > 0 && typeof decision.changes[0]!.to === "number" ? "Likewise, the" : "One note: the"} ${typeof c.from === 'number' && typeof c.to === 'number' && c.to > c.from ? 'least I can work with' : 'most I can offer'} on ${TERM_LABEL[c.key]} is ${c.key.endsWith('Days') ? days(c.to) : c.key.endsWith('Pct') ? c.to + '%' : String(c.to)}, so the above is built on that.`, '')
      }
      if (decision.heard?.budget !== undefined && !decision.amendment) {
        const b = decision.heard.budget
        const shown = decision.heard.currency && decision.heard.fx?.usd !== b ? b.toLocaleString('en-US') : money(b)
        const fits = opts.filter(o => o.terms.totalFee <= b)
        if (fits.length && fits.length < opts.length) lines.push(`On your budget of ${shown}: Option ${fits[fits.length - 1]!.label} is built to fit within it.`, '')
        else if (!fits.length) lines.push(`I know that is above the ${shown} you mentioned. If that figure is fixed, tell me and I will look at what I can fit to it.`, '')
      }
      if (decision.heard?.offer !== undefined && !decision.amendment) lines.push(`I have your ${money(decision.heard.offer)} in mind. For this scope I cannot get all the way there${opts.length > 1 ? ', which is why there is a second option' : ''}; the above is the closest I can offer right now.`, '')
      if (decision.addOn) lines.push(`That is ${money(decision.addOn.extra)} on top of the ${money(decision.addOn.agreed)} we agreed.`, '')
      currencyLine()
      answerBlock()
      lines.push(decision.suggested ? (opts.length > 1 ? 'Let me know which option works, or tell me what you would change, and I will take it from there.' : 'If that works, reply to confirm; if you had something different in mind, tell me and I will re-quote.') : opts.length > 1 ? 'Let me know which option works and I will send the agreement over.' : 'If that works, reply to confirm and I will send the agreement over.')
      break
    }
    case 'CONFIRM': {
      const o = decision.options[0]!
      const waiting = decision.notes.includes('pending')
      noteBlock(['pending'])
      lines.push(decision.amendment
        ? 'Thanks for flagging the change, that works. Here is the updated deal as I understand it:'
        : waiting ? 'Understood, take the time you need to get that approved on your side. So that you have it in one place, this is the deal as I understand it:'
        : 'Thanks, I think we are aligned. To make sure I have read everything correctly, here is what I understand the deal to be:', '')
      lines.push(optionLine(o, creator, false), paymentLine(o.terms, creator), '')
      if (decision.slip !== undefined) lines.push(`One check on the fee: my last offer was ${money(decision.slip)} and your note says ${money(o.terms.totalFee)}. I have put your figure above; if you meant ${money(decision.slip)}, say so and I will correct it.`, '')
      currencyLine()
      answerBlock()
      lines.push(waiting ? 'Once it is approved, reply to confirm and I will send the agreement over. If anything is off, tell me what to change.' : 'If that matches what you have in mind, reply to confirm and I will send the agreement over. If anything is off, tell me what to change.')
      break
    }
    case 'ACCEPT': {
      const o = decision.options[0]!
      if (decision.events.includes('amendment_agreed')) {
        lines.push('Great, the change is agreed.', '', 'The updated terms:', optionLine(o, creator, false), paymentLine(o.terms, creator), '')
        answerBlock()
        lines.push('I will send an updated agreement to reflect this.')
        break
      }
      lines.push(pick(['Great, we have a deal.', 'Perfect, happy to move ahead.', 'Wonderful, let us do it.'], seed), '', 'The agreed terms:', optionLine(o, creator, false), paymentLine(o.terms, creator), '')
      if (decision.over !== undefined) lines.push(`One note on the fee: your email says ${money(decision.over)}, and my offer was ${money(o.terms.totalFee)}. The lower figure is the one I quoted, so that is the fee in the agreement.`, '')
      currencyLine()
      if (decision.notes.includes('date_check')) lines.push(noteLine('date_check', who), '')
      answerBlock()
      if (decision.asks.length) lines.push(askLine(decision.asks, !!deal.signerSelf), '')
      lines.push('I will send the agreement for signature next. The deal is final once both sides have signed.')
      break
    }
    case 'REPLY': {
      noteBlock()
      const opts = decision.options
      const lead = opts.length > 0 && decision.notes.some(n => n === 'final_stands' || n === 'not_agreed' || n === 'amend_firm')
      // a note that ends in a colon introduces the offer: nothing goes between the two
      if (!lead) answerBlock()
      if (lead) {
        for (const o of opts) lines.push(optionLine(o, creator, opts.length > 1, postingDiffers(opts)))
        lines.push('', paymentLine(opts[0]!.terms, creator, postingDiffers(opts)), '', opts.length > 1 ? 'Let me know which option works and I will send the agreement over.' : 'If that works, reply to confirm and I will send the agreement over.', '')
        answerBlock()
      } else if (opts.length && (decision.notes.some(n => n === 'chase' || n === 'handoff' || n === 'nudge' || n === 'reminder' || n === 'frustrated' || n === 'no_worries') || answers.some(a => a.text === '' && /\b(?:total|price|cost|number|figure|damage|how much)\b/i.test(a.question.text)))) {
        // they may not have the earlier email to hand: put the numbers in front of them again
        lines.push(opts.length > 1 ? 'Here is where we stand:' : 'Here is where we stand. What I can offer is:')
        for (const o of opts) lines.push(optionLine(o, creator, opts.length > 1, postingDiffers(opts)))
        lines.push('', paymentLine(opts[0]!.terms, creator, postingDiffers(opts)), '', opts.length > 1 ? 'Let me know which option works and I will send the agreement over.' : 'If that works, reply to confirm and I will send the agreement over.')
      } else if (opts.length && !decision.notes.includes('english')) lines.push(opts.length > 1 ? 'The options I sent still stand, so let me know which one works for you.' : 'The offer I sent still stands, so let me know if it works for you.')
      break
    }
    case 'HOLD':
      noteBlock()
      break
    case 'FOLLOWUP': {
      const tail: Note[] = ['restate', 'original_stands', 'terms_stand', 'limit_stands']
      noteBlock(tail)
      answerBlock()
      for (const n of decision.notes) {
        if (!tail.includes(n)) continue
        const o = decision.options[0]!
        if (n === 'limit_stands') {
          const said = decision.changes.map(c => `the ${typeof c.from === 'number' && typeof c.to === 'number' && c.to > c.from ? 'least I can work with' : 'most I can offer'} on ${TERM_LABEL[c.key]} is ${c.key.endsWith('Days') ? days(c.to) : c.key.endsWith('Pct') ? c.to + '%' : String(c.to)}`).join(', and ')
          lines.push(`I am sorry, that is one I cannot change: ${said}. So the terms we agreed stay as they are:`, optionLine(o, creator, false), paymentLine(o.terms, creator), '')
          continue
        }
        lines.push(noteLine(n, who), optionLine(o, creator, false), paymentLine(o.terms, creator), '')
        if (n === 'restate' || n === 'terms_stand') lines.push('If you would like to change any of them, tell me exactly what and I will look at it.', '')
      }
      if (decision.asks.length) lines.push(askLine(decision.asks, !!deal.signerSelf))
      break
    }
    case 'DECLINE':
      lines.push('Thank you for the conversation. I am not able to make this one work on the terms available, so I will step back for now. If the budget or scope changes, I would be glad to pick it up again.')
      break
    case 'CLOSE':
      lines.push('Understood, and thanks for letting me know. If things change on your side, the door is open.')
      break
    case 'ESCALATE':
      lines.push('Thanks for your patience. I want to make sure we get this exactly right, so I am checking a couple of points on my side and will come back to you shortly.')
      break
  }
  if (decision.notes.includes('english') && decision.heard?.language) lines.push('', ownLanguage[decision.heard.language]!)
  lines.push('', 'Best,', creator.signoff)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}
