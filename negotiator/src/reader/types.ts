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
  /** A lone figure next to a yes, with nothing saying what it is. */
  stray?: boolean
}

export interface Question {
  text: string
  category: QuestionCategory
}

/** What kind of message this is, before any terms are read. */
export type Category = 'deal' | 'scam' | 'spam' | 'auto' | 'other'

/** Things an email does besides stating terms. */
export type Signal =
  | 'stall' | 'call_request' | 'attachment' | 'thanks' | 'contract_sent' | 'contract_signed' | 'product_shipped'
  | 'payment_sent' | 'brief_sent' | 'revision_request' | 'content_approved' | 'change_terms' | 'cancel' | 'chase'
  | 'unsubscribe' | 'hostile' | 'handoff' | 'non_english'

/** Details needed to close and run the deal once terms are agreed. */
export interface Details {
  legalName?: string
  signerName?: string
  signerEmail?: string
  billingEmail?: string
  trackingNumber?: string
  postDate?: string
}

export interface Reading {
  category: Category
  /** 'low' = the classifier is not sure; the engine holds such messages for the creator instead of replying. */
  categoryConfidence: 'high' | 'low'
  categoryReasons: string[]
  signals: Signal[]
  /** Signals that would end a deal (cancel, stop contact, hostile) which only one of two readers saw. Never acted on; a person checks. */
  contested: Signal[]
  provides: Details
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
  /** The brand says terms were already agreed somewhere else (a call, a DM). */
  claimsAgreed?: boolean
  /** The brand asks for the agreed terms to be sent again. */
  asksRecap?: boolean
  /** asks to license content that already exists, not to book new work */
  existingContent?: boolean
  /** the writer is leaving and names nobody to take over */
  leaving?: boolean
  /** The person who takes the thread over, when a handover names them or they introduce themselves. */
  newContact?: string
  /** A total the brand says was agreed that differs from the agreement. */
  claimsFee?: number
  /** A revision request that repeats one already made ("third time: please shorten it"), not a new round. */
  repeatsRevision?: boolean
  /** Packages the brand set out side by side to have each priced ("A: 2 videos with 60 days usage. B: 3 videos ..."). */
  packages?: Partial<Record<TermKey, number>>[]
  /** "If we changed to 3 videos, how does the price change?": a count to price beside the current request, not instead of it. */
  whatIf?: { videos?: number, turnaroundDays?: number }
  /** further work named for a later season or quarter ("a Q2 campaign, maybe 4 videos"), said alongside other news */
  newWorkLater?: boolean
  /** Product offered in place of a fee, with no cash on the table. */
  productOnly?: boolean
  /** the brand says a deal was agreed or signed before this thread began */
  claimsPrior?: boolean
  /** the offer as it stands is refused, with no figure or change named */
  pushback?: boolean
  /** an agency stated the fee net of its own cut */
  agencyNet?: boolean
  /** equity or shares offered in place of (part of) the fee */
  equity?: boolean
  /** "90 days is fine": a length in days with no term named; the engine ties it to the one length under discussion. */
  bareDuration?: number
  /** "Take it or leave it", "the rate is non-negotiable": the brand stands on its last offer without naming it again. */
  standsFirm?: boolean
  /** The price is refused or called too high, and no figure is named. */
  priceObjection?: boolean
  /** Part of the fee was offered in product or credit. */
  partProduct?: boolean
  /** pay per view or per result offered in place of a fee */
  perfPay?: boolean
  /** "Same deal as last time": a repeat booking on the terms of the finished one. */
  sameAsBefore?: boolean
  /** "Ok let's add it", "go ahead with that": takes up what our last reply described. */
  takesIt?: boolean
  /** A yes that hangs on something we could not read as a term ("works if you throw in a third video for free"). */
  conditionalYes?: 'extra' | 'condition' | 'currency'
  /** "We have $1,200 set aside. What can we get for that?": a figure and a request to be told what it buys. */
  asksWhatFor?: boolean
  /** True when a second reader confirmed this reading. */
  verified: boolean
  /** The brand says it has not agreed ("I did not say yes, I still need my boss to approve"). */
  notAgreed: boolean
  /** The message says yes in so many words. With terms restated, it is a yes only if they match what we proposed. */
  affirms: boolean
  /** A payment was reported, and the email says it is only part of the fee (the upfront share). */
  partialPayment: boolean
  /** Asks for further work beyond what is agreed or done: "another video in January". */
  newWork: boolean
  /** The brand sets a new idea aside: "let's park that", "not ready to commit", "there is no second deal". */
  parks: boolean
  /** Opens by addressing someone who is neither the creator nor the agent: probably sent to us by mistake. */
  misaddressed: boolean
  /** The product arrived damaged, spoiled, wrong or not at all. */
  productProblem: boolean
  /** Rude or exasperated, but not abusive: it still gets an answer. */
  rude: boolean
  /** "Split the difference?": offers the midpoint between our price and theirs. */
  splitDifference: boolean
  /** Says someone else still has to approve before this is a yes. */
  pending: boolean
  /** An apology with nothing else in it. */
  apology: boolean
  /** The amount a payment report names, when it names one. */
  paidAmount: number | null
  /** The parcel is reported as delivered, not just sent. */
  delivered: boolean
  /** Nothing but thanks or a goodbye. */
  gratitude: boolean
  /** Good news about results (views, sales, a happy team) with nothing asked. */
  goodNews?: boolean
  /** On a finished deal: days to add to the rights on the videos already made. */
  extendsBy?: { usageRightsDays?: number, sparkAdsDays?: number }
  /** The extension is asked about as a price, not requested. */
  extendsAsks?: boolean
  /** The numbered videos this email approves, when it approves some and not all. */
  approvedOnly?: number[]
  /** False when nothing in the email proposes, asks for or prices new work. */
  proposes?: boolean
  /** Quotes back a price of ours that is not in our last offer. */
  misquote: boolean
  /** they drop a requested change and keep what was agreed */
  keepOriginal: boolean
  /** The whole message is "k" or "ok": an acknowledgement that may or may not be a yes. */
  bareOk?: boolean
  /** The whole message is "sent" or "paid". */
  bareSent?: boolean
  /** After a finished deal: asks whether more work would be possible, without booking it. */
  enquiry?: boolean
  /** "Option A works. Before we sign, a few questions": the option named, while the yes waits on the answers */
  prefersOption?: string
  /** asks whether we would work together again, with no scope or figure */
  againAsk?: boolean
  /** contract points raised by the brand's legal side after agreement */
  contractPoints?: boolean
  /** "we'll pay within 30 days as agreed": a payment that is coming, with nothing asked */
  payPromise?: boolean
  /** "$2,200 for option A if you can add a third video. Otherwise we'll go with option B": the option they fall back to */
  fallbackOption?: string | null
  /** "we'll pay the balance, but minus $100 for the delay": a deduction the brand has decided on by itself */
  deduction?: { amount: number, pct: boolean } | null
  /** "we want our deposit back" */
  refundDemand?: boolean
  /** "might have to cancel": a worry, not a cancellation. */
  mayCancel?: boolean
  /** The brand takes back a cancellation: "we are NOT cancelling, the deal is on". */
  retractsCancel?: boolean
  /** what the brand's own contract asks for that the deal does not hold */
  contractBeyond?: string[]
  /** asks for the rush without saying how many days */
  rushAsk?: boolean
  /** says the rush is not needed: standard timing */
  noRush?: boolean
  /** says a campaign that was put on hold is back on */
  resumes?: boolean
  /** The brand pauses an agreed deal and says it is not cancelled. */
  onHold?: boolean
  /** The brand wants the videos posted over this many days in all, rather than together. */
  spreadDays?: number
  /** ...or one video every this many days. */
  spreadEvery?: number
  /** The brand has ruled out commission: "we do not do commission", "flat fee only". */
  noCommission: boolean
  /** The brand asks for prices on more than one package to compare. */
  /** The brand is checking or disputing figures ("is it $1,400 and 60 days, correct?"), not proposing new ones. */
  checksTerms: boolean
  /** "I'm sure we said $1,800, not $2,000": the brand remembers a different figure. */
  disputesFigure: boolean
  /** A payment report that says the whole fee is now paid. */
  paidInFull: boolean
  /** the brand's own running figures: total paid so far, what is outstanding, same payment mentioned again, denies having paid it all */
  ledger: { total: number | null, outstanding: number | null, same: boolean, deniesFull: boolean, stillOwed?: boolean }
  /** A payment already reported, mentioned again. */
  repeatsPayment: boolean
  /** The report is of a payment made now, not a mention of an earlier one. */
  freshPayment: boolean
  /** A shipping notice is taken back: "scratch that, it has not gone out yet". */
  shipRetracted: boolean
  /** the brand does not want the alternative options offered again */
  singleOnly?: boolean
  /** alleges a breach or threatens legal steps: for a person, never answered automatically */
  dispute?: boolean
  /** a price asked out of curiosity, with no request to change anything */
  hypothetical?: boolean
  /** after agreement the brand takes up one more revision round at the listed price */
  extraRound?: boolean
  /** the brand says it has not approved any content, correcting the record */
  approvalRetracted?: boolean
  /** things the brand says have NOT happened yet on their side ('approval' | 'payment' | 'brief' | 'contract' | 'product') */
  notYet?: ('approval' | 'payment' | 'brief' | 'contract' | 'product')[]
  wantsOptions: boolean
  /** ...and wants each priced with and without usage rights. */
  withAndWithout: boolean
}

export interface ProposalRef {
  label: string
  fee: number
  videos: number
  /** True when the option carries usage rights, Spark Ads access or exclusivity. */
  rights?: boolean
}

export interface ReadContext {
  /** The options we last proposed, if any. */
  lastProposal: ProposalRef[] | null
  /** Video count already established in the thread. */
  knownVideos: number | null
  /** True once we have exchanged at least one message with this brand. */
  inThread?: boolean
  phase?: 'negotiating' | 'agreed'
  /** The fee of the agreed deal, when there is one. */
  agreedFee?: number
  /** how many videos the agreed deal has */
  /** our last reply priced a change to the agreed terms for reference only */
  pendingWhatIf?: boolean
  /** a change to the agreed terms has been priced and is waiting for the brand's answer */
  amending?: boolean
  /** after agreement: the contract is signed, or product, brief or a draft has moved. Before that there is no content to approve. */
  workStarted?: boolean
  /** the one term counted in days that the priced change alters, when there is exactly one */
  amendDaysKey?: 'usageRightsDays' | 'sparkAdsDays' | 'exclusivityDays' | 'netDays' | 'turnaroundDays'
  /** our last reply offered to price this right by duration */
  rightAsked?: 'usageRightsDays' | 'sparkAdsDays'
  agreedVideos?: number
  agreedLives?: number
  /** The agreed deal is delivered and paid: a request for more videos is a new booking. */
  complete?: boolean
  /** We last asked "is $X the total fee you are proposing?": the X. */
  pendingStray?: number | null
  /** First names the brand may address: the creator and the agent. */
  ourNames?: string[]
}

export function emptyReading(): Reading {
  return {
    category: 'deal',
    categoryConfidence: 'high',
    categoryReasons: [],
    signals: [],
    contested: [],
    provides: {},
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
    contactName: null,
    verified: false,
    notAgreed: false,
    affirms: false,
    partialPayment: false,
    newWork: false,
    parks: false,
    misaddressed: false,
    productProblem: false,
    rude: false,
    splitDifference: false,
    pending: false,
    apology: false,
    paidAmount: null,
    delivered: false,
    gratitude: false,
    misquote: false,
    keepOriginal: false,
    noCommission: false,
    checksTerms: false,
    disputesFigure: false,
    paidInFull: false,
    ledger: { total: null, outstanding: null, same: false, deniesFull: false },
    repeatsPayment: false,
    freshPayment: false,
    shipRetracted: false,
    wantsOptions: false,
    withAndWithout: false
  }
}
