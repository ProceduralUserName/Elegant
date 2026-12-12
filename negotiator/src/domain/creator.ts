import type { Policy } from './policy.ts'
import type { QuestionCategory } from '../reader/types.ts'

/** A fact the creator has supplied. Answers to brands come only from these and from the policy. */
export interface Fact {
  topic: QuestionCategory
  text: string
}

export interface Creator {
  id: string
  /** How replies are signed, e.g. "Alex, partnerships for @maya.cooks". The agent never poses as the creator. */
  signoff: string
  handle: string
  /** Name used on agreements; the handle is used when this is not set. */
  legalName?: string
  facts: Fact[]
  /**
   * Standing answers the creator has written for questions that come up: customs duty, tax on the invoice,
   * bank fees, what she films. A question that names any of the phrases gets the text, word for word.
   */
  faq?: { about: string[], text: string }[]
  policy: Policy
}
