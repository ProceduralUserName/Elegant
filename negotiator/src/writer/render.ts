/** Turns a decision into the email. Every number in the body comes from the decision, formatted here once. */
import type { Creator } from '../domain/creator.ts'
import type { Deal, Option } from '../domain/deal.ts'
import { TERM_LABEL, days, money, plural, type FullTerms } from '../domain/terms.ts'
import type { Decision } from '../engine/engine.ts'
import type { Unresolved } from '../reader/types.ts'
import { topicLabel, type Answer } from './answers.ts'

export function describeTerms(t: FullTerms, includedRevisions: number): string[] {
  const parts: string[] = []
  if (t.videos) parts.push(plural(t.videos, 'video'))
  if (t.liveStreams) parts.push(plural(t.liveStreams, 'live stream'))
  if (t.usageRightsDays) parts.push(`usage rights ${t.usageRightsDays >= 36500 ? 'in perpetuity' : 'for ' + days(t.usageRightsDays)}`)
  if (t.sparkAdsDays) parts.push(`Spark Ads access for ${days(t.sparkAdsDays)}`)
  if (t.exclusivityDays) parts.push(`category exclusivity for ${days(t.exclusivityDays)}`)
  if (t.revisions !== includedRevisions) parts.push(plural(t.revisions, 'round') + ' of revisions')
  const pay: string[] = [money(t.totalFee)]
  if (t.commissionPct) pay.push(`${t.commissionPct}% commission`)
  if (t.productValue) pay.push(`product worth ${money(t.productValue)}`)
  return [parts.join(', '), pay.join(' plus ')]
}

function optionLine(o: Option, creator: Creator, withLabel: boolean): string {
  const [what, pay] = describeTerms(o.terms, creator.policy.rateCard.includedRevisions)
  return `${withLabel ? `Option ${o.label}: ` : ''}${what}: ${pay}`
}

function paymentLine(t: FullTerms, creator: Creator): string {
  const upfront = t.upfrontPct >= 100 ? 'Payment in full upfront' : t.upfrontPct <= 0 ? `Payment net ${t.netDays} after posting` : `${t.upfrontPct}% upfront, balance net ${t.netDays}`
  const rev = `${plural(creator.policy.rateCard.includedRevisions, 'round')} of revisions included`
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
      return 'what total fee do you have in mind for the full set of deliverables?'
    case 'videos':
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

function pick<T>(xs: T[], seed: string): T {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return xs[h % xs.length]!
}

export function render(decision: Decision, deal: Deal, creator: Creator, answers: Answer[]): string | null {
  if (decision.action === 'IGNORE' || decision.action === 'WAIT') return null
  const seed = deal.id + deal.round + decision.action
  const lines: string[] = [`Hi${deal.contactName ? ' ' + deal.contactName : ''},`, '']

  const answered = answers.filter(a => a.text)
  const pending = answers.filter(a => a.text === null)
  const answerBlock = () => {
    for (const a of answered) lines.push(a.text!, '')
    if (pending.length) lines.push(`I'm confirming ${pending.map(p => topicLabel(p.question.category)).join(' and ')} and will follow up on that separately.`, '')
  }

  switch (decision.action) {
    case 'INFO': {
      lines.push(pick(['Thanks for reaching out, this sounds like a good fit.', 'Thanks for getting in touch, happy to look at this.', 'Thanks for thinking of us for this.'], seed), '')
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
      answerBlock()
      break
    }
    case 'COUNTER': {
      const opts = decision.options
      const opening = deal.round <= 1
      lines.push(decision.final
        ? 'Thanks for coming back on this. I have gone as far as I can, so this is my best and final:'
        : opening
          ? pick(['Thanks for the details. Here is what I can do:', 'Thanks for sending this over. Based on what you have outlined:', 'Appreciate the detail. Here is how I can make this work:'], seed)
          : pick(['Thanks for coming back to me. I have sharpened the numbers:', 'Understood, and thanks for the movement. Here is where I can get to:', 'Thanks. I have looked at this again and can do the following:'], seed), '')
      for (const o of opts) lines.push(optionLine(o, creator, opts.length > 1))
      lines.push('', paymentLine(opts[0]!.terms, creator), '')
      for (const c of decision.changes) {
        lines.push(`One note: the most I can offer on ${TERM_LABEL[c.key]} is ${c.key.endsWith('Days') ? days(c.to) : c.key.endsWith('Pct') ? c.to + '%' : String(c.to)}, so the above is built on that.`, '')
      }
      answerBlock()
      lines.push(opts.length > 1 ? 'Let me know which option works and I will send the agreement over.' : 'If that works, reply to confirm and I will send the agreement over.')
      break
    }
    case 'CONFIRM': {
      const o = decision.options[0]!
      lines.push('Thanks, I think we are aligned. To make sure I have read everything correctly, here is what I understand the deal to be:', '')
      lines.push(optionLine(o, creator, false), paymentLine(o.terms, creator), '')
      answerBlock()
      lines.push('If that matches what you have in mind, reply to confirm and I will send the agreement over. If anything is off, tell me what to change.')
      break
    }
    case 'ACCEPT': {
      const o = decision.options[0]!
      lines.push(pick(['Great, we have a deal.', 'Perfect, happy to move ahead.', 'Wonderful, let us do it.'], seed), '', 'The agreed terms:', optionLine(o, creator, false), paymentLine(o.terms, creator), '')
      answerBlock()
      lines.push('I will send the agreement for signature next. The deal is final once both sides have signed.')
      break
    }
    case 'REPLY': {
      answerBlock()
      if (decision.options.length) lines.push('The options I sent still stand, so let me know which one works for you.')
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
  lines.push('', 'Best,', creator.signoff)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}
