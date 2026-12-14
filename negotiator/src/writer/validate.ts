/** Last check before anything is sent: every figure in the email must be one the engine put there. */
import type { Creator } from '../domain/creator.ts'
import type { Decision } from '../engine/engine.ts'
import type { Answer } from './answers.ts'

function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(m => parseFloat(m[0].replace(/,/g, ''))).filter(Number.isFinite)
}

export function validateOutbound(body: string, decision: Decision, creator: Creator, answers: Answer[]): string[] {
  const allowed = new Set<number>()
  const p = creator.policy
  for (const o of decision.options) for (const v of Object.values(o.terms)) allowed.add(v)
  for (const u of decision.clarify) for (const c of u.candidates) allowed.add(c)
  for (const c of decision.changes) allowed.add(c.to)
  if (decision.money) for (const n of [decision.money.paid, decision.money.fee, decision.money.due, decision.money.dep, decision.money.fee - decision.money.dep, decision.money.dep - decision.money.paid, decision.money.netDays]) allowed.add(n)
  if (decision.whatIf) for (const v of Object.values(decision.whatIf.terms)) allowed.add(v)
  if (decision.slip !== undefined) allowed.add(decision.slip)
  if (decision.addOn) { allowed.add(decision.addOn.extra); allowed.add(decision.addOn.agreed) }
  if (decision.over !== undefined) allowed.add(decision.over)
  if (decision.heard?.budget !== undefined) allowed.add(decision.heard.budget)
  if (decision.heard?.fx) { allowed.add(decision.heard.fx.amount); allowed.add(decision.heard.fx.usd) }
  for (const d of decision.heard?.dates ?? []) for (const n of d.match(/\d+/g) ?? []) allowed.add(Number(n))
  if (decision.heard?.offer !== undefined) allowed.add(decision.heard.offer)
  if (decision.heard?.spread !== undefined) allowed.add(decision.heard.spread)
  if (decision.rateQuote) { allowed.add(decision.rateQuote.perVideo); allowed.add(decision.rateQuote.perLive) }
  for (const n of [p.rateCard.includedRevisions, p.defaults.upfrontPct, p.defaults.netDays, p.limits.maxUsageDays, p.limits.maxSparkDays, p.limits.maxExclusivityDays]) allowed.add(n)
  for (const a of answers) if (a.text) for (const n of numbersIn(a.text)) allowed.add(n)
  for (const n of numbersIn(creator.signoff + ' ' + creator.handle)) allowed.add(n)

  const problems: string[] = []
  for (const n of numbersIn(body)) if (!allowed.has(n)) problems.push(`figure ${n} is not part of the decision`)
  if (/\b(?:as an ai|language model|system prompt)\b/i.test(body)) problems.push('mentions internals')
  return problems
}
