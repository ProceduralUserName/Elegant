import type { Creator } from '../domain/creator.ts'
import { days } from '../domain/terms.ts'
import type { Question, QuestionCategory } from '../reader/types.ts'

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

/** Answer from the creator's own facts and policy only. Anything else goes to the creator; nothing is made up. */
export function answerQuestions(questions: Question[], creator: Creator, ratesCovered: boolean): Answer[] {
  const l = creator.policy.limits
  const d = creator.policy.defaults
  return questions.map((question) => {
    const facts = creator.facts.filter(f => f.topic === question.category).map(f => f.text)
    if (facts.length) return { question, text: facts.join(' ') }
    switch (question.category) {
      case 'rates':
        return { question, text: ratesCovered ? '' : null }
      case 'usage_rights':
        return { question, text: `Usage rights, Spark Ads access and exclusivity are all available and priced by duration: up to ${days(l.maxUsageDays)} of usage, ${days(l.maxSparkDays)} of Spark Ads access and ${days(l.maxExclusivityDays)} of exclusivity.` }
      case 'payment':
        return { question, text: `Payment is ${d.upfrontPct}% upfront with the balance due net ${d.netDays} from invoice.` }
      case 'contract':
        return { question, text: 'Once we agree terms I send a short agreement covering deliverables, usage and payment for both sides to sign.' }
      default:
        return { question, text: null }
    }
  })
}

export function topicLabel(c: QuestionCategory): string {
  return TOPIC_LABEL[c]
}
