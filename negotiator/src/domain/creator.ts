import type { Policy } from './policy.ts'
import type { QuestionCategory } from '../reader/types.ts'

/** A fact the creator has supplied. Answers to brands come only from these and from the policy. */
export interface Fact {
  topic: QuestionCategory
  text: string
}

export interface Creator {
  id: string
  /**
   * Who the replies are written as. 'creator' (the default): in the creator's own first person, signed with the
   * creator's name; the handle is never used as a third party. 'representative': written by a named person on
   * the creator's behalf, who refers to the creator by handle.
   */
  voice?: 'creator' | 'representative'
  /** How replies are signed: the creator's name ("Maya"), or for a representative "Alex\nPartnerships for @maya.cooks". */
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
