import type { Creator } from '../domain/creator.ts'
import type { Deal } from '../domain/deal.ts'
import { days, type FullTerms } from '../domain/terms.ts'
import type { Question, QuestionCategory } from '../reader/types.ts'
import { EVENT_ASK, BOT_Q, BONUS_OFFER, CONTENT_NOTE, DEADLINE_STATED, EACH_OR_ALL, HANGS, ONLY_IF, PART_CANCEL, MEET_MIDDLE, PAY_PROMISE, RECAP_Q, SHIP_DELAY, YES_EXCEPT, offPlatform } from '../reader/rules.ts'

const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })

export interface Answer {
  question: Question
  /** null = the creator has to answer this one. */
  text: string | null
  /** Answered, and the creator is told as well. */
  tell?: boolean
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
/**
 * Where an agreed deal stands, from what has been recorded: what is done, what the brand still owes us,
 * and what is with the creator. Every figure in it comes from the agreement and the payments reported.
 */
export function statusText(deal: Deal, creator: Creator): string | null {
  const me = creator.voice !== 'representative'
  const a = deal.agreed
  const c = deal.closing
  if (!a || !c) return null
  const fee = a.terms.totalFee
  const dep = Math.round(fee * a.terms.upfrontPct) / 100
  const paid = c.paid ? fee : c.paidSoFar ?? (c.depositPaid ? c.depositAmount ?? dep : 0)
  if (deal.status === 'complete') return `Everything on this deal is done: the content is approved and the fee of ${usd(fee)} has been reported paid in full. I confirm receipt once ${me ? 'I have' : creator.handle + ' has'} seen it land.`
  const done: string[] = []
  const need: string[] = []
  const ours: string[] = []
  const d = deal.details
  const missing = [!d.legalName && "the company's legal name", !d.signerName && "the signer's name", !d.signerEmail && "the signer's email address"].filter(Boolean) as string[]
  if (c.contractSigned) done.push('the agreement is signed')
  else if (missing.length) need.push(`for the agreement, ${missing.join(' and ')}`)
  else ours.push(me ? 'I am giving the agreement a final review and it goes to your signer by email' : `the agreement is with ${creator.handle} for review and goes to your signer by email`)
  if (c.productShipped) done.push('the product has been sent')
  else need.push('the product, with tracking details once it ships')
  if (c.briefReceived) done.push(me ? 'I have the brief' : 'we have the brief')
  else if (!c.contentApproved) need.push('the brief')
  if (c.contentApproved) done.push('the content is approved')
  else if (c.briefReceived && c.productShipped) ours.push(`${me ? 'I am' : creator.handle + ' is'} working on the content, and drafts come to you for approval`)
  if (c.paid) done.push(`the fee of ${usd(fee)} has been reported paid in full`)
  else if (paid > fee + 1) need.push(`a check on the payments: those reported so far add up to ${usd(paid)}, which is more than the fee of ${usd(fee)}, so I am confirming what has actually arrived before I count anything as paid`)
  else if (paid > 0) need.push(`the rest of the fee: ${usd(paid)} of ${usd(fee)} has been reported paid, which leaves ${usd(fee - paid)}${paid < dep - 1 ? ` (${usd(dep - paid)} of that to complete the upfront payment of ${usd(dep)})` : ''}`)
  else if (a.terms.upfrontPct > 0 && a.terms.upfrontPct < 100) need.push(`the upfront payment of ${usd(dep)}, with the balance of ${usd(fee - dep)} due net ${a.terms.netDays} from invoice`)
  else need.push(`payment of the ${usd(fee)} fee on the agreed terms`)
  const parts = ['Here is where things stand.']
  if (done.length) parts.push(`Done so far: ${done.join('; ')}.`)
  parts.push(need.length ? `Still to come from your side: ${need.join('; ')}.` : 'Nothing is outstanding from your side at the moment.')
  if (ours.length) parts.push(`On ${me ? 'my' : 'our'} side: ${ours.join('; ')}.`)
  return parts.join(' ')
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** Calendar dates the brand names for posting ("Video 1 on March 3, Video 2 on March 10"), in the order given. */
export function postingDates(text: string): string[] {
  const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
  const out: string[] = []
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
    if (!/\bpost(?:s|ed|ing)?\b|\bgo(?:es|ing)? live\b|\bvideos? live on\b|\blive on\b|\bpublish|\bvideo \d\b|\bfixed dates?\b/i.test(sentence) || /\bpa(?:y|id)\b|invoice|ship|deliver|\bsign|launch(?:es|ing)? (?:is|on)|was posted|were posted|went live/i.test(sentence)) continue
    for (const m of sentence.matchAll(new RegExp(`\\b(${MONTH})\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\.? (?:of )?(${MONTH})\\b`, 'gi'))) {
      const mon = (m[1] ?? m[4])!
      const full = MONTHS.find(x => x.toLowerCase().startsWith(mon.toLowerCase().slice(0, 3)))!
      const d = `${full} ${Number(m[2] ?? m[3])}`
      if (!out.includes(d)) out.push(d)
    }
  }
  return out
}

/** Questions about progress that the recorded state of the deal answers. */
export const STATUS_Q = /\b(?:do|does|did) (?:you|maya|she) (?:still )?need anything (?:else|more|further)\b|\banything (?:else|more|further) (?:that )?(?:you|maya|she) needs?\b|\beverything is (?:all )?(?:settled|squared away|closed out|done)\b|\b(?:all|is it|are we) (?:settled|closed out|squared away)\b|\bwe (?:do not|don'?t) owe (?:you )?anything\b|\bwhat (?:do|does) (?:you|your records?) (?:have|show)\b[^?]{0,30}\b(?:record|file|logged|paid|shipped|far)\b|\bwhat(?:'?s| is) on (?:your )?record\b|\bconfirm (?:you have|that you have) (?:that|this|it) (?:logged|recorded|noted|on record)\b|\bwhat(?:'?s| is| happens) next\b|\b(?:do )?you have everything\b|\bwhere(?:'?s| is) the (?:contract|agreement|invoice)\b|\bsummary of (?:all |the )?(?:amounts?|payments?|everything)\b[^?]{0,40}\bpaid\b|\bbalance (?:owed |due |outstanding )?(?:is )?(?:now )?zero\b|\bnothing (?:further|else|more) is (?:owed|outstanding|due)\b|\bhas \w+ paid the full\b|\b(?:have|has) both payments\b[^?]{0,30}\breceived\b|\bconfirm receipt of both payments\b|\b(?:are )?we(?:'re| are)? all square\b|\ball squared? (?:up|away)\b|\bwhere (?:are|do) we (?:at|stand|up to)?\b|\bwhere (?:are things|is (?:this|it) (?:at|up to))\b|\bwhat(?:'s| is) the (?:status|latest|state of play)\b|\bwhat (?:exactly )?are we (?:still )?waiting (?:on|for)\b|\bwhat (?:else |exactly )?do you (?:still )?need\b|\bwhat(?:'s| is) (?:still |else )?(?:missing|outstanding|left|needed|open)\b|\banything (?:else |still |more )?(?:you need|outstanding|missing|needed|open|to pay|owing)\b|\b(?:closing |full |quick )?status (?:summary|update|report)\b|\bare we (?:all )?(?:square|set|good|done)\b|\bhow much is (?:still )?(?:outstanding|left|owed|due)\b|\bdo your records agree\b|\bwhat (?:exactly |else )?are you (?:still )?missing\b|\b(?:fully |all )?closed out\b|\b(?:is|are|deal is|that) (?:\w+ ){0,4}(?:complete|finished|wrapped up)\b[^.?!]{0,30}\bpaid\b|\bboth payments received\b|\bstatement of account\b|\baccount statement\b|\b(?:payment|account) summary\b|\bsummary of (?:payments|the account|what (?:has been|is) paid)\b|\bwhat(?:'s| is) (?:the )?next step|\bwhat happens next\b|\bnothing is outstanding\b|\bstill (?:need|waiting on) (?:anything|something) from (?:us|me|our side)\b/

/** "I want to speak to Maya directly", "can I talk to a real person?" */
export const DIRECT_ASK = /\b(?:speak|talk|deal|communicate|work) (?:to|with) (?:maya|her|him|you|the creator|a (?:real |actual )?(?:human|person)|someone real|an actual (?:human|person)) (?:directly|herself|himself|personally|in person)\b|\b(?:speak|talk) (?:directly )?(?:to|with) (?:a|an) (?:real |actual )?(?:human|person)\b|\b(?:speak|talk|deal) directly (?:to|with) (?:maya|her|him|you|the creator)\b/i

export function answerQuestions(questions: Question[], creator: Creator, ratesCovered: boolean, terms: FullTerms | null = null, agreed = false, progress: { detailsComplete?: boolean, revisionsUsed?: number, depositPaid?: boolean, status?: string | null, contractSigned?: boolean, final?: boolean, spread?: number, legalName?: string, postDates?: string[] } = {}): Answer[] {
  const me = creator.voice !== 'representative'
  const l = creator.policy.limits
  const d = creator.policy.defaults
  const r = creator.policy.rateCard
  const faq = (q: string): string | null => {
    const l = q.toLowerCase()
    for (const f of creator.faq ?? []) if (f.about.some(p => new RegExp(`(?<![a-z])${p.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`).test(l))) return f.text
    return null
  }
  let answeredOwn = false
  const seenFaq = new Set<string>()
  return questions.map((question) => {
    {
      const ql = question.text.toLowerCase()
      // "can you hold the price until Friday while I get sign-off?"
      if (!agreed && ratesCovered && /\bhold (?:the |that |this |your )?(?:price|quote|rate|offer)\b/.test(ql)) return { question, text: 'Yes: the quote stands while you get sign-off.' }
      // "do you require a deposit?"
      if (!agreed && /\b(?:require|need|take|ask for|charge|want)\b[^?]{0,20}\b(?:a |any )?(?:deposit|upfront payment|payment upfront|money upfront)\b/.test(ql) && !/negotiable|flexible|waive|skip|without/.test(ql)) return { question, text: `On a deposit: yes, ${(terms?.upfrontPct ?? creator.policy.defaults.upfrontPct)}% of the fee is due upfront on signing, and the balance net ${terms?.netDays ?? creator.policy.defaults.netDays} from invoice.` }
      // "do you allow whitelisting?"
      if (!agreed && /\b(?:allow|offer|do|permit|open to|ok with|okay with)\b[^?]{0,20}\b(?:whitelist\w*|allowlist\w*|spark ads?)\b/.test(ql) && !/free|includ|no (?:extra )?(?:cost|charge)/.test(ql)) return { question, text: `On whitelisting: yes, Spark Ads access is available. It is priced by duration, up to ${days(creator.policy.limits.maxSparkDays)}; tell me how long you would want and I will quote it.` }
      // "I can't find the contract. Can you resend?"
      if (agreed && question.category === 'contract' && /\b(?:re-?send|send the agreement again|another copy|copy of)\b/.test(ql) && /\b(?:contract|agreement|paperwork|signed copy)\b/.test(ql))
        return { question, text: 'On the agreement: I will send a copy over again.', tell: true }
      // "is tax included? do you charge GST?": the quote does not answer that, and how tax applies is the creator's to say
      if (/\b(?:is|are|does|do|will|would|plus|incl\w*|charg\w+|add\w*|on top)\b[^?]{0,40}\b(?:tax(?:es)?|vat|gst|hst)\b|\b(?:tax(?:es)?|vat|gst|hst)\b[^?]{0,30}\b(?:includ\w+|on top|extra|added|charged)\b/.test(ql) && !/\b(?:w-?9|w-?8|tax form|tax id|vat (?:number|id)|invoice)\b/.test(ql))
        return { question, text: 'On tax: the figures are the fee itself. I will confirm how tax applies and come back to you on that.', tell: true }
      // "the deposit may arrive in 2 weeks. Can you start anyway?": whether to start before the money is in is the creator's call
      if (agreed && /\b(?:start|begin|get started|go ahead|get going|film|shoot|post)\b[^?]{0,30}\b(?:anyway|regardless|in the meantime|before (?:the |our )?(?:deposit|payment|money|funds)|without (?:the |our )?(?:deposit|payment)|while (?:we|you) wait)\b/.test(ql))
        return { question, text: 'On starting before the upfront payment is in: the agreement has that payment first, so let me confirm whether I can begin ahead of it and come back to you.', tell: true }
      // "who owns the content after the usage period ends?"
      if (/\bwho (?:owns|will own|keeps|holds|has)\b[^?]{0,40}\b(?:content|videos?|footage|rights|copyright|ip)\b|\bownership of the (?:content|videos?|footage)\b|\bwhat happens (?:to the (?:content|videos?) )?(?:after|when|once) the (?:usage|licen[cs]e)\b/.test(ql) && !/\b(?:we|brand) (?:own|owns|will own|would own|to own|get ownership|take ownership)\b|buy ?out|transfer|assign|work[- ]for[- ]hire/.test(ql)) {
        if (answeredOwn) return { question, text: '' }
        answeredOwn = true
        return { question, text: `${me ? 'I keep' : creator.handle + ' keeps'} ownership of the content throughout. Usage rights are a licence for the agreed period; when it ends, the content is no longer used in new ads or posts unless the licence is extended.` }
      }
      // "Can't do without exclusivity. What's the max you can do?": the limit on the right in question
      if (!agreed && /\b(?:max(?:imum)?|longest|most)\b[^?]{0,25}\b(?:you|u)(?:'d| would| can| could)?\b[^?]{0,12}\b(?:do|offer|go|give|allow|agree to)\b|\bhow long (?:can|could|will|would) (?:you|u) (?:do|offer|go|give|allow)\b/.test(ql) && !/\b(?:price|fee|budget|discount|rate|videos?|revisions?|rounds?)\b|\$/.test(ql)) {
        const L = creator.policy.limits
        const inTerms = terms ? ([['exclusivity', terms.exclusivityDays], ['usage', terms.usageRightsDays], ['spark', terms.sparkAdsDays]] as const).filter(x => x[1] > 0).map(x => x[0]) : []
        const which = /exclusiv/.test(ql) ? 'exclusivity' : /usage|rights|licen/.test(ql) ? 'usage' : /spark|whitelist|\bads\b/.test(ql) ? 'spark' : inTerms.length === 1 ? inTerms[0]! : null
        if (which === 'exclusivity') return { question, text: `On exclusivity: the longest I can offer is ${L.maxExclusivityDays} days.` }
        if (which === 'usage') return { question, text: `On usage rights: the longest I can offer is ${L.maxUsageDays} days.` }
        if (which === 'spark') return { question, text: `On Spark Ads access: the longest I can offer is ${L.maxSparkDays} days.` }
      }
      // "Can we get a receipt?": the creator's own standing answer if there is one, otherwise a plain yes
      if (/\b(?:receipt|proof of payment|payment confirmation|paid invoice)\b/.test(ql) && !/\bw-?9\b|tax form|vendor form/.test(ql)) {
        const f = faq(question.text)
        if (f !== null) return { question, text: f }
        if (agreed) return { question, text: 'On the receipt: yes, I will send one once the payment has landed.', tell: true }
      }
      if (/\bwhy\b[^?]{0,50}\b(?:legal name|company name|signer|signatory|who (?:signs|is signing)|sign\w* (?:details|info\w*)|(?:their|the|an?) e-?mail)\b/.test(ql))
        return { question, text: 'On why I ask: the agreement names the company as the contracting party and is sent to the person signing by email, so I need the legal name, the name of the signer and their email address to prepare it.' }
      if (/\bwhy\b[^?]{0,60}\b(?:charg\w+|pay|cost|extra|fee|free)\b[^?]{0,60}\busage\b|\bwhy\b[^?]{0,30}\busage\b[^?]{0,40}\b(?:extra|cost|charg\w+|separate|not (?:included|free))/.test(ql))
        return { question, text: 'On usage rights: the fee for the videos covers making them and posting them on my own channel. Usage rights are a separate licence for you to run the content on your channels and in ads, so they are priced on top. A package without usage rights is available if you would rather keep the fee down.' }
      if (!agreed && ratesCovered && /\b(?:final|best|lowest|bottom[- ]line|rock[- ]bottom) (?:number|figure|price|offer|rate|quote)\b|\bbottom line\b|\b(?:lowest|least|minimum|cheapest) (?:(?:that )?(?:you|u)(?:'d| would| can| could| will|'ll)?|i can get you to) (?:go|do|take|accept|offer|charge)\b|\bhow low (?:can|could|would|will) (?:you|u) go\b/.test(ql))
        return { question, text: progress.final ? 'On price: this is as far as I can go for this package. A smaller package would bring the total down, if that helps.' : 'On price: the quote here is for exactly this package. If there is a figure you need to land on, tell me and I will see what I can fit to it.' }
      // "can you mention the 20% launch discount in the video?": their offer to her audience, not a discount on the fee
      if (/\b(?:mention|include|say|add|share|plug|promote|talk about|call out)\b[^?]{0,40}\b(?:discount|promo|coupon|launch offer|sale)\b[^?]{0,40}\b(?:in|on|during|at the end of) (?:the |your |each |every )?(?:video|videos|vid|content|caption|post|tiktok)/.test(ql))
        return { question, text: 'Yes, I can mention a discount or code in the video and the caption; send the exact wording along with the brief.' }
      // contract points from the brand's legal side: the creator settles each one
      if (question.category === 'contract' && /\bredlin\w+|\bkill fee\b|\bclause\b|\bprovision\b|\bowns? the\b|\b(?:legal|counsel|lawyers?)\b/.test(ql))
        return { question, text: `On the contract points: I will go through each of them and come back to you.${agreed ? ' Until then the terms we agreed stay as they are.' : ''}`, tell: true }
      // "do you need anything else from us before the 20th?": what is still open, whatever date it mentions
      if (agreed && progress.status && /\b(?:do|does|did) (?:you|maya|she) (?:still )?need anything (?:else|more|further)\b|\banything (?:else|more|further) (?:that )?(?:you|maya|she) needs?\b/.test(ql)) return { question, text: progress.status }
      // "can you confirm you haven't worked with any other tea brands in the last 3 months?": only the creator can vouch for that
      if (/\b(?:haven'?t|have not|has not|hasn'?t|not|never) (?:\w+ )?(?:worked|partnered|collaborated|posted|done (?:anything|work|content))\b[^?]{0,60}\b(?:other|another|competing|competitors?|rival|similar)\b|\bconflicts? of interest\b|\b(?:worked|working|partnered|partnering|deals?) with (?:any )?(?:of )?(?:our |a |direct )?(?:competitors?|competing brands?|rivals?)\b|\bcompetitors?\b[^?]{0,40}\b(?:recently|in the (?:last|past)|currently|right now|at the moment)\b/.test(ql))
        return { question, text: null }
      // "is the usage 60 days per video or from the first post?"
      if (/\busage\b|\brights\b|\bwhitelist|\bspark\b/.test(ql) && /\bper (?:video|post)\b|\beach (?:video|post)\b|\bfrom (?:the )?(?:first|each|last|date|day|when|posting|go-?live)\b|\bwhen do(?:es)? (?:it|the|they)\b[^?]{0,20}\b(?:start|begin|run from)\b|\bstarts? (?:from|on|when|counting)\b/.test(ql) && !/\$\s?\d/.test(ql))
        return { question, text: 'The usage period runs once, from the first post, and covers every video in the deal; it is not counted separately for each video.' }
      // "can you invoice us in two parts?"
      if (/\binvoic\w+ (?:us |me |it |this )?(?:in|as|into) (?:two|2) (?:parts|halves|invoices|stages|instal+ments)\b|\b(?:two|2|separate) invoices\b/.test(ql)) {
        const up = terms?.upfrontPct ?? d.upfrontPct
        if (up > 0 && up < 100) return { question, text: `Yes: invoicing is in two parts, one for the ${up}% upfront and one for the balance.` }
      }
      // "do you need a PO number on it?"
      if (/\b(?:po|p\.o\.|purchase order)\b/.test(ql) && /\b(?:need|require|want|necessary|needed|required|should (?:we|i)|do (?:we|i))\b/.test(ql) && !/\b(?:what|which|where)\b[^?]{0,20}\b(?:po|purchase order)\b/.test(ql))
        return { question, text: `${me ? 'I do not need a purchase order number on my side' : 'No purchase order number is needed on our side'}; if you use one, send it and it goes on the invoice.` }
      // "our sister brand wants to work with you too. Who should they contact?"
      if (/\bwho (?:should|can|do|would) (?:they|he|she|our \w+(?: \w+)?|the \w+ team) (?:contact|reach out to|e-?mail|write to|speak (?:to|with)|talk to|get in touch with)\b|\bbest (?:contact|person|e-?mail)\b[^?]{0,30}\bfor (?:them|that|her|him)\b/.test(ql))
        return { question, text: `They can write to ${me ? 'me' : 'us'} directly at this address.`, tell: true }
      // "we're not an LLC or anything, is that a problem?"
      if (/\bnot (?:an? )?(?:llc|ltd|inc|corporation|incorporated|registered (?:company|business)|(?:real|proper|registered) company)\b|\bsole (?:trader|proprietor)\b|\bno (?:company|business) name\b/.test(ql))
        return { question, text: 'That is no problem: the agreement can be made out to you in your own name, or to the name you trade under.' }
      // "do I tell you what to say, or do you come up with it?"
      if (/\b(?:tell|give|send) (?:you|u) (?:what to say|a script|the script|the wording)\b|\bdo (?:you|u) (?:come up with|write|make up|decide) (?:it|the script|what to say|the content|the idea|your own script)\b|\bwho (?:writes|comes up with) (?:the script|it|the content)\b/.test(ql))
        return { question, text: `${me ? 'I write and film it myself, in my own voice' : creator.handle + ' writes and films it in their own voice'}. Send me the points you want covered and anything that must or must not be said, and ${me ? 'I will work them in' : 'they will be worked in'}; you see a draft before anything is posted.` }
      // "can we add our CEO to this thread?"
      if (/\b(?:can|could|may|should|mind if) (?:we|i)\b[^?]{0,10}\b(?:add|cc|copy|loop|bring|include)\b[^?]{0,40}\b(?:(?:to|on|in|into) (?:this|the) (?:thread|email|chain|conversation)|in on this|in copy|on copy)\b|\b(?:can|could|may) (?:we|i) (?:cc|loop in)\b/.test(ql))
        return { question, text: 'Yes, of course: add anyone who needs to be on it.' }
      // "do you disclose it as an ad?", "is it marked as sponsored?"
      if (/\b(?:disclos\w+|marked|labell?ed|tagged|flagged|declared?)\b[^?]{0,30}\b(?:ad|ads|advert\w*|sponsor\w*|paid|partnership|#ad)\b|\b(?:#ad|#sponsored|paid partnership (?:label|tag|toggle)|ftc|asa)\b|\bdisclos(?:e|ure)\b/.test(ql) && !/\bnot (?:disclos|mark|label|tag)|\bwithout (?:the |a |an |any )?(?:disclos|#ad|label|tag)|\bno (?:#ad|disclosure|label)\b|\b(?:skip|drop|leave out|remove|hide) (?:the )?(?:#ad|disclosure|label|tag)\b/.test(ql))
        return { question, text: 'Yes: sponsored videos are labelled as a paid partnership, as the platform and the advertising rules require.' }
      // "do you need us to send product?", "should we ship you some samples?"
      if (!agreed && /\b(?:do (?:you|u) need|should (?:we|i)|shall (?:we|i)|do (?:we|i) (?:need|have) to|would (?:you|u) (?:need|like|want))\b[^?]{0,25}\b(?:send|ship|mail|post|provide)\b[^?]{0,25}\b(?:product|products|samples?|unit|units|one|some|it|them|items?|box|kit)\b|\bdo (?:you|u) need (?:the |a |any |our )?(?:product|samples?)\b/.test(ql) && !/\b(?:address|where)\b/.test(ql))
        return { question, text: `Yes please: ${me ? 'I film' : creator.handle + ' films'} with the product in hand, and the posting time counts from the day it arrives.` }
      // "do you do paid posts?": the rate in the reply is the answer
      if (!agreed && /\bdo (?:you|u) (?:do|take|accept|offer|work on) (?:paid|sponsored|brand(?:ed)?) (?:posts?|videos?|tiktoks?|tik toks?|reels?|content|collab\w*|partnerships?|deals?|work|ads?)\b/.test(ql) && ql.length <= 120) return { question, text: '' }
      // "what does one cost?": the rates in the reply are the answer
      if (!agreed && /^\W*(?:and |so )?(?:what|how much) (?:does|do|would|is|are) (?:one|it|they|that|those|a (?:video|post|tiktok)) (?:cost|run|go for|be)\b[^?]{0,15}\?*\s*$/.test(ql)) return { question, text: '' }
      // "is there a version of this package that fits?": the options in the reply are the answer
      if (!agreed && ratesCovered && /\bis there (?:a|any|some) (?:version|option|package|way|variant)\b[^?]{0,50}\b(?:fits?|works?|within|under|for (?:that|this|our budget))\b/.test(ql) && ql.length <= 140) return { question, text: '' }
      // "if we drop the live, what does it look like?": the re-quote is the answer
      if (!agreed && ratesCovered && /\bwhat (?:does|would|will|do) (?:it|that|this|things|the (?:price|quote|total|numbers?|package)) (?:then )?(?:look like|come (?:out )?(?:to|at)|be)\b/.test(ql) && ql.length <= 140) return { question, text: '' }
      // "what if we commit to a second campaign in June, would that get us to $2,400?": each campaign is priced when it is booked
      if (/\b(?:commit\w*|sign(?:ing)? up|guarantee\w*|promis\w+) (?:to |you )?(?:a |an |another |more |\d |two |three )?(?:second |2nd |more |further |future |follow-?up |repeat )?(?:campaigns?|videos?|deals?|collab\w*|work|bookings?)\b|\b(?:long[- ]term|ongoing|repeat|future|more) (?:work|business|campaigns?|deals?|partnership|collab\w*)\b/.test(ql) && /\b(?:would|could|does|can|will) (?:that|it|this|you|we)\b|\bdiscount|\bbetter (?:rate|price)\b|\bget us\b/.test(ql))
        return { question, text: `On a second campaign: I would be glad to do one, and I price each campaign when it is booked rather than discounting this one against it.` }
      // "can we get the performance stats after 7 days?": the figures for this campaign, not the account's averages
      if (/\b(?:stats?|statistics|analytics|insights|metrics|numbers|results|performance|report\w*|screenshots?)\b/.test(ql) && /\b(?:after (?:\d+|a|one|two|the|it|they|posting|launch|the campaign)|\d+[- ]days?|once (?:it|they|the \w+) (?:is|are|go|goes|has|have) (?:been )?live|post-?campaign|when the campaign (?:ends|is over)|at the end)\b/.test(ql) && !/\b(?:media kit|recent|average|typical|usual)\b/.test(ql))
        return { question, text: 'Yes, I can share the numbers for the content once it has been live for a while; I will confirm exactly what I can send and when.', tell: true }
      // "split the difference at $2,700?": an offer, and the reply itself is the answer
      if (!agreed && /\bsplit the difference\b|\bmeet (?:me |us |you )?(?:in the middle|half ?way)\b/.test(ql) && ql.length <= 120) return { question, text: '' }
      // "our budget is $1,500. Is there anything you can do?": the reply itself is the answer
      if (!agreed && /^\W*(?:so |and |but )*(?:is there )?(?:anything|something) (?:you|u) (?:can|could) do\b|\bany ?way (?:to|you (?:can|could)) make (?:it|this|that) work\b|\bcan (?:you|u) (?:work with (?:that|this|it|us on (?:the )?(?:price|budget)|our budget)|do anything|make (?:it|this|that) work)\b/.test(ql) && ql.length <= 90) return { question, text: '' }
      // "what if we drop the ads and just do the 2 videos?": the quote in the reply is the answer
      if (!agreed && ratesCovered && /\bwhat if we (?:just )?(?:drop(?:ped)?|remove[d]?|skip(?:ped)?|lose|lost|cut|leave out|left out|do without|did without|take out|took out)\b/.test(ql) && ql.length <= 120) return { question, text: '' }
      // "whats the cheapest option then": the options in the reply start from the smallest package
      if (!agreed && ratesCovered && /\b(?:cheapest|lowest|most affordable|smallest|least expensive|entry[- ]level)\b[^?]{0,30}\b(?:option|package|rate|price|deal|thing|one|you (?:do|offer|have))\b|\bwhat(?:'?s| is) the (?:cheapest|minimum|lowest|smallest)\b/.test(ql)) return { question, text: 'The smallest package is a single video.' }
      // "what do we actually get for 650"
      if (!agreed && terms && /\bwhat (?:do|would|will|does) (?:we|i|u|you|that|it|one|the brand) (?:actually |really |even )?(?:get|receive|include|cover)\b|\bwhat(?:'?s| is) (?:actually )?included\b/.test(ql)) {
        const extras = [terms.usageRightsDays ? `usage rights for ${terms.usageRightsDays} days` : '', terms.sparkAdsDays ? `Spark Ads access for ${terms.sparkAdsDays} days` : '', terms.exclusivityDays ? `category exclusivity for ${terms.exclusivityDays} days` : ''].filter(Boolean)
        const n = terms.videos
        return { question, text: `What the fee covers: ${n} ${n === 1 ? 'video' : 'videos'}, filmed and edited by ${me ? 'me' : creator.handle} and posted on ${me ? 'my' : creator.handle + "'s"} TikTok account; a draft to review before anything is posted, with ${terms.revisions} ${terms.revisions === 1 ? 'round' : 'rounds'} of revisions${n > 1 ? ' per video' : ''}; and posting within ${terms.turnaroundDays} days of the product arriving${extras.length ? `; plus ${extras.join(' and ')}` : ''}.` }
      }
      // after agreement: a rush is a change to the agreed timing, quoted once they say how fast
      if (agreed && terms && /\brush\b|expedit|faster turnaround/.test(ql) && !/\d+ ?(?:days?|hours?|hrs?)\b/.test(ql))
        return { question, text: `On a rush: the agreement has the content live within ${terms.turnaroundDays} days of the product arriving. A faster turnaround is available at a rush rate; tell me how many days from arrival you need and I will quote the change.` }
      // "do i pay now?"
      if (agreed && terms && !progress.depositPaid && terms.upfrontPct > 0 && /\b(?:do|should|shall) (?:i|we) pay (?:now|yet|first|up ?front|today|right away)\b|\bwhen (?:do|should|shall) (?:i|we) pay\b|\bpay (?:u|you) now\b/.test(ql)) {
        const up = Math.round(terms.totalFee * terms.upfrontPct / 100)
        return { question, text: `On paying: the upfront part, $${up.toLocaleString('en-US')}, is due once the agreement is signed, and the balance of $${(terms.totalFee - up).toLocaleString('en-US')} is due net ${terms.netDays} from invoice. I will send the payment details separately.`, tell: true }
      }
      // "can you post it by March 20?" after agreement: the date is taken up as a date and checked
      if (agreed && /\b(?:post(?:ed)?|live|up|out|publish\w*)\b[^?]{0,30}\b(?:by|before|on)\b[^?]{0,12}(?:\d{1,2}(?:st|nd|rd|th)?\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(ql) && (progress.postDates?.length ?? 0) === 0 && /\?/.test(question.text) && ql.length <= 120) return { question, text: '' }
      // "can we split the difference?" names no figure: the reply asks for one, and nothing goes to the creator
      if (!agreed && MEET_MIDDLE.test(ql) && !/\$\s?\d/.test(ql)) return { question, text: '' }
      if (/\bwho (?:signs|is signing|will sign|countersigns)\b[^?]{0,30}\b(?:your|ur|her|his|their|maya'?s|the creator'?s) (?:side|end)\b/.test(ql)) return { question, text: me ? `On my side I sign the agreement myself${creator.legalName ? ', as ' + creator.legalName : ''}.` : `On our side the agreement is signed by ${creator.legalName ?? creator.handle}.` }
      if (/\bwhat(?:'?s| is| does)? (?:a |the )?net ?\d+\b(?: mean| stand for)?|\bnet ?\d+ mean/.test(ql)) {
        const n = terms?.netDays ?? d.netDays
        return { question, text: `Net ${n} means the balance is due within ${n} days of the invoice date.` }
      }
      if (progress.spread && /\b(?:spread|spac|stagger|schedule|over (?:two|three|\d+) (?:months|weeks)|one every|all (?:four|three|two|\d+)? ?(?:post|go (?:up|live)) (?:within|at once|together))/.test(ql))
        return { question, text: `On the schedule: yes, the videos are spread out as you asked. The first goes up within ${days(terms?.turnaroundDays ?? 14)} of the product arriving and the last within ${days(progress.spread)}, and that is how the agreement will read.` }
      if (progress.legalName && /\b(?:which|what) (?:legal |company )?(?:name|entity)\b[^?]{0,60}\b(?:agreement|contract|invoice)\b|\b(?:agreement|contract|invoice)\b[^?]{0,60}\b(?:addressed|made out|issued|in the name|under) (?:to|of)?\b/.test(ql))
        return { question, text: `The agreement and the invoices are made out to ${progress.legalName}, the legal name I have on file. If that should be different, send me the name to use.` }
    }
    const q = question.text.toLowerCase()
    if (/\b(?:do|will|would) (?:you|u) need (?:anything|something|any(?: more)? (?:info|information|details?))\b[^?]{0,30}\b(?:from (?:us|me|our (?:side|end))|on our (?:side|end))|\bwhat do (?:you|u) need from (?:us|me)\b|\banything (?:else )?(?:you|u) need from (?:us|me)\b|\bwhat(?:'s| is) (?:the )?next(?: step)?s?\b/.test(q) && agreed && progress.detailsComplete === false) return { question, text: '' }
    if (/\bhow long\b[^?]{0,30}\b(?:can|could|would|will|may|do) we\b[^?]{0,20}\b(?:use|keep using|run|repost|re-?use)\b/.test(q) && !/\b(?:code|link|discount)\b/.test(q)) {
      return { question, text: terms && terms.usageRightsDays > 0
        ? `On how long you can use it: the ${agreed ? 'agreement' : 'offer'} includes usage rights for ${terms.usageRightsDays} days from the first post. Longer periods are available and priced by duration.`
        : `On how long you can use it: using the video on your own channels or site needs usage rights, which are not part of ${agreed ? 'what we agreed' : 'the current offer'}. They are priced by duration, up to ${creator.policy.limits.maxUsageDays} days, so tell me how long you need and I will quote it.` }
    }
    // "if we drop exclusivity to 90 days what are we at?": the price in the reply is the answer
    if (!agreed && terms && /\bwhat (?:are we|would we be|does that (?:come|bring us)) (?:at|to)\b|\bwhere does that (?:leave|put) us\b/.test(q)) return { question, text: '' }
    // "does the usage licence cover Meta and YouTube, or TikTok only?": about where the brand may use the videos,
    // not about where they are posted
    if (/\b(?:usage|licen[cs]e|rights)\b/.test(q) && /\b(?:meta|facebook|instagram|ig|youtube|shorts|reels|other (?:platforms?|channels?)|all (?:platforms?|channels?)|tiktok only|only tiktok|just tiktok|cross[- ]platform|which (?:platforms?|channels?))\b/.test(q) && /\b(?:cover|include|extend|appl(?:y|ies)|valid|limited|only|just|which|allow)\b/.test(q)) {
      const paid = /\b(?:paid|ads?|advertis\w+|placements?|boost\w*|whitelist\w*|dark posts?)\b/.test(q)
      return { question, text: `On the usage licence: usage rights let you post the videos on your own channels and site on any platform, with no paid spend behind them, for the agreed period. Running them as paid ads is separate: on TikTok that is Spark Ads access, priced by duration${paid ? ', and paid placements on other platforms are something I need to check before I say yes' : ''}.`, ...(paid ? { tell: 'The brand asked whether the usage licence covers paid placements on other platforms (Meta, YouTube). I said organic use on their own channels is covered and that paid use elsewhere needs your answer.' } : {}) }
    }
    // "is the 90 days counted from posting?": the licence period in the quote, not the posting window
    {
      const m = /\b(\d{1,3})[- ]days?\b[^?]{0,30}\b(?:count(?:ed|s|ing)?|start(?:s|ing)?|run(?:s|ning)?|measured|calculated|begin(?:s|ning)?)\b/.exec(q) ?? /\b(?:count(?:ed|s|ing)?|start(?:s|ing)?|run(?:s|ning)?|begin(?:s|ning)?)\b[^?]{0,30}\b(\d{1,3})[- ]days?\b/.exec(q)
      const n = m ? Number(m[1]) : 0
      if (terms && n && n !== terms.turnaroundDays && n !== terms.netDays) {
        const which = [n === terms.usageRightsDays ? 'usage rights' : '', n === terms.sparkAdsDays ? 'Spark Ads access' : '', n === terms.exclusivityDays ? 'exclusivity' : ''].filter(Boolean)
        if (which.length) return { question, text: `The ${n} days of ${which.join(' and ')} run from the first post, for all of the videos together.` }
      }
    }
    {
      // which platform, when it posts, how the whole thing works: answered from what the agreement itself says
      const bits: string[] = []
      const own = faq(q)
      if ((own === null || /tiktok|instagram|youtube/i.test(own)) && !/\bfollowers?\b|\bviews\b|\bstats\b|\bnumbers\b|\baudience\b|\bcount\b/.test(q)) {
        if (/\b(?:tiktok|tik tok)\b[^?]{0,30}\bor\b[^?]{0,30}\b(?:reels?|instagram|ig|insta|youtube|shorts|both)\b|\b(?:reels?|instagram|ig|insta|youtube|shorts)\b[^?]{0,30}\bor\b[^?]{0,30}\b(?:tiktok|tik tok)\b|\b(?:which|what) (?:platform|channel|app)s?\b/.test(q) && !/\bour (?:own )?(?:tiktok|instagram|ig|channel|page|account)\b/.test(q))
          bits.push(own ?? `On the platform: these are TikTok videos, posted on ${me ? 'my' : creator.handle + "'s"} TikTok account. Posting anywhere else is not part of this offer; if you want that as well, tell me where and I will check.`)
        if (!agreed && /\bwhen\b[^?]{0,25}\b(?:would|will|wld|could|can|does|do|might)\b[^?]{0,25}\b(?:post|go (?:up|live|out)|be (?:posted|live|up|out))\b|\bwhen (?:it|they|the (?:video|vid|content|post)s?) (?:would|will|could|can) (?:actually )?(?:post|go (?:up|live|out)|be (?:posted|live|up|out))\b/.test(q) && !progress.postDates?.length)
          bits.push(`On timing: the content goes live within ${terms?.turnaroundDays ?? 14} days of the product arriving, and a draft comes to you for review before anything is posted.`)
        if (!agreed && /\bhow (?:does|do|would|will) (?:this|it|that|these|things|the (?:whole )?(?:process|thing)|a (?:collab|partnership|deal))\b[^?]{0,20}\bwork\b|\bwhat(?:'?s| is| are) the (?:process|next steps?)\b|\bwhat happens next\b|\bhow do(?:es)? (?:we|i) (?:get )?(?:start|started|go about)\b|\bwhat do (?:you|u) need from (?:us|me|our side)\b[^?]{0,25}\b(?:start|started|going|begin|kick\w*|move forward|proceed)\b/.test(q))
          bits.push(`How it works: we settle the terms by email, I send a short agreement for both sides to sign, you ship the product, I send a draft for your review, and the content goes live within ${terms?.turnaroundDays ?? 14} days of the product arriving. Payment is ${terms?.upfrontPct ?? d.upfrontPct}% upfront with the balance due net ${terms?.netDays ?? d.netDays} from invoice.`)
      }
      if (!bits.length && /\bhow (?:do|does|would|will) (?:the )?(?:payments?|billing|invoicing|paying you|getting paid) (?:usually |normally |typically |generally )?(?:work|go|happen)\b|\bhow (?:do|does) (?:it|this|that) work (?:with|for) (?:the )?(?:payments?|money|invoic\w+)\b/.test(q))
        bits.push(`Payment is ${terms?.upfrontPct ?? d.upfrontPct}% upfront with the balance due net ${terms?.netDays ?? d.netDays} from invoice.`)
      if (!bits.length && offPlatform(q) && !/\btiktok\b[^?]{0,30}\bor\b/.test(q))
        bits.push(`On other platforms: this offer covers TikTok videos on ${me ? 'my' : creator.handle + "'s"} TikTok account only, so stories or posts elsewhere are not included, and the terms here are for the TikTok work alone.`)
      if (!bits.length && /\bwho(?:m)? (?:do|should|would|will|can) (?:we|i) (?:send|make|address|direct|pay|wire|transfer) (?:the |our |this |that )?(?:payments?|money|funds|transfer|deposit|fee)\b|\bwho(?:m)? (?:do|should) (?:we|i) pay\b|\bwho(?:m)? (?:is|should|does|will) the payment (?:be |go )?(?:made |sent |going |paid )?(?:to|out to)\b/.test(q))
        bits.push(me ? 'Payment is made to me directly, against the invoice I send; the payment details are on the invoice.' : `Payment is made to ${creator.handle} directly, against the invoice; the payment details are on the invoice.`)
      if (!bits.length && /\bright (?:e-?mail|e-?mail address|address|contact|person|place|inbox)\b/.test(q) && !/\bship|\bparcel|\bpackage|\bdeliver/.test(q))
        bits.push('Yes, this is the right address for partnerships.')
      if (bits.length) return { question, text: bits.join(' ') }
      {
        // what goes in the video (their code, tag or hashtag) and seeing it before it is posted
        const parts: string[] = []
        if (/\b(?:see|review|approve|check|look at|sign off on)\b[^?]{0,30}\b(?:script|concept|outline|storyboard|idea)s?\b|\b(?:script|concept|outline|storyboard) (?:first|before|in advance|ahead)\b/.test(q))
          parts.push(`You see a draft of ${(terms?.videos ?? 1) > 1 ? 'each video' : 'the video'} before anything is posted, with ${(terms?.revisions ?? r.includedRevisions) === 1 ? 'one round' : (terms?.revisions ?? r.includedRevisions) + ' rounds'} of revisions included. If you want a script or outline before filming as well, say so in the brief and I will confirm.`)
        if (/\b(?:mention|include|add|use|say|show|put|drop|plug|feature)\b[^?]{0,40}\b(?:discount code|promo code|coupon code|our code|the code|affiliate code|code [A-Z0-9]{3,})\b/i.test(question.text) && !/\b(?:bio|pinned?|story|stories)\b/.test(q))
          parts.push('Yes on the discount code: put it in the brief with any wording you need, and it goes in the video and the caption.')
        if (parts.length && !agreed && DEADLINE_STATED.test(q))
          parts.unshift(`On timing: content goes live within ${days(terms?.turnaroundDays ?? 14)} of the product arriving, so a fixed date depends mostly on when the product reaches ${me ? 'me' : creator.handle}.`)
        if (/\b(?:without|no|remove the|minus the) (?:the |a |any )?(?:tiktok )?watermark\b|\bunwatermarked\b|\bwatermark[- ]free\b|\b(?:video|original|source|clean|hd|4k|mp4|master) files?\b/.test(q) && !/\braw\b|\bunedited\b/.test(q))
          parts.push(`On the video file: the fee covers the video posted on my TikTok account. A clean file without the watermark is for use on your own channels, which goes with usage rights${terms && terms.usageRightsDays > 0 ? `, and ${terms.usageRightsDays} days of those are in the ${agreed ? 'agreement' : 'offer'}` : ''}. I will confirm separately how the file is delivered.`)
        if (/\braw (?:footage|files|clips)\b|\bunedited (?:footage|files|clips)\b/.test(q))
          parts.push(`On raw footage: the fee covers the finished ${(terms?.videos ?? 1) > 1 ? 'videos' : 'video'}, and raw footage is not included as standard. I will confirm separately whether it can be added.`)
        if (!agreed && /\bugc\b[^?]{0,40}\b(?:only|not posted|without posting)\b|\b(?:not|without|no need to|don'?t (?:need|have) to) (?:be )?post(?:ed|ing)?\b[^?]{0,30}\b(?:your|her|maya'?s?) (?:own )?(?:account|page|profile|tiktok|channel)\b/.test(q))
          parts.push(`On content that is not posted: what I offer here is videos posted on ${me ? 'my' : creator.handle + "'s"} TikTok account, which you can also run as ads through Spark Ads. Videos made only for your own channels and ads are a separate arrangement, and I will confirm separately whether that is possible.`)
        if (/\b(?:not|n't|never|avoid|without|no)\b[^?]{0,30}\bcompet(?:itors?|ing)\b|\bcompet(?:itors?|ing)\b[^?]{0,40}\b(?:not|n't|never|out of|off)\b/.test(q))
          parts.push('Understood on competitors: no competing products will appear in the video. Put any other dos and don\'ts in the brief and I will follow them.')
        if (parts.length) return { question, text: parts.join(' '), tell: true }
      }
      if (agreed && /\bpick (?:this|it|things|the (?:deal|campaign|collab\w*)) back up\b|\b(?:resume|restart|revive)\b/i.test(question.text)) return { question, text: '' }
      if (agreed && /\b(?:wait|oops|correction|typo|scratch that|i meant?)\b/.test(q) && /\b(?:paid|sent|wired|transferred)\b/.test(q) && (question.text.match(/\$\s?\d/g) ?? []).length >= 2)
        return { question, text: 'On the payment: thank you for the correction. I will check what has arrived against the agreed amounts and confirm.', tell: true }
      if (agreed && PAY_PROMISE.test(question.text) && !/\?/.test(question.text)) return { question, text: 'Thanks for the update on the payment, noted. I will confirm once it has landed.' }
      // "can we boost it as an ad? what would that cost?"
      {
        const BOOST = /\b(?:boost|promote|amplify|run|use)\b[^?]{0,25}\b(?:as|for|in) (?:an? |our )?(?:paid )?ads?\b|\bboost (?:it|them|this|the (?:video|post|content)s?)\b|\bput (?:some )?(?:ad )?(?:spend|budget|money) behind\b/
        if (BOOST.test(q) && !/\d/.test(q))
          return { question, text: `Yes, that is possible with Spark Ads access, which lets you run the video as a paid ad from ${me ? 'my' : 'the creator\'s'} account. It is priced by duration, up to ${days(l.maxSparkDays)}: tell me how many days of Spark Ads access you would need and I will quote it.${agreed ? ' Nothing in our agreement changes unless you ask me to add it.' : ''}` }
        if (/^(?:and |so |ok |okay )?(?:what would (?:that|it|this) (?:cost|be|run)|how much (?:would (?:that|it) (?:be|cost)|is (?:that|it)|extra|more))\b/.test(q.trim()) && q.length < 60 && questions.some(x => x !== question && BOOST.test(x.text.toLowerCase()) && !/\d/.test(x.text))) return { question, text: '' }
      }
      // "is that USD?"
      if (/\b(?:is|are|was) (?:that|this|it|those|these|the (?:price|fee|rate|quote|figure|number)s?) (?:all )?(?:in |quoted in )?(?:usd|us ?\$|us dollars?|american dollars?|dollars)\b|\b(?:what|which) currency\b|\b(?:in|is it) (?:usd|us dollars?)\s*\?|\busd or\b/.test(q) && !/\b(?:eur|euros?|gbp|pounds?|cad|aud)\b[^?]{0,20}\b(?:instead|ok|possible|pay)\b/.test(q))
        return { question, text: 'Yes, all figures are in US dollars.' }
      // "can we pay in 3 installments?"
      if (/\binstal?l?ments?\b|\bpayment plan\b|\bsplit (?:the |up the )?(?:payment|fee|invoice)\b|\bpay (?:it |this |you )?(?:in|over) (?:\d|two|three|four|several|multiple) (?:parts|payments|tranches|months|goes)\b|\bmonthly payments\b/.test(q) && !/\?[^?]*\?/.test(q)) {
        const up = terms?.upfrontPct ?? d.upfrontPct, net = terms?.netDays ?? d.netDays
        return { question, text: agreed
          ? `On paying in instalments: the schedule we agreed is ${up}% upfront and the balance net ${net}, and I have kept to that. If that is a problem on your side, tell me and I will see what can be done.`
          : `On paying in instalments: payment is in two parts, ${up}% upfront and the balance net ${net}, and I keep to that rather than splitting it further.`, ...(agreed ? { tell: true } : {}) }
      }
      // "what if the video underperforms, do we get a refund?"
      if ((/\bunderperform\w*|\b(?:doesn'?t|does not|didn'?t|fails? to|won'?t) (?:perform|convert|do well|hit|get (?:\w+ ){0,2}(?:views|traction|sales))\b|\bflops?\b|\bmoney[- ]back\b|\b(?:performance|results?|roi|sales|views?) guarantee\b|\bguarantee\w*\b[^?]{0,30}\b(?:results?|performance|roi|sales|conversions?|views|impressions|reach|clicks|\d+ ?k\b|\d{4,})\b|\b(?:minimum|min) (?:views|impressions|reach)\b/.test(q)
        || (/\brefund\w*\b/.test(q) && /\b(?:views|perform\w*|results?|sales|convert\w*|well|traction|flop\w*)\b/.test(q + ' ' + questions.filter(x => x !== question).map(x => x.text.toLowerCase()).join(' '))))
        && !/\b(?:deposit|upfront|cancel\w*|product|return\w*|shipping)\b/.test(q)) {
        return { question, text: 'On results: the fee covers making and posting the content and is not tied to how a video performs, so there is no refund or guarantee on views or sales. What I can commit to is the content itself, delivered as agreed and on time.' }
      }
      // "do you work with a manager or directly?"
      if (/\b(?:work|deal|go|negotiate|book|contract|sign|speak|talk|liaise)\w*\b[^?]{0,30}\b(?:with|through|via) (?:a |an |your |her |the )?(?:manager|agent|agency|management|rep(?:resentative)?|talent (?:manager|agency))\b[^?]{0,20}\bor\b[^?]{0,15}\b(?:direct(?:ly)?|with (?:you|her)|yourself|herself)\b|\bdirect(?:ly)?\b[^?]{0,20}\bor\b[^?]{0,30}\b(?:manager|agent|agency|management)\b|\b(?:do you|does she|are you|is she)\b[^?]{0,15}\b(?:have|use|with|represented by|signed (?:with|to))\b[^?]{0,10}\b(?:a |an )?(?:manager|agent|agency|management|talent (?:manager|agency))\b/.test(q))
        return { question, text: me ? 'I handle partnerships directly, so this thread is the right place for everything.' : `Partnerships for ${creator.handle} are handled here, so this thread is the right place for everything.` }
      // "when do you need the product by?"
      if (/\bwhen (?:do|does|did|would|will|should) (?:you|u|she|maya|we) (?:need|want|require|expect) (?:the |our |your )?(?:products?|samples?|parcel|package|shipment)\b|\bwhen\b[^?]{0,25}\b(?:need|want|require|expect)\b[^?]{0,20}\b(?:products?|samples?|parcel|package|shipment|it|them)\b[^?]{0,12}\b(?:by|shipped|to (?:arrive|ship|be (?:there|shipped|sent|with you))|sent|delivered)\b|\b(?:by when|what date|how soon|latest)\b[^?]{0,30}\b(?:ship|send|deliver|products?|samples?)\b|\bdeadline\b[^?]{0,25}\b(?:ship\w*|send\w*|products?|samples?)\b/.test(q) && !/\b(?:draft|script|invoice|contract|payment|brief)\b/.test(q)) {
        const t = terms?.turnaroundDays ?? 14
        const pd = progress.postDates
        return { question, text: pd?.length
          ? `On the product: it needs to arrive at least ${days(t)} before ${pd.length === 1 ? 'the posting date' : 'the first posting date'}, so the sooner it ships the better.`
          : `On the product: there is no fixed date. Posting is within ${days(t)} of the product arriving, so the sooner it ships, the sooner the content goes live.`, tell: agreed }
      }
      if (SHIP_DELAY.test(question.text) && !/\b(?:refund|cancel|damaged|broken|lost|wrong)\b/i.test(question.text))
        return { question, text: `On the later shipping date: that is fine. The posting window of ${days(terms?.turnaroundDays ?? 14)} runs from the day the product arrives, so a later delivery moves the posting date with it.`, tell: true }
      if (!agreed && (HANGS.test(question.text) || YES_EXCEPT.test(q) || ONLY_IF.test(question.text)) && !/\?\s*$/.test(question.text.trim()))
        return { question, text: 'On your condition: I need to check that before I can confirm, and I will come back to you on it. Everything else stands as listed.', tell: true }
      if (BONUS_OFFER.test(question.text) && !/\?\s*$/.test(question.text.trim()))
        return { question, text: `Thank you for the bonus offer: ${me ? 'I am' : creator.handle + ' is'} glad to have that on top of the fee. It sits outside the terms here, and I will confirm separately how it is recorded.`, tell: true }
      if (!agreed && /\b(?:maybe|perhaps|possibly|later|down the line)\b/.test(q) && /\bads?\b|\bboost/.test(q) && !/\d/.test(q))
        return { question, text: `On ads: Spark Ads access is available and priced by how long you want it, up to ${days(l.maxSparkDays)}. Tell me the number of days and I will add it to the quote.` }
      // "what do you suggest?" is answered by the quote itself
      if (ratesCovered && !agreed && /\bwhat (?:do|would|wld|d) ?(?:you|u|she|maya) (?:suggest|recommend|advise|propose)\b|\b(?:you|u) tell me\b|\bwhat(?:'?s| is| would be) (?:normal|typical|standard|usual|best)\b|\bany (?:suggestions?|recommendations?)\b/.test(q)) return { question, text: '' }
    }
    if (question.category === 'shipping') { const known = faq(q); if (known) return { question, text: known, tell: true } }
    // "can you resend the terms?": the terms are restated in the reply itself
    if (agreed && RECAP_Q.test(question.text)) return { question, text: '' }
    // "can we also get 30 days of usage rights?": the new quote carries it, so the quote is the answer
    if (terms && !agreed && !/\bfree\b|no (?:extra )?(?:cost|charge)|same price|\binclud/.test(q)) {
      const m = /\b(\d{1,3})[- ]?days?\b/.exec(q)
      const n = m ? Number(m[1]) : 0
      if (n && /\b(?:can|could|may) (?:we|i|you)\b|\b(?:add|get|need|want|like)\b/.test(q)
        && (/spark|whitelist/.test(q) ? terms.sparkAdsDays === n : /exclusiv/.test(q) ? terms.exclusivityDays === n : /usage|rights|licen[cs]/.test(q) && terms.usageRightsDays === n)) return { question, text: '' }
    }
    // "please tell me when arrive": the reply already says the arrival will be confirmed
    if (agreed && /\b(?:tell|let|inform|notify|update) (?:me|us) (?:know )?(?:when|once) (?:it |they |the \w+ |product |parcel )?(?:arrives?|lands?|gets there|is delivered|delivered|received|you (?:get|receive|have) it)\b/.test(q)) return { question, text: '' }
    if (agreed && PART_CANCEL.test(question.text))
      return { question, text: 'On stopping partway: I need to look at what has been delivered against what we agreed before I answer that, and I will come back to you on it.', tell: true }
    if (agreed && !/\?/.test(question.text) && CONTENT_NOTE.test(question.text))
      return { question, text: 'Noted on that, thank you. I will use it in the content.', tell: true }
    // "can we pay in three instalments?": the schedule on offer is two payments
    if (!agreed && /\b(?:two|three|four|five|six|\d) (?:equal |monthly |separate )?(?:instal?ments|payments|parts|tranches|chunks)\b/.test(q))
      return { question, text: `On paying in instalments: payment is ${d.upfrontPct}% upfront with the balance due net ${d.netDays} from invoice, so two payments rather than more.` }
    // "I left you a voice note on Instagram, did you get it?": this thread is the only place terms are settled
    if (/\bvoice ?(?:note|message|mail|memo)s?\b|\bvoicemail\b|\b(?:dm|dmed|dm'?d|messaged|message|texted|text) (?:you |u )?(?:on|via|through) (?:instagram|insta|ig|tiktok|whatsapp|facebook|messenger|linkedin)\b/.test(q) && /\b(?:did|do|have|can|could) (?:you|u)\b[^?]{0,20}\b(?:get|got|see|seen|saw|hear|heard|receive|received|check|listen|look)\b/.test(q))
      return { question, text: 'On the message you left elsewhere: I work from this email thread only, so I have not picked it up. Could you send it here in writing? That way we both have the same record.' }
    // "can you call me?": the note about keeping to email answers it
    if (/^(?:can|could|would|will) (?:you|u) (?:please |just )?(?:call|ring|phone) (?:me|us)\b/.test(q.trim()) && !/courier|driver|delivery/.test(q)) return { question, text: '' }
    if (agreed && progress.status && STATUS_Q.test(q)) return { question, text: progress.status }
    if (terms && agreed && /(?:revision|rounds?|edits)[^?]{0,40}\b(?:left|remaining|still (?:have|open))\b|(?:left|remaining)[^?]{0,20}(?:revision|rounds?)/.test(q)) {
      const left = Math.max(0, terms.revisions * Math.max(1, terms.videos) - (progress.revisionsUsed ?? 0))
      if (terms.videos >= 2) return { question, text: left > 0
        ? `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions per video, and ${left === 1 ? 'one round is' : left + ' rounds are'} still open across the videos.`
        : `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions per video, and they have all been used. Anything further I would need to ${me ? 'look at separately' : 'check with ' + creator.handle}.` }
      return { question, text: left > 0
        ? `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions, and ${left === 1 ? 'one is' : left + ' are'} still open.`
        : `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions, and ${terms.revisions === 1 ? 'it has' : 'they have'} been used. Anything further I would need to ${me ? 'look at separately' : 'check with ' + creator.handle}.` }
    }
    if ((/revisions?|re-?edits?|rounds? of (?:changes|edits|feedback)/.test(q) && /includ|come with|how many|cover|\brate\b|price|fee|offer|get\b|allow/.test(q)) || /how many (?:times|rounds|changes)\b[^?]{0,40}\b(?:changes|edits|ask|request|redo)/.test(q)) {
      const n = terms?.revisions ?? r.includedRevisions
      return { question, text: `${n === 1 ? 'One round' : n + ' rounds'} of revisions ${n === 1 ? 'is' : 'are'} included in the fee.` }
    }
    if (ratesCovered && !agreed && (/\bwhat(?:'?s| is| would be)? the (?:number|price|cost|total|damage|figure)\b|\bwhat(?:'?s| is| would| does) (?:that|it) (?:run|cost|be|come to)\b|\bwhat(?:'?s| is) the per[- ]video\b/.test(q) || /^(?:and |also |but |wait,? |so )?(?:you|u) (?:didn'?t|did not|never|haven'?t) (?:say|answer|respond|reply|address|mention)\b/.test(q))) return { question, text: '' }
    // what each part of the price comes to
    if (terms && terms.totalFee && (/\bbreak ?down\b|\bbreak (?:that|it|this|the \w+)(?: \w+)? down\b|\bitemi[sz]ed?\b|\b(?:price|cost) of each\b|\beach part\b|\bseparate(?:ly)?\b|\bhow much (?:is|are|cost|costs|does|do|for)\b[^?]{0,30}\b(?:usage|exclusiv|spark|ads|rights)/.test(q)) && (terms.usageRightsDays || terms.sparkAdsDays || terms.exclusivityDays)) {
      const priced = (n: number) => Math.min(n, r.pricedDaysCap) / 30
      const parts: [string, number][] = [[`the ${terms.videos === 1 ? 'video' : terms.videos + ' videos'}${terms.liveStreams ? ` and ${terms.liveStreams === 1 ? 'live stream' : terms.liveStreams + ' live streams'}` : ''}`, 1]]
      if (terms.usageRightsDays) parts.push([`${days(terms.usageRightsDays)} of usage rights`, r.usagePer30 * priced(terms.usageRightsDays)])
      if (terms.sparkAdsDays) parts.push([`${days(terms.sparkAdsDays)} of Spark Ads access`, r.sparkPer30 * priced(terms.sparkAdsDays)])
      if (terms.exclusivityDays) parts.push([`${days(terms.exclusivityDays)} of exclusivity`, r.exclusivityPer30 * priced(terms.exclusivityDays)])
      const sum = parts.reduce((a, p) => a + p[1], 0)
      let left = terms.totalFee
      const shown = parts.map(([name, w], i) => { const v = i === parts.length - 1 ? left : Math.round(terms.totalFee * w / sum / 5) * 5; left -= v; return `${name} ${i === 0 ? 'come to' : 'adds'} ${usd(v)}` })
      return { question, text: `Of the ${usd(terms.totalFee)}: ${shown.join('; ')}. Shorter durations bring the add-ons down in step.` }
    }
    // drafts are always shown before anything is posted
    if ((/\bdrafts?\b|\bpreview\b|\bsign[- ]?off\b|\bapprov|\b(?:see|review|watch|check|look at)\b[^?]{0,25}\b(?:video|videos|content|it|them|cut|post)\b/.test(q) && /\bbefore\b[^?]{0,40}\b(?:live|post|publish|goes? (?:up|out))|\bprior to (?:posting|publishing|going live)/.test(q))
      || /\bdo (?:we|i) get (?:to )?(?:approve|review|see|sign off)\b[^?]{0,30}\b(?:content|video|videos|draft|drafts|it|them|post)\b/.test(q)) {
      const n = terms?.revisions ?? r.includedRevisions
      return { question, text: `Yes: every video is sent to you as a draft and is only posted once you have approved it, with ${n === 1 ? 'one round' : n + ' rounds'} of revisions included${(terms?.videos ?? 1) > 1 ? ' per video' : ''}.` }
    }
    // when the payment clock starts
    if (/\b(?:counts?|counted|starts?|runs?|begins?) (?:from|on) (?:the )?(?:date of (?:the )?)?(?:invoice|posting|post|delivery|go-?live)\b[^?]*\bor\b/.test(q) || /\bnet[- ]?\d{1,3}\b[^?]{0,30}\bfrom (?:which|what) (?:day|date)\b|\bfrom (?:the )?invoice date,? (?:or )?from the day\b/.test(q) || /\bnet[- ]?\d{1,3}\b|\bpayment (?:term|period|window|clock|days)/.test(q) && /\b(?:counts?|counted|starts?|runs?|begins?|calculated|measured) (?:from|on|at|when)\b|\bfrom (?:the )?(?:invoice|posting|post|delivery|signing|go-?live)(?: date)?\b[^?]*\bor\b/.test(q)) {
      const n = terms?.netDays ?? d.netDays
      return { question, text: `Net ${n} counts from the date of the invoice for the balance, which is sent once the last video is live.` }
    }
    // "is this possible, yes or no?" straight after asking for fixed dates that are now in the terms
    if (progress.postDates?.length && /^(?:and |so |but )?(?:is|are) (?:this|that|these|those|it) (?:possible|ok|okay|feasible|doable|fine|accepted|confirmed)\b/.test(q.trim()) && q.length < 70) {
      const pd = progress.postDates
      return { question, text: `Yes: posting on ${pd.length === 1 ? pd[0] : pd.slice(0, -1).join(', ') + ' and ' + pd.at(-1)} is part of the terms, provided the product arrives at least ${terms?.turnaroundDays ?? 14} days before ${pd.length === 1 ? 'then' : 'the first date'}.` }
    }
    // "is that per video or all together"
    // "is that per video??", "is that for both?"
    if (!agreed && /\b(?:is|was) (?:that|this|it|the (?:price|fee|quote|rate|number|figure)) (?:per (?:video|vid|post|tiktok)|each|for (?:both|all|everything|the (?:two|pair|lot|whole thing))|(?:the |in )?total)\b/.test(q) || !agreed && EACH_OR_ALL.test(question.text))
      return { question, text: terms && terms.videos > 1 && !terms.usageRightsDays && !terms.sparkAdsDays && !terms.exclusivityDays ? `The $${terms.totalFee.toLocaleString('en-US')} is the total for ${terms.videos === 2 ? 'both' : `all ${terms.videos}`} videos, not a price per video.` : 'Every figure I quote is the total for the whole package, not a price per video.' }
    // "finance asked for a breakdown of the fee"
    if (!agreed && /\b(?:breakdown|break down|itemi[sz]ed?|line items?)\b/.test(q) && /\b(?:fee|price|quote|cost|rate|total|budget|number|figure|it|that)\b/.test(q) && !/\baudience|demograph|\bviews?\b|followers/.test(q)) {
      if (!terms) return { question, text: null }
      const extras = [terms.usageRightsDays ? `usage rights for ${terms.usageRightsDays} days` : '', terms.sparkAdsDays ? `Spark Ads access for ${terms.sparkAdsDays} days` : '', terms.exclusivityDays ? `category exclusivity for ${terms.exclusivityDays} days` : ''].filter(Boolean)
      const fee = `$${terms.totalFee.toLocaleString('en-US')}`
      if (extras.length) return { question, text: `On the breakdown: the ${fee} is one price for the package as a whole: ${terms.videos} ${terms.videos === 1 ? 'video' : 'videos'} with ${extras.join(', ')}. I will send a line-by-line split separately.`, tell: true }
      const each = terms.totalFee / Math.max(1, terms.videos)
      return { question, text: terms.videos > 1 && Number.isInteger(each)
        ? `On the breakdown: the ${fee} is ${terms.videos} videos at $${each.toLocaleString('en-US')} each. That covers filming, editing, posting on my TikTok account and ${terms.revisions} ${terms.revisions === 1 ? 'round' : 'rounds'} of revisions per video.`
        : `On the breakdown: the ${fee} covers ${terms.videos} ${terms.videos === 1 ? 'video' : 'videos'}: filming, editing, posting on my TikTok account and ${terms.revisions} ${terms.revisions === 1 ? 'round' : 'rounds'} of revisions${terms.videos > 1 ? ' per video' : ''}.` }
    }
    // "is the offer still valid?": the closing line of the reply says it stands
    if (!agreed && ratesCovered && /\b(?:offer|quote|price|proposal|deal|that)\b[^?]{0,20}\bstill (?:valid|good|stand\w*|open|available|on the table|on offer)\b|\bstill (?:honou?r|hold)\b/.test(q)) return { question, text: 'Yes, it is.' }
    if (/\bper (?:video|vid)\b[^?]{0,25}\b(?:or|vs)\b[^?]{0,25}\b(?:all together|altogether|total|for (?:both|all|everything)|the lot|everything)\b|\b(?:total|all together|altogether)\b[^?]{0,25}\bor\b[^?]{0,15}\bper (?:video|vid)\b/.test(q)) return { question, text: 'Every figure I quote is the total for the whole package, not a price per video.' }
    // when drafts arrive
    if (/\bdrafts?\b/.test(q) && /\bwhen|eta\b|how (?:long|soon)|dunno|don'?t know/.test(q) && !/\bpost(?:ed|ing)? date/.test(q)) return { question, text: `A draft comes to you for review before anything is posted, and the content goes live within ${terms?.turnaroundDays ?? 14} days of the product arriving, so drafts reach you inside that window. ${me ? 'I will come back to you with' : 'I have asked ' + creator.handle + ' for'} a firmer date.`, tell: true }
    // "can she commit to fixed posting dates?" once the dates are in the terms
    if (progress.postDates?.length && /\bfixed (?:posting )?dates?\b|\bcommit to (?:the |those |these )?(?:posting )?dates?\b|\bconfirm the posting dates?\b/.test(q)) {
      const pd = progress.postDates
      return { question, text: `Yes: posting on ${pd.length === 1 ? pd[0] : pd.slice(0, -1).join(', ') + ' and ' + pd.at(-1)} is part of the terms, provided the product arrives at least ${terms?.turnaroundDays ?? 14} days before ${pd.length === 1 ? 'then' : 'the first date'}.` }
    }
    // "do we have a deal?": the reply itself says so
    if (/^(?:so |and |then )?(?:do|have) we (?:have|got) a deal\b|^(?:so )?(?:is it|is that|are we) (?:a deal|agreed|done)\b|^deal\?/.test(q.trim())) return { question, text: '' }
    // posting on named calendar dates: taken down, and tied to when the product arrives
    {
      const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
      const dates = [...question.text.matchAll(new RegExp(`\\b(${MONTH})\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH})\\b`, 'gi'))]
        .map(m => { const mon = (m[1] ?? m[4])!; const full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].find(x => x.toLowerCase().startsWith(mon.toLowerCase().slice(0, 3)))!; return `${full} ${m[2] ?? m[3]}` })
      if (dates.length && (dates.length >= 2 || /\b(?:post(?:s|ed|ing)?|go(?:es|ing)? live|publish(?:ed)?) on\b/.test(q)) && /\bpost(?:s|ed|ing)?\b|\bgo(?:es|ing)? live\b|\bpublish|\bvideo \d\b/.test(q) && !/\bpa(?:y|id)|invoice|ship|deliver|sign\b/.test(q)) {
        const t = terms?.turnaroundDays ?? 14
        const list = dates.length === 1 ? dates[0]! : dates.slice(0, -1).join(', ') + ' and ' + dates.at(-1)
        // the usage window against those dates: it runs from the first post
        if (terms && terms.usageRightsDays > 0 && /\b(?:usage|rights|licen[cs]e|days)\b[^?]{0,40}\bstart|\bstart\w*\b[^?]{0,40}\b(?:usage|rights|licen[cs]e)\b/.test(q)) return { question, text: `The ${terms.usageRightsDays} days of usage rights run from the first post, for all of the videos together, so they start on ${(progress.postDates ?? dates)[0]}.` }
        if (progress.postDates?.length && dates.every(d => progress.postDates!.includes(d))) return { question, text: `Yes: posting on ${list} is part of the terms, provided the product arrives at least ${t} days before ${dates.length === 1 ? 'then' : 'the first date'}.` }
        return { question, text: `On posting on ${list}: I have noted ${dates.length === 1 ? 'that date' : 'those dates'}${me ? '' : ` and passed ${dates.length === 1 ? 'it' : 'them'} to ${creator.handle}`}. ${me ? 'My' : 'Our'} terms are posting within ${t} days of receiving the product, so ${dates.length === 1 ? 'it works' : 'they work'} as long as the product arrives at least ${t} days before ${dates.length === 1 ? 'then' : 'the first one'}.`, tell: true }
      }
    }
    // a reference to put on the invoice is taken down and passed on
    if (/\bpo\b|purchase order/.test(q) && (!/\?/.test(q) || /\b(?:confirm|noted|have|got|received|include|put|add)\b/.test(q))) {
      const ref = /\b(PO-[\w-]*\d[\w-]*)|\b(?:PO|P\.O\.|purchase order)(?: number| no\.?| ref(?:erence)?)?(?: for this \w+)?(?: is|:)?\s*#?\s*((?=[\w-]*\d)[A-Z0-9][\w-]+)/i.exec(question.text)
      const po = (ref?.[1] ?? ref?.[2])?.replace(/[-.,;]+$/, '')
      return { question, text: po ? `Noted: purchase order ${po}. ${me ? 'It will go on the invoice.' : `I have passed it to ${creator.handle} so it goes on the invoice.`}` : `Noted on the purchase order reference. ${me ? 'It will go on the invoice.' : `I have passed it to ${creator.handle} so it goes on the invoice.`}`, tell: true }
    }
    if (!agreed && /\bfor the price of\b|\b(?:buy|get) (?:one|two|\d) get (?:one|\d)\b|\b(?:throw|add) in (?:a|an|one|another|an extra)\b[^?]{0,30}\b(?:free|no (?:extra )?(?:cost|charge))\b|\b(?:a|an|one|another|the) (?:third |second |fourth |extra |additional |bonus |\d(?:st|nd|rd|th) )?(?:video|post|clip|tiktok|one)\b[^?]{0,20}\b(?:for free|free of charge|as a (?:bonus|freebie|gift)|at no (?:extra |additional )?(?:cost|charge)|on the house)\b/.test(q)) {
      return { question, text: `On an extra video at no cost: I cannot include one for free, as each video is priced into the package. ${ratesCovered ? 'I am glad to quote a larger package if you would like to compare.' : 'Tell me how many videos you have in mind and I will quote it.'}` }
    }
    // working for product alone is not on offer: partnerships are paid
    if (/\b(?:product|gifted|gifting|barter|samples?)\b[^?]{0,40}\b(?:only|alone|instead of (?:a |the |any )?(?:fee|payment|cash|money)|in (?:exchange|return)|no (?:fee|payment|cash))\b|\bin (?:exchange|return) for (?:the |a |an |our |free |some )?(?:\w+ )?(?:product|set|kit|samples?|unit|bundle)|\b(?:unpaid|for free|free of charge|without (?:a |any )?(?:fee|payment))\b/.test(q) && !/shipping|deliver/.test(q)) {
      return { question, text: `A product-only collaboration is not something I can offer: ${me ? 'my partnerships' : 'partnerships with ' + creator.handle} are paid.${terms?.productValue && !agreed ? ' The product you send does count toward the package, as the quote shows.' : ''}` }
    }
    if (!agreed && /discount|cheaper|money off|\boff\b|better (?:price|rate|deal)|lower (?:price|rate|fee)|reduc\w+/.test(q) && /upfront|up front|up-front|in advance|pay (?:it |everything |the (?:full|whole) (?:amount|fee) |all |it all )?(?:in full|early|at once|immediately)/.test(q)) {
      return { question, text: `There is no discount for paying in full upfront: the fee is the same either way, so the usual split of ${d.upfrontPct}% upfront and the balance net ${d.netDays} stays available.` }
    }
    if (!agreed && /discount|cheaper|better (?:price|rate|deal)|lower (?:price|rate|fee)|deal on|price break|customer deal/.test(q) && /bulk|volume|for (?:doing |booking |taking )?(?:\d|two|three|four)\b|returning|more (?:videos|vids|posts|content)|multiple|several|\b(?:\d+|two|three|four|five|six|seven|eight|ten) (?:videos|vids|posts|tiktoks|reels)|package|bundle|long[- ]term|retainer|ongoing|repeat|monthly|series/.test(q)) {
      return { question, text: `There is no fixed volume discount; each package is priced as a whole. ${ratesCovered ? 'The quote here is for the package as you have described it, and I am glad to price a different number of videos if you want to compare.' : 'Tell me how many videos you have in mind and I will quote it.'}` }
    }
    if (!agreed && ratesCovered && /\bdiscount|\d ?% (?:off|less)|\bnon-?negotiable\b|(?:absolute|bare|very) minimum|minimum (?:you|u|she|maya)|rock[- ]bottom|the lowest\b|lowest (?:she|you|maya)|best (?:price|rate|offer|you can)|lowest (?:price|rate)|wiggle room|room (?:to move|to negotiate|on (?:the |your )?(?:price|fee|rate))|flexib\w+ on (?:the |your )?(?:price|fee|rate|budget)|(?:price|fee|rate|that|this|it) (?:is |be )?negotiable|\bnegotiable\b|come down|any movement on/.test(q)) {
      return { question, text: progress.final
        ? 'On price: this is as far as I can go for this package. A smaller package would bring the total down, if that helps.'
        : 'On price: the quote here is for exactly this package. If there is a figure you need to land on, tell me and I will see what I can fit to it.' }
    }
    // whose paperwork is used, and what happens on cancellation, are the creator's to decide
    if (/\b(?:our|my|the brand'?s?) (?:own |standard |usual )?(?:contract|agreement|template|paper(?:work)?|terms|msa)\b|\bsign ours\b|\brefund|\bcancel|kill fee|pull out|terminat|\bunderperform|guarantee/.test(q)) return { question, text: null }
    if (/\b(?:deposit|upfront|up front)\b[^?]*\b(?:negotiable|flexible|fixed|firm|required|mandatory|set in stone)\b/.test(q)) return { question, text: null }
    if (terms && agreed && /\b(?:deposit|upfront|up front)\b/.test(q) && /how much|what(?:'s| is| was)|amount|in dollars|confirm (?:the|that)/.test(q) && !/when|due|negotiable|flexible/.test(q)) {
      const up = Math.round(terms.totalFee * terms.upfrontPct) / 100
      return { question, text: `The upfront payment is ${usd(up)}, which is ${terms.upfrontPct}% of the ${usd(terms.totalFee)} fee, and the balance is ${usd(terms.totalFee - up)}.` }
    }
    // invoices, tax and how the money travels are the creator's to answer
    if (/\binvoices?\b|\bvat\b|\bgst\b|\bhst\b|\btax\b|\bw-?9\b|\bnip\b|netto|swift|iban|bank (?:details|transfer)/.test(q) && !/still owe|how much|when (?:is|does|will|must|do|should)|due\b|deadline|days\b/.test(q)) return { question, text: null }
    if (terms && agreed && /(?:till|until|by) when|when (?:must|do|should) we pay|payment deadline|days (?:from|after) (?:the )?invoice|balance (?:is |was )?due|when(?:'?s| is| will) the (?:balance|rest|final payment|second half|payment) (?:be )?due/.test(q)) return { question, text: `The balance is due net ${terms.netDays} from invoice: ${terms.netDays} days from the date on the invoice for the balance, which goes out once the last video is live.` }
    if (agreed && progress.detailsComplete && ((/\b(?:contract|agreement)\b/.test(q) && /when|receive|get|send|sent|did you (?:get|receive)|have (?:you|them)|on file|missing/.test(q)) || /what (?:exactly |else )?is (?:still )?missing|(?:signing )?details already|what (?:else )?do you (?:still )?need/.test(q))) {
      return { question, text: progress.status ?? (progress.contractSigned ? 'The agreement is signed, and nothing more is needed on the paperwork.' : `I have the signing details, thank you, and nothing is missing. ${me ? 'I am giving the agreement a final review' : creator.handle + ' is reviewing the agreement'} and it will go to the signer by email.`) }
    }
    if (agreed && progress.status && /still owe|left to pay|owe you|outstanding|remaining (?:balance|amount)|how much (?:is|was) (?:left|the balance)/.test(q)) return { question, text: progress.status }
    if (terms && /still owe|left to pay|owe you|outstanding|remaining (?:balance|amount)|how much (?:is|was) (?:left|the balance)/.test(q)) {
      const up = Math.round(terms.totalFee * terms.upfrontPct) / 100
      return { question, text: terms.upfrontPct > 0 && terms.upfrontPct < 100
        ? `The fee is ${usd(terms.totalFee)} in total: ${usd(up)} upfront and a balance of ${usd(terms.totalFee - up)}, due net ${terms.netDays} from invoice.`
        : `The fee is ${usd(terms.totalFee)} in total.` }
    }
    if (terms && /\bdraft\b/.test(q) && /when|how (?:soon|long)|what date|by what/.test(q)) {
      return { question, text: `A draft comes to you for review before anything is posted, and the content goes live within ${days(terms.turnaroundDays)} of the product arriving.` }
    }
    if (/\b(?:do|does|can|could|would|will)\b[^?]{0,30}\b(?:lives?|live ?streams?|go live with)\b/.test(q) && /\blives\b|live ?stream|\ba live\b|\bdo(?:es)? (?:she |maya |you )?(?:do )?live\b/.test(q) && !/\b(?:go|goes|went|be|been) live\b/.test(q)) {
      return { question, text: l.maxLiveStreams > 0 ? 'Yes, live streams are available and are priced separately from videos; tell me how many you have in mind and I will include them in the quote.' : `Live streams are not something ${me ? 'I offer' : creator.handle + ' offers'} at the moment.` }
    }
    // when a licence period starts is for the agreement to say
    if (/\b(?:when|from (?:what|which) date|on what date)\b[^?]{0,60}\b(?:usage|spark|exclusiv\w*|\d+[- ]days?|rights|licen[cs]e|clock|window|period)\b[^?]{0,60}\b(?:start|begin|run|count|end|expire)|\b(?:usage|spark|exclusiv\w*|rights|clock|window)\b[^?]{0,60}\b(?:start|begin|end|expire|run|count)s?\b/.test(q) && !/\b(?:14|product|box|parcel|unit|arriv|receiv)\b/.test(q)) {
      return { question, text: 'Usage rights, Spark Ads access and exclusivity each run from the first post for the agreed number of days, so the end dates follow from the posting date.' }
    }
    if (terms && /\b(?:spark|ads?|usage|rights|exclusiv\w*)\b/.test(q) && /\b(?:start|begin|count|run)\b/.test(q) && /\bwhen|from\b/.test(q)) {
      return { question, text: 'Usage rights, Spark Ads access and exclusivity each run from the first post for the agreed number of days, so the end dates follow from the posting date.' }
    }
    if (terms && /\b(?:\d+ days|turnaround|posting|deadline|clock)\b[^?]{0,50}\b(?:start|begin|count|run)\b[^?]{0,50}\b(?:receiv|arriv|box|parcel|product|unit|today|sign)/.test(q)) {
      return { question, text: `The ${days(terms.turnaroundDays)} for posting count from the day the product arrives.` }
    }
    if (terms && agreed && /\bexclusiv\w*\b/.test(q) && /\b(?:is there|any|did we|do we have|includ|yes or no|part of)\b/.test(q) && !/\badd\b|\bextend|how much|cost|price/.test(q)) {
      return { question, text: terms.exclusivityDays ? `Yes: the agreement includes category exclusivity for ${days(terms.exclusivityDays)}.` : 'No: there is no exclusivity in the agreement.' }
    }
    if (terms && /\b(?:use|run|put|post)\b[^?]{0,40}\b(?:in|as|for) (?:my|our) (?:own )?(?:paid )?ads?\b|\b(?:my|our) own ads\b/.test(q)) {
      return { question, text: terms.sparkAdsDays
        ? `Yes: the ${agreed ? 'agreement' : 'offer'} includes Spark Ads access for ${days(terms.sparkAdsDays)}, which lets you run the video as a paid ad.`
        : `Running the video as a paid ad needs Spark Ads access, and using it on your own site or channels needs usage rights. Neither is part of ${agreed ? 'what we agreed' : 'the current offer'}; both are available and priced by duration, so tell me which you want and for how long and I will quote it.` }
    }
    if (/\bcompetitors?\b|\bcompeting\b/.test(q) && /\bdefin|what counts|count as|mean by|scope|which (?:brands|products|categor)|cover/.test(q)) {
      return { question, text: `Exclusivity covers competing products in the same category as yours. If you need a narrower or wider definition written in, send me the wording and I will ${me ? 'look at it' : 'put it to ' + creator.handle}.` }
    }
    if (terms && agreed && /\b(?:revision|re-?edit|change|edit|round)s?\b/.test(q) && /\bcost\b|\bextra\b|\bcharge|\bfee\b|\bprice|how much/.test(q) && !/usage|spark|exclusiv|video(?:s)? (?:more|extra)|extra video/.test(q)) {
      return { question, text: `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions. A further round is charged at ${usd(r.extraRevisionFee)}, once ${me ? 'I have confirmed I' : creator.handle + ' has confirmed she'} can take it on.` }
    }
    if (terms && agreed && /\brevision\b[^?]{0,30}\bused\b|\buse(?:s|d)? up\b[^?]{0,30}\brevision|\bcount(?:s)? as (?:a|our|the|one) revision/.test(q)) {
      const used = progress.revisionsUsed ?? 0
      if (terms.videos >= 2) return { question, text: `The revisions are per video: ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} for each. A change to one video uses that video's round only, and the others keep theirs.` }
      return { question, text: used > 0
        ? `Yes: that is ${used === 1 ? 'one round' : used + ' rounds'} of the ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions in the agreement.`
        : `The agreement includes ${terms.revisions === 1 ? 'one round' : terms.revisions + ' rounds'} of revisions, and none has been used so far.` }
    }
    // a date to hit, or a rush: what we can say is how the timing works
    if (!agreed && /\brush\b|expedit|faster turnaround|\bsooner\b|\b(?:live|posted|up|done|ready) (?:before|by|in time)\b|in time for|before (?:the |our )?launch|\bdoable\b|\b(?:post|posting|go live|deliver|film|shoot|turn (?:it|this|them) around|have (?:it|them|this) (?:up|live|ready|done|out)) (?:by|before)\b|\bby then\b|\b(?:make|hit|meet) (?:that|the|this|our) (?:date|deadline|timeline)\b/.test(q) || (!agreed && DEADLINE_STATED.test(q))) {
      const n = terms?.turnaroundDays ?? 14
      // already at the fastest there is: the rush is in the figure shown, and there is nothing faster to offer
      if (n <= l.minTurnaroundDays) return { question, text: `On timing: this is priced with the fastest turnaround I can offer, ${days(n)} from the product arriving, and the fee shown includes the rush. The date itself depends on when the product reaches ${me ? 'me' : creator.handle}.` }
      return { question, text: `On timing: content goes live within ${days(n)} of the product arriving, so a fixed date depends mostly on when the product reaches ${me ? 'me' : creator.handle}. A faster turnaround is available at a rush rate, down to ${days(l.minTurnaroundDays)} from arrival; tell me how many days you need and I will quote it.` }
    }
    // "can you repost it at a better time?" asks the creator to post again: hers to decide
    if (/\b(?:can|could|would|will) (?:you|u|maya|she)\b[^?]{0,30}\b(?:re-?post|re-?upload|post (?:it|them|this|that|the (?:video|videos|content)) again|take (?:it|them) down and)\b/.test(q)) return { question, text: null }
    // "what's the difference between spark ads and usage rights?"
    if (/\b(?:difference|differ|distinction|vs\.?|versus|same thing|the same)\b/.test(q) && /\bspark|\bwhitelist|\bpaid ads?\b|\bboost/.test(q) && /\busage\b|\brights\b|\blicen[cs]/.test(q))
      return { question, text: 'Usage rights let you repost the video itself on your own channels and site for the agreed period. Spark Ads access lets you run my original post as a paid ad from my account, with a code I send you, for the agreed period. They are separate and each is priced by duration.' }
    // reposting is what usage rights are for: answered from the terms on the table
    if (terms && /\brepost|re-?share|repurpos|(?:use|post|share|put|embed|feature|include|show) (?:the |these |those |it |them |maya'?s? |your )?(?:videos? |vids? |content |clips? |footage )?(?:organically )?(?:on|in) (?:our|my|the|an?) (?:own |shop'?s? |store'?s? |brand'?s? |company'?s? )?(?:channels?|page|account|instagram|insta|ig|facebook|fb|youtube|feed|profile|tiktok|site|website|socials?|etsy(?: listings?| shop| page| store)?|amazon(?: listings?| page| store)?|shopify(?: store| page)?|listings?|product pages?|shop(?: page)?|store(?: page)?|homepage|landing page|(?:email )?newsletters?|emails?|blog)|include any usage/.test(q) && !/paid|ads?\b|spark|whitelist/.test(q)) {
      return { question, text: terms.usageRightsDays
        ? `Yes. The ${agreed ? 'agreement' : 'offer'} includes usage rights for ${days(terms.usageRightsDays)}, which covers reposting the content on your own channels in that period.`
        : `You may reshare the original post organically with credit. Posting the video itself on your own channels or site needs usage rights, which are not part of ${agreed ? 'what we agreed' : 'the current offer'}. They are available and priced by duration, so tell me how long you would need and I will quote it.` }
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
    if (agreed && /\b(?:fix|revision|revised|re-?edit|re-?shoot|redo|change|correction|new (?:cut|version))\b/.test(q) && /how long|when|how soon|how quickly/.test(q)) return { question, text: null }
    if (question.category === 'availability' && terms) {
      return { question, text: `Content goes live within ${days(terms.turnaroundDays)} of the product arriving.` }
    }
    if (question.category === 'payment' && /\b(?:deposit|payment|transfer|wire|money|funds)\b[^?]{0,30}\b(?:arrived?|landed|come through|came through|received|reached|shown up|show up|cleared|gone through|go through)\b/.test(q)) return { question, text: null }
    if (question.category === 'payment' && terms && /upfront|deposit|when|due|on (?:signature|signing|delivery)|after|before|net\b|terms|balance/.test(q)) {
      return { question, text: terms.upfrontPct >= 100 ? 'Payment is due in full on signing the agreement.' : terms.upfrontPct <= 0 ? `Payment is due net ${terms.netDays} from invoice.` : `The ${terms.upfrontPct}% upfront is due on signing the agreement, and the balance is due net ${terms.netDays} from invoice.` }
    }
    if (EVENT_ASK.test(q) && !agreed) {
      if (/\b(?:shoot|film|record)(?:ing)? (?:it |them |the \w+ )?(?:at|in|on) (?:our|the)\b|\bflights?\b|\btravel\b|\bairfare\b|\bhotel\b|\bon[- ]location\b|\bfly\b/.test(question.text.toLowerCase()))
        return { question, text: me ? 'On the trip: travelling to film on location is not something I can confirm in this email, so the figures here are for videos filmed at my usual setup. I will come back to you on the trip separately.' : `On the trip: travelling to film on location is not something I can confirm, so the figures here are for videos filmed at ${creator.handle}'s usual setup. I am checking with ${creator.handle} and will follow up separately.`, tell: true }
      return { question, text: me ? 'On the event: appearing in person is not something I can quote in this email, so the figures here are for the TikTok videos only. I will come back to you on the event separately.' : `On the event: an appearance in person is not something I can quote, so the figures here are for the TikTok videos only. I am confirming that with ${creator.handle} and will follow up separately.`, tell: true }
    }
    if (DIRECT_ASK.test(q) && !BOT_Q.test(q))
      return { question, text: me ? 'On speaking directly: you are dealing with me, and I approve every agreement myself before it is signed. If you would rather talk it through, tell me and I will come back to you personally.' : `On speaking directly: I have passed that on to ${creator.handle}, who will come back to you personally.`, tell: true }
    if (question.category === 'other' && BOT_Q.test(q) && /\b(?:you|u|this|am i|is (?:this|that|it)|talking|speaking|writing|bot or|human or)\b/.test(q)) {
      return { question, text: me ? 'To be upfront: I use an automated assistant to help write my partnership email, including this reply. The terms are the ones I have set, and I approve every agreement myself before it is signed.' : `I am an automated assistant that handles partnership email for ${creator.handle}. ${creator.handle} sets the terms I work to and approves every agreement before it is signed.` }
    }
    if (/who (?:signs|will sign|is signing)|legal name/.test(q)) return { question, text: null }
    // asking for numbers to be reported later is a request, not a question about today's numbers
    if (question.category === 'stats' && /\b(?:after|once|when) (?:each|the|every|it|they|a)\b|\ba (?:week|month|few days) after\b|post-?campaign|\breport(?:s|ing)?\b|\bgo(?:es)? live\b/.test(q)) return { question, text: null }
    const facts = creator.facts.filter(f => f.topic === question.category).map(f => f.text)
    // a fact that does not cover what was asked is not an answer
    if (/followers?|following|subs(?:cribers)?\b/.test(q) && !facts.some(f => /follower|subscriber/i.test(f))) return { question, text: null }
    if (/which (?:platform|channel|account)|on (?:tiktok|instagram|youtube) or/.test(q) && !facts.some(f => /tiktok|instagram|youtube/i.test(f))) return { question, text: null }
    if (facts.length) return { question, text: facts.join(' ') }
    switch (question.category) {
      case 'rates':
        return { question, text: ratesCovered ? '' : null }
      case 'usage_rights':
        if (/commission/.test(q)) return { question, text: null }
        if (terms && /\bexclusiv\w*\b/.test(q) && /\bother (?:\w+ ){0,2}brands?\b|\bcompetitors?\b|\bcompeting\b|\bexclusive to (?:us|our)\b/.test(q) && !/\bhow (?:much|long)\b|\bcost\b|\bprice\b/.test(q)) {
          return { question, text: terms.exclusivityDays > 0
            ? `On exclusivity: the ${agreed ? 'agreement' : 'offer'} includes category exclusivity for ${days(terms.exclusivityDays)}, so I will not work with competing brands in that period.`
            : `On exclusivity: the ${agreed ? 'agreement' : 'offer'} does not include exclusivity, so I stay free to work with other brands in the category. Category exclusivity is available and priced by duration, up to ${days(l.maxExclusivityDays)}; tell me how long you would want and I will quote it.` }
        }
        if (terms && /\bhow long\b[^?]{0,30}\b(?:usage|licen[cs]e|rights)\b|\b(?:usage|licen[cs]e|rights)\b[^?]{0,20}\b(?:how long|for how long|last)\b/.test(q) && !/spark|whitelist|\bads?\b|exclusiv/.test(q))
          return { question, text: terms.usageRightsDays ? `Usage rights in the ${agreed ? 'agreement' : 'offer'} run for ${days(terms.usageRightsDays)}.` : `Usage rights are not part of ${agreed ? 'what we agreed' : 'the current offer'}. They are priced by duration, up to ${days(l.maxUsageDays)}; tell me how long you would need and I will quote it.` }
        // "does that include usage rights?": what the quote on the table covers
        if (terms && !agreed && /\b(?:includ\w+|cover\w*|come with|part of)\b/.test(q) && /\b(?:that|it|this|the (?:price|fee|quote|rate|total|number|offer|package))\b/.test(q) && !/\bown(?:s|ership)?\b|perpetu|forever|buy ?out/.test(q)) {
          const spark = /spark|whitelist|allowlist|boost|paid ads?|\bads?\b/.test(q), excl = /exclusiv/.test(q)
          const have = spark ? terms.sparkAdsDays : excl ? terms.exclusivityDays : terms.usageRightsDays
          const name = spark ? 'Spark Ads access' : excl ? 'category exclusivity' : 'usage rights'
          const fee = '$' + terms.totalFee.toLocaleString('en-US')
          const mine = me ? 'my' : creator.handle + "'s"
          return { question, text: have
            ? `Yes: the ${fee} includes ${name} for ${days(have)}.`
            : `No: the ${fee} covers the ${terms.videos === 1 ? 'video' : 'videos'} posted on ${mine} TikTok account. ${name[0]!.toUpperCase() + name.slice(1)} ${excl || spark ? 'is' : 'are'} priced on top by duration; tell me how many days you need and I will quote it.` }
        }
        if (/\bowns?\b|ownership/.test(q)) return { question, text: (me ? 'I keep' : 'The creator keeps') + ' ownership of the content. Usage rights give you a licence to use it on your own channels for the agreed period.' }
        if (/spark/.test(q) && /what (?:is|are|does|do)|explain|understand|mean|need (?:it|them)/.test(q)) return { question, text: 'Spark Ads access lets you run the video as a paid ad from ' + (me ? 'my' : 'the creator\'s') + ' account for an agreed period. It is optional and priced separately, so it is only included if you ask for it.' }
        if (!/how much|price|pricing|cost|\bfee\b|rates?\b|charge|available|\boffer\b|do you (?:do|offer|sell)|can we (?:get|add|have|buy)|how long can|maximum|longest|options?\b|extra\b/.test(q)) return { question, text: null }
        return { question, text: `Usage rights, Spark Ads access and exclusivity are all available and priced by duration: up to ${days(l.maxUsageDays)} of usage, ${days(l.maxSparkDays)} of Spark Ads access and ${days(l.maxExclusivityDays)} of exclusivity.` }
      case 'payment':
        // how the money is sent is the creator's to say
        if (/paypal|venmo|zelle|\bwire\b|\bach\b|bank|payment method|how (?:do|would|should) (?:you|we|i) (?:\w+ ){0,4}(?:paid|pay you)/.test(q) && !/upfront|deposit|net \d|when\b/.test(q)) return { question, text: null }
        return { question, text: `Payment is ${d.upfrontPct}% upfront with the balance due net ${d.netDays} from invoice.` }
      case 'contract':
        if (agreed && !/\?/.test(question.text) && /\b(?:mistake|error|typo|wrong|incorrect|doesn'?t match|does not match)\b|\b(?:contract|agreement|paperwork|document) (?:says|states|lists|shows)\b/.test(q))
          return { question, text: 'On the agreement: thank you for flagging that. I will check it against the terms we agreed and send a corrected copy if it is wrong.', tell: true }
        return { question, text: agreed && progress.detailsComplete ? (progress.contractSigned ? 'The agreement is signed, and nothing more is needed on the paperwork.' : `I have the signing details, thank you, and nothing is missing. ${me ? 'I am giving the agreement a final review' : creator.handle + ' is reviewing the agreement'} and it will go to the signer by email.`) : agreed ? 'The agreement for signature comes from my side as soon as I have the signing details.' : 'Once we agree terms I send a short agreement covering deliverables, usage and payment for both sides to sign.' }
      default:
        return { question, text: null }
    }
  }).map((a) => {
    // what nothing above could answer, the creator's own standing answers may
    // a question about a clause of the contract is the creator's to answer: from what they wrote down, or in person
    const clause = /\b(?:clause|section|paragraph|article) \d|\bgoverning law\b|\b(?:which|what|whose) (?:law|jurisdiction)\b|\blaw governs\b|\bjurisdiction\b|\bindemni|\bliabilit|\bterminat|\binsurance\b|\bwarrant(?:y|ies)\b|\bconfidential|\bnda\b|\bnon-?(?:compete|disparagement|solicit)|\bmoral(?:s|ity)? clause|\blawyer\b|\battorney\b|\bcounsel\b|\bforce majeure\b|\barbitrat/i.test(a.question.text)
    if (a.text !== null && !(clause && a.question.category === 'contract')) return a
    const t = faq(a.question.text)
    if (t === null) return clause && a.question.category === 'contract' ? { ...a, text: null } : a
    if (seenFaq.has(t)) return { ...a, text: '' }
    seenFaq.add(t)
    return { ...a, text: t }
  })
}

export function topicLabel(c: QuestionCategory): string {
  return TOPIC_LABEL[c]
}
