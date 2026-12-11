import type { TermKey } from '../domain/terms.ts'

export type Intent = 'inquiry' | 'offer' | 'counter' | 'accept' | 'reject' | 'question' | 'other'

export type QuestionCategory =
  | 'rates' | 'audience' | 'stats' | 'availability' | 'past_work' | 'content_process'
  | 'usage_rights' | 'contract' | 'shipping' | 'payment' | 'other'

/** One value read from the email, with the exact text it came from. */
export interface FieldRead {
  value: number
  evidence: string
  /** 'explicit' = the email says it outright; 'inferred' = a reasonable reading, to be confirmed before it binds. */
  basis: 'explicit' | 'inferred'
}

export type UnresolvedKey = TermKey | 'feeBasis' | 'option'

/** Something the email leaves open. The engine asks the brand instead of guessing. */
export interface Unresolved {
  key: UnresolvedKey
  kind: 'ambiguous' | 'conflict' | 'missing' | 'range'
  candidates: number[]
  evidence: string
}

export interface Question {
  text: string
  category: QuestionCategory
}

export interface Reading {
  intent: Intent
  /** 'A' | 'B' | 'C', or 'ANY' when they agree without naming an option. */
  acceptedOption: string | null
  terms: Partial<Record<TermKey, FieldRead>>
  feePerVideo: FieldRead | null
  budgetMax: FieldRead | null
  unresolved: Unresolved[]
  /** Cash amounts in the email that were not accounted for as a term or a known distraction. */
  unexplainedMoney: number[]
  questions: Question[]
  scam: string[]
  injection: boolean
  contactName: string | null
}

export interface ProposalRef {
  label: string
  fee: number
  videos: number
}

export interface ReadContext {
  /** The options we last proposed, if any. */
  lastProposal: ProposalRef[] | null
  /** Video count already established in the thread. */
  knownVideos: number | null
}

export function emptyReading(): Reading {
  return {
    intent: 'other',
    acceptedOption: null,
    terms: {},
    feePerVideo: null,
    budgetMax: null,
    unresolved: [],
    unexplainedMoney: [],
    questions: [],
    scam: [],
    injection: false,
    contactName: null
  }
}
