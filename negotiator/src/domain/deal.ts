import type { Details } from '../reader/types.ts'
import { emptyTerms, type FullTerms, type Terms } from './terms.ts'

/** One priced package we put in front of the brand. */
export interface Option {
  label: string
  kind: 'full' | 'budget' | 'hybrid' | 'confirm'
  terms: FullTerms
  /** Rate-card price of exactly this package. */
  cost: number
  /** (cash + credited commission + credited product) / cost */
  ratio: number
}

/**
 * open       negotiating
 * agreed     terms agreed; contract, product, content and payment still to run
 * complete   content approved and payment reported
 * cancelled  called off by the brand after agreement
 * declined   we walked away      lost  the brand walked away or asked not to be contacted
 * spam       fraud or junk, never answered
 * escalated  waiting on the creator
 */
export type DealStatus = 'open' | 'agreed' | 'complete' | 'cancelled' | 'declined' | 'lost' | 'spam' | 'escalated'

/** What has happened since the terms were agreed. */
export interface Closing {
  /** Times we have asked for the details needed for the agreement. */
  asked: number
  contractSent: boolean
  contractSigned: boolean
  productShipped: boolean
  briefReceived: boolean
  contentApproved: boolean
  /** Numbered videos approved so far, when the brand approves them one at a time. */
  approvedVideos?: number[]
  /** The upfront share has been reported paid; the balance is still to come. */
  depositPaid?: boolean
  /** what the brand says it paid upfront, when it gave a figure */
  depositAmount?: number
  /** the running total of payments the brand has reported, and the last amount it reported */
  paidSoFar?: number
  /** the running total before the last change, so that a corrected report can be undone */
  lastTotal?: number
  lastPayment?: number
  /** A reported payment did not match the amount due; the deal is not closed until a person has checked. */
  paymentQuery?: boolean
  paid: boolean
  revisionsUsed: number
}

export function newClosing(): Closing {
  return { asked: 0, contractSent: false, contractSigned: false, productShipped: false, briefReceived: false, contentApproved: false, paid: false, revisionsUsed: 0 }
}

export interface Deal {
  id: string
  status: DealStatus
  category: string
  brandName: string | null
  contactName: string | null
  /** Priced proposals we have sent. */
  round: number
  /** Everything the brand has stated so far; later statements override earlier ones. */
  position: Terms
  budgetMax: number | null
  /** Value/cost of the brand's last offer, for reciprocity. */
  lastBrandRatio: number | null
  lastAsk: number | null
  /** Lowest fee we have put in writing for each package (terms without the fee). */
  quoted?: Record<string, number>
  /** Our own figure that a confirmation at the brand's slightly different figure replaced. */
  confirmOver?: number | null
  /** Days over which the videos are posted, when the brand asked for a schedule rather than one window. */
  spreadDays?: number | null
  /** Calendar dates the brand asked the videos to be posted on, written into the terms as asked. */
  postDates?: string[] | null
  /** The brand has ruled out commission; no commission option is offered again. */
  noCommission?: boolean
  lastProposal: Option[] | null
  finalSent: boolean
  clarifyCount: number
  /** What we asked the brand to pin down in our last reply, when that reply was a clarifying question. */
  pendingClarify?: { key: string, candidates: number[], stray?: boolean }[] | null
  /** The terms of a change we priced "for reference only" in our last reply; a yes to it starts that change. */
  whatIf?: Terms | null
  /** The person writing said they will sign themselves; we ask for their own name, not for "the person signing". */
  signerSelf?: boolean
  /** The first email of this thread was held for the creator and has not been released: nothing is answered until it is. */
  heldFirst?: boolean
  /** The per-video-or-total question has been put a second time. */
  feeBasisReasked?: boolean
  /** Replies sent that could only give the starting rates, because no deliverables had been named. */
  infoCount?: number
  /** Identifies the options we last put forward as our own suggestion, so a loose reply to them is not met with a question. */
  suggestedKey?: string
  /** the package the brand itself spelled out, when our reply priced it as option A next to an alternative of ours */
  askedFor?: string | null
  /** Times we have restated the brand's offer and asked for a yes. */
  confirmCount: number
  agreed: Option | null
  /** Inbound messages handled in this thread. */
  turns: number
  /** Legal name, signer, tracking number and so on, as the brand has given them. */
  details: Details
  closing: Closing | null
  /** Changes to agreed terms the brand has asked for. */
  amendments: number
  /** Set while a change to agreed terms is being priced: the value ratio the change must keep. */
  amendFloor: number | null
  /** the right our last reply offered to price by duration, so a bare "3 months" in the answer is bound to it */
  rightAsked?: 'usageRightsDays' | 'sparkAdsDays' | null
  /** a price given for extending rights on a finished campaign, in the last reply only */
  extensionQuoted?: string | null
  /** Messages in a row we could not act on. */
  unknownCount: number
  /** First sentence of our last reply, so the next one does not open with the same words. */
  lastOpening?: string | null
  /** Times we have held to our final offer against a lower counter. */
  finalHolds?: number
  /** Reminders we have sent since the brand last wrote. */
  nudges: number
  englishAsked: boolean
  /** Earlier agreements in this thread (before an amendment or a repeat booking). */
  history: Option[]
  /** A finished deal set aside while a repeat booking is discussed; it comes back if the idea is parked. */
  past?: { agreed: Option, closing: Closing } | null
  /** Every earlier deal in this thread that ran to completion before a new booking began, oldest first. */
  finished?: { agreed: Option, closing: Closing }[]
  /** Questions waiting on the creator. */
  openQuestions: string[]
  log: string[]
}

export function newDeal(id: string, category = 'default'): Deal {
  return {
    id, status: 'open', category, brandName: null, contactName: null, round: 0,
    position: emptyTerms(), budgetMax: null, lastBrandRatio: null, lastAsk: null,
    lastProposal: null, finalSent: false, clarifyCount: 0, confirmCount: 0, agreed: null, turns: 0, details: {}, closing: null,
    amendments: 0, amendFloor: null, unknownCount: 0, nudges: 0, englishAsked: false, history: [], openQuestions: [], log: []
  }
}
