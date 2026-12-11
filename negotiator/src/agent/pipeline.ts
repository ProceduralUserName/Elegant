/** One turn: read the email, decide, answer, write, check. */
import type { Creator } from '../domain/creator.ts'
import type { Deal } from '../domain/deal.ts'
import { decide, type Decision } from '../engine/engine.ts'
import { readWithLlm, type LlmReaderConfig } from '../llm/reader.ts'
import { reconcile, type SecondReading } from '../reader/reconcile.ts'
import { readWithRules } from '../reader/rules.ts'
import type { ReadContext, Reading } from '../reader/types.ts'
import { answerQuestions, topicLabel } from '../writer/answers.ts'
import { render } from '../writer/render.ts'
import { validateOutbound } from '../writer/validate.ts'

export interface Turn {
  deal: Deal
  reading: Reading
  decision: Decision
  /** The reply to send, or null when nothing should be sent. */
  email: string | null
  /** Things only the creator can answer. */
  escalations: string[]
}

export function readContext(deal: Deal): ReadContext {
  const lastProposal = deal.lastProposal?.map(o => ({ label: o.label, fee: o.terms.totalFee, videos: o.terms.videos })) ?? null
  return { lastProposal, knownVideos: lastProposal ? null : deal.position.videos }
}

/** `second` is the model reader's output when there is one; without it the rules reader stands alone. */
export function handleInbound(deal: Deal, emailText: string, creator: Creator, second: SecondReading | null = null): Turn {
  const ctx = readContext(deal)
  const reading = reconcile(readWithRules(emailText, ctx), second, emailText)
  const result = decide(deal, reading, creator.policy)
  let { decision } = result
  const next = result.deal
  const ratesCovered = decision.options.length > 0 || decision.rateQuote !== null
  const answers = ['IGNORE', 'WAIT', 'CLOSE', 'DECLINE'].includes(decision.action) ? [] : answerQuestions(reading.questions, creator, ratesCovered)
  const escalations = answers.filter(a => a.text === null).map(a => `${topicLabel(a.question.category)}: ${a.question.text}`)
  if (decision.action === 'ESCALATE') escalations.push(`Unclear terms: ${decision.clarify.map(u => u.key).join(', ')}`)
  next.openQuestions.push(...escalations)

  let email = render(decision, next, creator, answers)
  if (email) {
    const problems = validateOutbound(email, decision, creator, answers)
    if (problems.length) {
      // never send a figure the engine did not produce: hold, and hand over to the creator
      next.log.push(`validator blocked reply: ${problems.join('; ')}`)
      decision = { ...decision, action: 'ESCALATE', options: [], clarify: [] }
      next.status = 'escalated'
      escalations.push(`Reply blocked by validator: ${problems.join('; ')}`)
      email = render(decision, next, creator, [])
    }
  }
  return { deal: next, reading, decision, email, escalations }
}

export async function handleInboundWithLlm(deal: Deal, emailText: string, creator: Creator, config: LlmReaderConfig = {}): Promise<Turn> {
  const second = await readWithLlm(emailText, readContext(deal), config)
  return handleInbound(deal, emailText, creator, second)
}
