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

export type DealStatus = 'open' | 'agreed' | 'declined' | 'lost' | 'spam' | 'escalated'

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
  lastProposal: Option[] | null
  finalSent: boolean
  clarifyCount: number
  /** Times we have restated the brand's offer and asked for a yes. */
  confirmCount: number
  agreed: Option | null
  /** Questions waiting on the creator. */
  openQuestions: string[]
  log: string[]
}

export function newDeal(id: string, category = 'default'): Deal {
  return {
    id, status: 'open', category, brandName: null, contactName: null, round: 0,
    position: emptyTerms(), budgetMax: null, lastBrandRatio: null, lastAsk: null,
    lastProposal: null, finalSent: false, clarifyCount: 0, confirmCount: 0, agreed: null, openQuestions: [], log: []
  }
}
