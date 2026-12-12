import type { Creator } from '../domain/creator.ts'
import { days, type FullTerms } from '../domain/terms.ts'
import type { Question, QuestionCategory } from '../reader/types.ts'
import { BOT_Q } from '../reader/rules.ts'

const usd = (n: number) => '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 })

export interface Answer {
  question: Question
  /** null = the creator has to answer this one. */
  text: string | null
}

const TOPIC_LABEL: Record<QuestionCategory, string> = {
  rates: 'rates', audience: 'audience breakdown', stats: 'performance numbers', availability: 'availability',
  past_work: 'past brand work', content_process: 'content process', usage_rights: 'usage terms',
  contract: 'the contract question', shipping: 'shipping details', payment: 'payment details', other: 'your question'
}

/**
 * Answer from the creator's own facts and policy only. Anything else goes to the creator; nothing is made up.
 * `terms` are the terms on the table or agreed, when there are any: timing and payment are then answered from
 * those, so that an answer never contradicts the offer it sits next to.
 */
export function answerQuestions(questions: Question[], creator: Creator, ratesCovered: boolean, terms: FullTerms | null = null, agreed = false, progress: { detailsComplete?: boolean, revisionsUsed?: number, depositPaid?: boolean } = {}): Answer[] {
  const l = creator.policy.limits
  const d = creator.policy.defaults
  const r = creator.policy.rateCard
  return questions.map((question) => {
    const q = question.text.toLowerCase()
    if (terms && agreed && /(?:revision|rounds?|edits)[^?]{0,40}\b(?:left|remaining|still (?:have|open))\b|(?:left|remaining)[^?]{0,20}(?:revision|rounds?)/.test(q)) {
      const left = Math.max(0, terms.revisions - (progress.revisionsUsed ?? 0))
      return { question, text: left > 0
        ? `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions, and ${left === 1 ? 'one is' : left + ' are'} still open.`
        : `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions, and ${terms.revisions === 1 ? 'it has' : 'they have'} been used. Anything further I would need to check with ${creator.handle}.` }
    }
    if (/revisions?|re-?edits?|rounds? of (?:changes|edits|feedback)/.test(q) && /includ|come with|how many|cover|\brate\b|price|fee|offer|get\b|allow/.test(q)) {
      const n = terms?.revisions ?? r.includedRevisions
      return { question, text: `${n === 1 ? 'One round' : n + ' rounds'} of revisions ${n === 1 ? 'is' : 'are'} included in the fee.` }
    }
    // invoices, tax and how the money travels are the creator's to answer
    if (/\binvoices?\b|\bvat\b|\btax\b|\bw-?9\b|\bnip\b|netto|swift|iban|bank (?:details|transfer)/.test(q) && !/still owe|how much|when (?:is|does|will|must|do|should)|due\b|deadline|days\b/.test(q)) return { question, text: null }
    if (terms && agreed && /(?:till|until|by) when|when (?:must|do|should) we pay|payment deadline|days (?:from|after) (?:the )?invoice/.test(q)) return { question, text: `The balance is due net ${terms.netDays} from invoice.` }
    if (agreed && progress.detailsComplete && ((/\b(?:contract|agreement)\b/.test(q) && /when|receive|get|send|sent|did you (?:get|receive)|have (?:you|them)|on file|missing/.test(q)) || /what (?:exactly |else )?is (?:still )?missing|(?:signing )?details already|what (?:else )?do you (?:still )?need/.test(q))) {
      return { question, text: `I have the signing details, thank you, and nothing is missing. ${creator.handle} is reviewing the agreement and it will go to the signer by email.` }
    }
    if (terms && /still owe|left to pay|owe you|outstanding|remaining (?:balance|amount)|how much (?:is|was) (?:left|the balance)/.test(q)) {
      const up = Math.round(terms.totalFee * terms.upfrontPct) / 100
      return { question, text: terms.upfrontPct > 0 && terms.upfrontPct < 100
        ? `The fee is ${usd(terms.totalFee)} in total: ${usd(up)} upfront and a balance of ${usd(terms.totalFee - up)}, due net ${terms.netDays} from invoice.`
        : `The fee is ${usd(terms.totalFee)} in total.` }
    }
    if (terms && /\bdraft\b/.test(q) && /when|how (?:soon|long)|what date|by what/.test(q)) {
      return { question, text: `A draft comes to you for review before anything is posted, and the content goes live within ${days(terms.turnaroundDays)} of the product arriving.` }
    }
    // someone new on the thread asking what was settled gets the agreement read back
    if (terms && agreed && /how many videos|is there a live|how long is the (?:usage|exclusivity)|what (?:is|was) the (?:fee|price|rate|payment split)|what (?:did|have) we agree|what (?:are|were) the (?:agreed )?terms|remind me/.test(q)) {
      const parts = [`${terms.videos} video${terms.videos === 1 ? '' : 's'}`]
      if (terms.liveStreams) parts.push(`${terms.liveStreams} live stream${terms.liveStreams === 1 ? '' : 's'}`)
      if (terms.usageRightsDays) parts.push(`usage rights for ${days(terms.usageRightsDays)}`)
      if (terms.sparkAdsDays) parts.push(`Spark Ads access for ${days(terms.sparkAdsDays)}`)
      if (terms.exclusivityDays) parts.push(`category exclusivity for ${days(terms.exclusivityDays)}`)
      return { question, text: `What we agreed: ${parts.join(', ')}, for ${usd(terms.totalFee)}, with ${terms.upfrontPct}% upfront and the balance net ${terms.netDays}.` }
    }
    if (question.category === 'availability' && terms) {
      return { question, text: `Content goes live within ${days(terms.turnaroundDays)} of the product arriving.` }
    }
    if (question.category === 'payment' && terms && /upfront|deposit|when|due|on (?:signature|signing|delivery)|after|before|net\b|terms|balance/.test(q)) {
      return { question, text: terms.upfrontPct >= 100 ? 'Payment is due in full on signing the agreement.' : terms.upfrontPct <= 0 ? `Payment is due net ${terms.netDays} from invoice.` : `The ${terms.upfrontPct}% upfront is due on signing the agreement, and the balance is due net ${terms.netDays} from invoice.` }
    }
    if (question.category === 'other' && BOT_Q.test(q) && /\b(?:you|u|this|am i|is (?:this|that|it)|talking|speaking|writing|bot or|human or)\b/.test(q)) {
      return { question, text: `I am an automated assistant that handles partnership email for ${creator.handle}. ${creator.handle} sets the terms I work to and approves every agreement before it is signed.` }
    }
    if (/who (?:signs|will sign|is signing)|legal name/.test(q)) return { question, text: null }
    // asking for numbers to be reported later is a request, not a question about today's numbers
    if (question.category === 'stats' && /\b(?:after|once|when) (?:each|the|every|it|they|a)\b|\ba (?:week|month|few days) after\b|post-?campaign|\breport(?:s|ing)?\b|\bgo(?:es)? live\b/.test(q)) return { question, text: null }
    const facts = creator.facts.filter(f => f.topic === question.category).map(f => f.text)
    // a fact that does not cover what was asked is not an answer
    if (/followers?|following|subs(?:cribers)?\b/.test(q) && !facts.some(f => /follower|subscriber/i.test(f))) return { question, text: null }
    if (facts.length) return { question, text: facts.join(' ') }
    switch (question.category) {
      case 'rates':
        return { question, text: ratesCovered ? '' : null }
      case 'usage_rights':
        if (/commission/.test(q)) return { question, text: null }
        if (/\bowns?\b|ownership/.test(q)) return { question, text: 'The creator keeps ownership of the content. Usage rights give you a licence to use it on your own channels for the agreed period.' }
        if (/spark/.test(q) && /what (?:is|are|does|do)|explain|understand|mean|need (?:it|them)/.test(q)) return { question, text: 'Spark Ads access lets you run the video as a paid ad from the creator\'s account for an agreed period. It is optional and priced separately, so it is only included if you ask for it.' }
        return { question, text: `Usage rights, Spark Ads access and exclusivity are all available and priced by duration: up to ${days(l.maxUsageDays)} of usage, ${days(l.maxSparkDays)} of Spark Ads access and ${days(l.maxExclusivityDays)} of exclusivity.` }
      case 'payment':
        // how the money is sent is the creator's to say
        if (/paypal|venmo|zelle|\bwire\b|\bach\b|bank|payment method|how (?:do|would|should) (?:you|we|i) (?:\w+ ){0,4}(?:paid|pay you)/.test(q) && !/upfront|deposit|net \d|when\b/.test(q)) return { question, text: null }
        return { question, text: `Payment is ${d.upfrontPct}% upfront with the balance due net ${d.netDays} from invoice.` }
      case 'contract':
        return { question, text: agreed && progress.detailsComplete ? `I have the signing details, thank you, and nothing is missing. ${creator.handle} is reviewing the agreement and it will go to the signer by email.` : agreed ? 'The agreement for signature comes from my side as soon as I have the signing details.' : 'Once we agree terms I send a short agreement covering deliverables, usage and payment for both sides to sign.' }
      default:
        return { question, text: null }
    }
  })
}

export function topicLabel(c: QuestionCategory): string {
  return TOPIC_LABEL[c]
}
