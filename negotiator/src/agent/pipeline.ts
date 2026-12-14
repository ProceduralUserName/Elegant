/** One turn: read the email, decide, answer, write, check. */
import type { Creator } from '../domain/creator.ts'
import type { Deal } from '../domain/deal.ts'
import { decide, nudge, type Decision } from '../engine/engine.ts'
import { priceOption } from '../engine/counter.ts'
import { readWithLlm, type LlmReaderConfig } from '../llm/reader.ts'
import { reconcile, type SecondReading } from '../reader/reconcile.ts'
import { EVENT_ASK, readWithRules } from '../reader/rules.ts'
import type { ReadContext, Reading, Signal } from '../reader/types.ts'
import { answerQuestions, DIRECT_ASK, postingDates, statusText, STATUS_Q, topicLabel } from '../writer/answers.ts'
import { render, varyOpening } from '../writer/render.ts'
import { validateOutbound } from '../writer/validate.ts'

export interface Turn {
  deal: Deal
  reading: Reading
  decision: Decision
  /** The reply to send, or null when nothing should be sent. */
  email: string | null
  /** Things only the creator can answer or decide. */
  escalations: string[]
  /** What happened this turn, for the host application: deal_agreed, contract_received, product_shipped, ... */
  events: string[]
}

/** First names a brand may open with: the agent's, and the creator's from the handle or legal name. */
function ourNames(creator: Creator): string[] {
  return [creator.signoff, creator.handle.replace(/^@/, ''), creator.legalName ?? ''].map(x => /[A-Za-z]+/.exec(x)?.[0] ?? '').filter(Boolean)
}

export function readContext(deal: Deal, creator?: Creator): ReadContext {
  const lastProposal = deal.lastProposal?.map(o => ({ label: o.label, fee: o.terms.totalFee, videos: o.terms.videos, rights: !!(o.terms.usageRightsDays || o.terms.sparkAdsDays || o.terms.exclusivityDays) })) ?? null
  const agreed = deal.status === 'agreed' || deal.status === 'complete' || deal.status === 'cancelled'
  const dayKeys = ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'netDays', 'turnaroundDays'] as const
  const changed = agreed && deal.amendFloor !== null && deal.agreed && deal.lastProposal?.length === 1 ? dayKeys.filter(k => deal.lastProposal![0]!.terms[k] !== deal.agreed!.terms[k]) : []
  return { lastProposal, knownVideos: lastProposal ? null : deal.position.videos, inThread: deal.turns > 0 || lastProposal !== null, phase: agreed ? 'agreed' : 'negotiating', complete: deal.status === 'complete', agreedFee: deal.agreed?.terms.totalFee, agreedVideos: deal.agreed?.terms.videos, agreedLives: deal.agreed?.terms.liveStreams, pendingWhatIf: !!deal.whatIf, amending: agreed && deal.amendFloor !== null, workStarted: !!deal.closing && (deal.closing.contractSigned || deal.closing.productShipped || deal.closing.briefReceived || deal.closing.contentApproved || deal.closing.revisionsUsed > 0), ...(changed.length === 1 ? { amendDaysKey: changed[0] } : {}), rightAsked: deal.rightAsked ?? undefined, pendingStray: deal.pendingClarify?.find(u => u.key === 'totalFee' && u.stray && u.candidates.length === 1)?.candidates[0] ?? null, ...(creator ? { ourNames: ourNames(creator) } : {}) }
}

/** `second` is the model reader's output when there is one; without it the rules reader stands alone. */
export interface InboundOptions {
  /**
   * Hold a first email for the creator when no model reader checked it. On emails written independently of the
   * rules, the rules reader alone sorted only about two thirds correctly and took some scams for deals, so turn
   * this on whenever the service runs without the model reader.
   */
  holdUncheckedFirstContact?: boolean
  /** Hold a first email for the creator for this reason (for example: it arrived through a mailing list). */
  holdFirstContact?: string
  /**
   * The creator has looked at a held email and says it is a genuine brand message. Fraud and junk verdicts are
   * dropped, and each signal listed in `confirm` that only one reader saw is taken as real; the others are dropped.
   */
  creatorSays?: { confirm: Signal[] }
}

/** "can u send the invoice" and "can you send the invoice" are one request */
const sameAsk = (e: string) => e.slice(e.indexOf(': ') + 1).toLowerCase().replace(/\byou\b/g, 'u').replace(/\bplease\b|\bpls\b/g, '').replace(/[^a-z0-9]+/g, '')

export function handleInbound(deal: Deal, emailText: string, creator: Creator, second: SecondReading | null = null, options: InboundOptions = {}): Turn {
  if (options.creatorSays && deal.heldFirst) deal = { ...deal, heldFirst: false, turns: 0 }
  const ctx = readContext(deal, creator)
  const reading = reconcile(readWithRules(emailText, ctx), second, emailText)
  if (options.holdUncheckedFirstContact && !reading.verified && !ctx.inThread && reading.category === 'deal') {
    reading.categoryConfidence = 'low'
    reading.categoryReasons.push('other: first contact not checked by the model reader')
  }
  if (options.holdFirstContact && !ctx.inThread && reading.category === 'deal') {
    reading.categoryConfidence = 'low'
    reading.categoryReasons.push(`other: ${options.holdFirstContact}`)
  }
  if (reading.standsFirm && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !deal.agreed && deal.lastProposal && deal.position.totalFee !== null && reading.category === 'deal'
    && reading.acceptedOption === null && !reading.affirms && reading.intent !== 'reject' && reading.intent !== 'accept') {
    reading.terms.totalFee = { value: deal.position.totalFee, evidence: emailText.trim().slice(0, 160), basis: 'explicit' }
    if (reading.intent === 'other' || reading.intent === 'question' || reading.intent === 'inquiry') reading.intent = 'counter'
  }
  if (options.creatorSays) {
    reading.category = 'deal'
    reading.categoryConfidence = 'high'
    reading.categoryReasons = []
    reading.scam = []
    for (const k of reading.contested) if (options.creatorSays.confirm.includes(k) && !reading.signals.includes(k)) reading.signals.push(k)
    reading.signals = reading.signals.filter(k => k !== 'hostile' || options.creatorSays!.confirm.includes(k))
    reading.contested = []
  }
  const cur = /(?:€|\beur(?:os?)?\b)\s?\d|\d[\d,.]*k?\s?(?:€|eur\b|euros?\b)/i.test(emailText) ? 'euros' : /(?:£|\bgbp\b)\s?\d|\d[\d,.]*k?\s?(?:£|gbp\b|pounds\b|quid\b)/i.test(emailText) ? 'pounds' : /¥\s?\d|\d[\d,.]*k?\s?(?:yen|円)|\bjpy\b/i.test(emailText) ? 'yen' : /\b(?:cad|aud|nzd|sgd|hkd|chf|inr|mxn|sek|nok|dkk|pln|czk|huf|ron|aed|sar|brl|zar|php|idr|thb|krw|cny|rmb|ils|ngn|kes|jpy)\s?\d|(?:\b[car]\$|\bau?\$|₹)\s?\d|\d[\d,.]*k?\s?(?:(?:cad|aud|nzd|sgd|hkd|chf|inr|mxn|sek|nok|dkk|pln|czk|huf|ron|aed|sar|brl|zar|php|idr|thb|krw|cny|rmb|ils|ngn|kes|jpy)\b|z\u0142|kr\b|kroner\b|kronor\b|pesos?\b|rupees?\b|dirhams?\b|zloty\b|francs?\b|reais\b|lira\b|baht\b|yuan\b|shekels?\b|naira\b)/i.test(emailText) ? 'another currency' : undefined
  let fx: { amount: number, usd: number } | undefined
  {
    // a figure in another currency is never taken as dollars; with a rate on file the reply says what it comes to
    const rate = cur ? creator.policy.fx?.[cur] : undefined
    const pat = cur === 'yen' ? /(?:¥\s?(\d[\d,.]*)\s?(k|m)?(?![\d,.]*\s?(?:yen|円)))|(?:(\d[\d,.]*)\s?(k|m|万)?\s?(?:yen\b|円|jpy\b))|(?:\bjpy\s?(\d[\d,.]*)\s?(k|m)?)/i
      : cur === 'euros' ? /(?:€\s?(\d[\d,.]*)\s?(k)?)|(?:(\d[\d,.]*)\s?(k)?\s?(?:€|eur\b|euros?\b))|(?:\beur(?:os?)?\s?(\d[\d,.]*)\s?(k)?)/i
      : cur === 'pounds' ? /(?:£\s?(\d[\d,.]*)\s?(k)?)|(?:(\d[\d,.]*)\s?(k)?\s?(?:£|gbp\b|pounds\b|quid\b))|(?:\bgbp\s?(\d[\d,.]*)\s?(k)?)/i : null
    const conv = (v: number) => { const usd = v * rate!; return usd >= 200 ? Math.round(usd / 10) * 10 : Math.round(usd) }
    const found: { amount: number, text: string }[] = []
    if (rate && pat) for (const m of emailText.matchAll(new RegExp(pat.source, 'gi'))) {
      const raw = (m[1] ?? m[3] ?? m[5] ?? '').replace(/[.,]+$/, '')
      const unit = (m[2] ?? m[4] ?? m[6] ?? '').toLowerCase()
      const n = Number(/^\d{1,3}(?:[.,]\d{3})+$/.test(raw) ? raw.replace(/[.,]/g, '') : raw.replace(/,/g, ''))
      const amount = n * (unit === 'k' ? 1000 : unit === 'm' ? 1000000 : unit === '万' ? 10000 : 1)
      if (Number.isFinite(amount) && amount > 0) found.push({ amount, text: m[0] })
    }
    if (found.length && rate && reading.category === 'deal') {
      // a figure the reader took at face value is turned into dollars before anything is priced
      let used: number | undefined
      for (const f of [reading.terms.totalFee, reading.feePerVideo, reading.budgetMax]) {
        const hit = f && found.find(x => x.amount === f.value)
        if (f && hit) { used ??= hit.amount; f.value = conv(hit.amount) }
      }
      const first = found.find(x => x.amount === used) ?? found[0]!
      if (!deal.log.includes(`fx noted: ${cur} ${first.amount}`)) fx = { amount: first.amount, usd: conv(first.amount) }
      // with nothing read as a fee, the converted figure stands as what the brand has to spend
      const sent = emailText.split(/(?<=[.!?\n])\s+/).find(x => x.includes(first.text)) ?? first.text
      if (used === undefined && ctx.phase !== 'agreed' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !/\b(?:per|each|a) (?:video|post|clip)\b|\beach\b|\bdeposit\b|\bproduct\b|\bworth\b|\bretails?\b|\bpaid\b|\bsent\b|\btransfer/i.test(sent)) {
        reading.budgetMax = { value: conv(first.amount), evidence: sent, basis: 'explicit' }
        if (reading.intent === 'question' || reading.intent === 'other' || reading.intent === 'inquiry') reading.intent = 'counter'
      }
    }
  }
  // "how much is the rush?": priced at the fastest turnaround there is
  if (!deal.agreed && !reading.terms.turnaroundDays) {
    const min = creator.policy.limits.minTurnaroundDays
    const tabled = deal.lastProposal?.[0]?.terms.turnaroundDays
    const feeNamed = !!(reading.terms.totalFee || reading.feePerVideo || reading.budgetMax)
    // a standard and a rush option on the table: "no rush" picks the one, "the rush one" the other
    const lp = deal.lastProposal
    const pair = lp && lp.length === 2 && lp[0]!.terms.turnaroundDays !== lp[1]!.terms.turnaroundDays && lp[0]!.terms.videos === lp[1]!.terms.videos ? [...lp].sort((a, b) => a.terms.turnaroundDays - b.terms.turnaroundDays) : null
    const wantsRush = /\b(?:the|with(?: the)?|go(?:ing)? with(?: the)?|take the|do the|choose the|pick the|want the|need the) (?:rush|faster|fast|quick(?:er)?|express)(?: one| option| version| turnaround| delivery)?\b|\brush (?:it|please|works|is good|is fine)\b/i.test(emailText) && !reading.noRush && !/\?/.test(emailText)
    if (pair && (!reading.acceptedOption || reading.acceptedOption === 'ANY') && (reading.noRush || wantsRush) && !feeNamed) reading.acceptedOption = (reading.noRush ? pair[1]! : pair[0]!).label
    else if (reading.rushAsk && tabled !== undefined && tabled > min && !feeNamed && !reading.affirms && !reading.acceptedOption) {
      // asked about with a quote on the table: priced beside it, and the quote stays
      if (!reading.whatIf) reading.whatIf = { turnaroundDays: min }
    } else if (reading.rushAsk && feeNamed && (tabled === undefined || tabled > min)) {
      // "$700 + rush, what's the total?": the rush is wanted, so it is in the package
      reading.terms.turnaroundDays = { value: min, evidence: 'rush', basis: 'inferred' }
      if (reading.intent === 'question' || reading.intent === 'other') reading.intent = 'counter'
    } else if (reading.noRush && deal.lastProposal?.some(o => o.terms.turnaroundDays < Math.max(14, creator.policy.rateCard.rushThresholdDays))) {
      // "no rush, standard timing is fine" with a rush price on the table: back to the standard turnaround
      reading.terms.turnaroundDays = { value: Math.max(14, creator.policy.rateCard.rushThresholdDays), evidence: 'no rush', basis: 'explicit' }
    }
  }
  const result = decide(deal, reading, creator.policy)
  let { decision } = result
  const next = result.deal
  const heard: NonNullable<typeof decision.heard> = {}
  if (reading.budgetMax && decision.options.length && !next.agreed) heard.budget = reading.budgetMax.value
  else if (reading.terms.totalFee && /\bbudget\b/i.test(reading.terms.totalFee.evidence) && decision.action === 'COUNTER' && !next.agreed) heard.budget = reading.terms.totalFee.value
  if (heard.budget === undefined && reading.terms.totalFee && decision.action === 'COUNTER' && !next.agreed && decision.options.length && decision.options[0]!.terms.totalFee > reading.terms.totalFee.value) heard.offer = reading.terms.totalFee.value
  if (cur && !next.log.includes(`currency noted: ${cur}`)) { heard.currency = cur; next.log.push(`currency noted: ${cur}`) }
  if (fx && cur) { heard.fx = fx; heard.currency = cur; next.log.push(`fx noted: ${cur} ${fx.amount}`) }
  if (emailText.split(/(?<=[.!?\n])\s+/).some(s => /\b(?:went|gone|(?:is|are) (?:both |all )?(?:now|already)|are (?:both |all )?) ?live\b|\blive (?:now|since|already)\b|\b(?:is|are) (?:both |all )?(?:now |already )(?:up|posted|published|online)\b|\b(?:both|all|videos?) (?:\w+ ){0,2}(?:is|are) (?:online|posted|published) now\b/i.test(s) && !/\b(?:once|when|after|before|until|if|as soon as)\b/i.test(s))) heard.live = true
  {
    // a posting schedule the brand asked for is written into the terms, within the limit the creator allows
    const vids = decision.options[0]?.terms.videos ?? next.agreed?.terms.videos ?? next.position.videos ?? 0
    const window = decision.options[0]?.terms.turnaroundDays ?? next.agreed?.terms.turnaroundDays ?? 14
    const loose = reading.spreadEvery && vids ? reading.spreadEvery * vids : undefined
    const sp = reading.spreadDays ?? (loose && next.spreadDays && Math.abs(loose - next.spreadDays) <= next.spreadDays * 0.25 ? next.spreadDays : loose)
    const live = next.status !== 'complete' && !['IGNORE', 'HOLD', 'CLOSE', 'DECLINE', 'WAIT'].includes(decision.action)
    if (sp && live && vids >= 2 && sp > window && sp <= (creator.policy.limits.maxSpreadDays ?? 90)) {
      if (next.spreadDays !== sp) { heard.spreadNew = true; next.log.push(`posting schedule: over ${sp} days`) }
      next.spreadDays = sp
    }
    if (next.spreadDays && live && vids >= 2 && (decision.options.length || next.agreed)) heard.spread = next.spreadDays
    // a schedule longer than the creator allows is never dropped in silence: the reply says so and the creator decides
    const maxSpread = creator.policy.limits.maxSpreadDays ?? 90
    if (sp && live && vids >= 2 && sp > maxSpread && !next.agreed && decision.options.length && !next.log.includes(`posting schedule over limit: ${sp}`)) {
      next.log.push(`posting schedule over limit: ${sp}`)
      heard.spreadOver = sp
      decision = { ...decision, escalate: [...decision.escalate, `The brand asks for the videos to be posted over about ${Math.round(sp / 30)} months, longer than the ${maxSpread} days you allow. I quoted without that schedule and said I would confirm it. Decide whether it works.`] }
    }
  }
  {
    // fixed posting dates the brand names go into the terms as asked, tied to the product arriving in time
    const named = postingDates(emailText)
    const vids = decision.options[0]?.terms.videos ?? next.agreed?.terms.videos ?? next.position.videos ?? 0
    const live = next.status !== 'complete' && !['IGNORE', 'HOLD', 'CLOSE', 'DECLINE', 'WAIT'].includes(decision.action)
    if (live && named.length >= 1 && named.length <= Math.max(vids, 1) && (named.length >= 2 || /\b(?:post(?:s|ed|ing)?|go(?:es)? live|publish(?:ed)?) on\b|\bfixed date/i.test(emailText))) {
      if ((next.postDates ?? []).join('|') !== named.join('|')) { heard.datesNew = true; next.log.push(`posting dates: ${named.join(', ')}`) }
      next.postDates = named
    }
    if (next.postDates?.length && live && (decision.options.length || next.agreed)) heard.dates = next.postDates
  }
  // the brand had to repeat itself, or corrected something we had wrong: the reply opens by owning it
  {
    const low = emailText.toLowerCase().replace(/[‘’]/g, "'")
    if (/\b(?:is|was) (?:any(?:one|body)|someone|a (?:person|human)) (?:even |actually |really )?(?:reading|looking at|checking) (?:these|this|my|our)\b|\b(?:for the |the )?(?:second|2nd|third|3rd|fourth|4th|fifth|5th|last|umpteenth|nth) time\b[^.?!\n]{0,40}\b(?:i|we|ask\w*|sen[dt]\w*|said|tell\w*|told)\b|\b(?:i|we)(?: have|'ve)? (?:just |already |literally )+(?:said|told|sent|answered|gave|given|explained|wrote|written|confirmed|mentioned)\b|\bas (?:i|we) (?:already |just )?(?:said|wrote|mentioned|explained|told you)\b|\bhow many times\b|\bnot what i (?:asked|said)\b|\bdid (?:you|u|anyone) (?:even |actually )?read\b|\b(?:i|we) (?:keep|kept) (?:asking|saying|telling|sending)\b|\bstill (?:no|not an?) answer\b|\b(?:you|u) (?:keep|kept) asking\b|\bagain[,:]? (?:i|we|my|our|it is|it's|the)\b[^.?!\n]{0,60}\b(?:said|told|sent|is|are|was)\b/.test(low)) heard.annoyed = 'repeat'
    else if (/\b(?:that is|that's|thats|this is|it is|it's|you have (?:it|that|this)|you've got (?:it|that|this)|you got (?:it|that|this)|which is|you are|you're|your (?:record|records|summary|recap|email|note|numbers?|figures?|terms) (?:is|are|has|have)(?: it| that)?) (?:simply |just |completely |all |plain )?(?:wrong|incorrect|not right|not correct|mistaken|not what we agreed|not what was agreed|not what i said|not what we said)\b|\b(?:small |one |quick |a )?correction\s*[:,–-]|\bto correct (?:that|this|you|the record|your)\b|\byou (?:have|'ve|wrote|put|listed|recorded|said)\b[^.?!\n]{0,60}\b(?:but|when) (?:it|that|we|i)\b[^.?!\n]{0,30}\b(?:is|was|should be|agreed|said)\b|\bi never (?:said|agreed|asked)\b|\bwe never (?:said|agreed|asked)\b/.test(low) && !reading.signals.includes('revision_request')) heard.annoyed = 'correction'
  }
  // a correction or complaint is never met with silence: where nothing else is due, say where things stand
  // "as I said, the rate is non-negotiable" repeats a position, not a question we left unanswered
  if (heard.annoyed === 'repeat' && reading.standsFirm) delete heard.annoyed
  if (heard.annoyed && decision.action === 'WAIT' && next.agreed && next.status !== 'complete') {
    const ag = next.agreed.terms, c = next.closing
    const dep = Math.round(ag.totalFee * ag.upfrontPct) / 100
    const paid = c?.paid ? ag.totalFee : c?.paidSoFar ?? (c?.depositPaid ? c.depositAmount ?? dep : 0)
    decision = { ...decision, action: 'FOLLOWUP', notes: ['status'], reasons: ['the brand corrected or repeated something'], money: decision.money ?? { paid, fee: ag.totalFee, due: Math.max(0, ag.totalFee - paid), dep, netDays: ag.netDays } }
  }
  // a request to write in English is also made in the sender's own language, so it can be understood
  if (decision.notes.includes('english')) {
    const words = emailText.toLowerCase().match(/[a-zà-ÿ]+/g) ?? []
    const stop: Record<'de' | 'es' | 'fr' | 'it' | 'pt' | 'nl', string[]> = {
      de: ['und', 'der', 'die', 'das', 'ist', 'nicht', 'wir', 'ich', 'sie', 'mit', 'für', 'auf', 'ein', 'eine', 'zu', 'den', 'uns', 'bitte', 'vielen', 'dank', 'grüße', 'oder', 'haben', 'können', 'wäre'],
      es: ['el', 'los', 'las', 'una', 'y', 'es', 'por', 'para', 'con', 'que', 'nos', 'gracias', 'hola', 'está', 'pero', 'como', 'más', 'nuestro', 'nuestra', 'saludos', 'del', 'se', 'su', 'podemos'],
      fr: ['le', 'les', 'des', 'et', 'est', 'pour', 'avec', 'nous', 'vous', 'une', 'pas', 'merci', 'bonjour', 'sur', 'notre', 'votre', 'cordialement', 'que', 'je', 'du', 'au', 'serait', 'pouvons'],
      it: ['il', 'gli', 'e', 'per', 'con', 'che', 'non', 'una', 'grazie', 'ciao', 'buongiorno', 'siamo', 'nostro', 'nostra', 'saluti', 'della', 'del', 'sono', 'più', 'vorremmo', 'possiamo', 'di'],
      pt: ['o', 'os', 'as', 'uma', 'e', 'para', 'com', 'que', 'não', 'obrigado', 'obrigada', 'olá', 'nosso', 'nossa', 'você', 'mais', 'estamos', 'podemos', 'atenciosamente', 'do', 'da', 'em', 'são'],
      nl: ['het', 'een', 'en', 'niet', 'wij', 'ik', 'voor', 'met', 'van', 'dat', 'zijn', 'graag', 'bedankt', 'groeten', 'groet', 'onze', 'ons', 'kunnen', 'hebben', 'naar', 'ook', 'maar', 'bij', 'jullie']
    }
    let best: keyof typeof stop | undefined, top = 0, second = 0
    for (const k of Object.keys(stop) as (keyof typeof stop)[]) {
      const n = words.filter(w => stop[k].includes(w)).length
      if (n > top) { second = top; top = n; best = k } else if (n > second) second = n
    }
    if (best && top >= 3 && top >= second + 2) heard.language = best
  }
  if (Object.keys(heard).length) decision = { ...decision, heard }
  const ratesCovered = decision.options.length > 0 || decision.rateQuote !== null || decision.action === 'CLARIFY'
  const onTable = next.agreed?.terms ?? decision.options[0]?.terms ?? next.lastProposal?.[0]?.terms ?? null
  // "can the code be shown on screen at the end?" inside a revision request is the request, not a question
  let asked = reading.signals.includes('revision_request') && next.agreed ? reading.questions.filter(q => (q.category !== 'other' && q.category !== 'content_process' && !(q.category === 'rates' && /\b(?:remove|cut|take out|drop|lose|trim|delete|blur|hide|redo|re-?shoot|re-?edit|punchier|shorter|longer)\b/i.test(q.text) && !/\bhow much\b|\bcost\b|\bcharge\b|\bfee\b|\binvoice\b|\$\s?\d|\bquote\b|\bpay\b/i.test(q.text))) || /\b(?:left|remaining)\b/i.test(q.text) || /#ad\b|\bad label\b|\bdisclos|\bpaid partnership\b/i.test(q.text) || !/\b(?:re-?shoot|re-?cut|re-?film|re-?record|re-?edit|redo|trim|cut|change|swap|remove|add|fix|adjust|tweak|shorten|shown?|showing|visible|move|make|put|use|include|mention|say|says|start|end|open|opening|replace|lose|drop|faster|slower|brighter|louder|shorter|longer|possible|ok(?:ay)?|work|doable|feedback|revision|round)\b/i.test(q.text) || /\b(?:post(?:ed|ing)?|go(?:es|ing)? live|publish\w*|upload\w*)\b[^?]{0,60}\b(?:\d{1,2}(?::\d\d)?\s?(?:am|pm)\b|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|morning|evening|afternoon|weekend|what time|which day|time of day)/i.test(q.text)) : reading.questions
  // "are we all square?", "what do you still need from us": asked in passing, and always worth a straight answer
  if (next.agreed && STATUS_Q.test(emailText.toLowerCase()) && !asked.some(q => STATUS_Q.test(q.text.toLowerCase()))) asked = [...asked, { text: 'what is the status?', category: 'other' }]
  // a new contact on an agreed deal is told where things stand
  if (next.agreed && reading.signals.includes('handoff') && !asked.some(q => STATUS_Q.test(q.text.toLowerCase()))) asked = [...asked, { text: 'what is the status?', category: 'other' }]
  // a date to hit or a rush asked about in passing: the timing is always worth a straight answer
  const TIMING = /\brush\b|expedit|\b(?:live|posted|up) (?:before|by)\b|in time for|before (?:the |our )?launch/i
  if (!next.agreed && !asked.some(q => TIMING.test(q.text))) { const s = emailText.split(/(?<=[.!?\n])\s+/).find(x => TIMING.test(x) && /\?|\bneed to know\b|\brush (?:fee|option|rate)\b|^\s*(?:is|are|do|does|can|could|will|would) /i.test(x)); if (s) asked = [...asked, { text: s.trim().slice(0, 200), category: 'availability' }] }
  // a standard and a rush option priced side by side already say what the rush costs
  if (decision.options.length > 1 && new Set(decision.options.map(o => o.terms.turnaroundDays)).size > 1) asked = asked.filter(q => !TIMING.test(q.text) && !/\brush\b/i.test(q.text))
  // "we'd like both live by end of January": said, not asked, before anything is agreed; the timing is still answered
  if (!next.agreed && reading.provides.postDate && ['COUNTER', 'CONFIRM', 'REPLY'].includes(decision.action) && !asked.some(q => TIMING.test(q.text) || q.category === 'availability')) asked = [...asked, { text: `can the content be live by ${reading.provides.postDate}?`, category: 'availability' }]
  // "I want to speak to Maya directly": said to the creator's own address, it is answered and the creator is told
  { const s = emailText.split(/(?<=[.!?\n])\s+/).find(x => DIRECT_ASK.test(x)); if (s && !asked.some(q => DIRECT_ASK.test(q.text))) asked = [...asked, { text: s.trim().slice(0, 200), category: 'other' }] }
  // "plus you'd attend our launch event": not priced here; said so, and the creator is told
  { const s = emailText.split(/(?<=[.!?\n])\s+/).find(x => EVENT_ASK.test(x)); if (s && !next.agreed && !next.log.includes('event asked')) { next.log.push('event asked'); asked = [...asked.filter(q => !EVENT_ASK.test(q.text)), { text: s.trim().slice(0, 200), category: 'other' }] } }
  const po = next.agreed ? emailText.split(/(?<=[.!?\n])\s+/).find(s => /(?<![\w-])(?:PO|P\.O\.|purchase order)\b[^?]*$/i.test(s) && /\d/.test(s) && !/\?/.test(s)) : undefined
  const poRef = po ? /\b(?:PO|P\.O\.)[\s#:.-]*(?:number|no\.?|ref(?:erence)?)?[\s#:.-]*(?:is\s+)?([A-Z0-9][A-Z0-9-]{2,})/i.exec(po)?.[1]?.toUpperCase() ?? po.trim().toLowerCase() : null
  if (po && poRef && !next.log.includes(`po reference: ${poRef}`)) { next.log.push(`po reference: ${poRef}`); asked = [...asked, { text: po.trim().slice(0, 200), category: 'payment' }] }
  const answers = ['IGNORE', 'WAIT', 'CLOSE', 'DECLINE', 'HOLD'].includes(decision.action) || decision.notes.includes('english') ? [] : answerQuestions(asked, creator, ratesCovered, onTable, !!next.agreed, { detailsComplete: !!(next.details.legalName && next.details.signerName && next.details.signerEmail), status: statusText(next, creator), postDates: next.postDates ?? undefined, contractSigned: next.closing?.contractSigned, revisionsUsed: next.closing?.revisionsUsed, depositPaid: next.closing?.depositPaid, final: decision.final, spread: decision.heard?.spread, legalName: next.details.legalName })
  // "what would that cost?" beside a what-if is answered by the figure given
  if (decision.notes.includes('what_if')) for (const a of answers.filter(a => a.question.category === 'rates' && a.text === null && a.question.text.split(/\s+/).length <= 14)) answers.splice(answers.indexOf(a), 1)
  // "is that what your records show?" about approvals is answered from the record
  for (const a of answers) {
    if (a.text !== null || !next.agreed || !next.closing || !/\b(?:your|the) (?:records?|list|side|notes|system)\b/i.test(a.question.text) || !/\bapprov/i.test(emailText)) continue
    const n = next.agreed.terms.videos
    const done = next.closing.approvedVideos ?? []
    a.text = next.closing.contentApproved ? (n === 1 ? 'Yes: the video is marked as approved on my side.' : `Yes: all ${n} videos are marked as approved on my side.`)
      : done.length ? `On my side, video${done.length === 1 ? '' : 's'} ${[...done].sort().join(' and ')} ${done.length === 1 ? 'is' : 'are'} marked as approved so far, out of ${n}.` : 'On my side, nothing is marked as approved yet.'
  }
  // "what do the usage rights cost on their own, and the exclusivity?": the share of the price on the table that each
  // right accounts for, worked out from the same rate card and at the same level as the offer itself
  {
    const top = decision.options[0] ?? (next.agreed ? null : next.lastProposal?.[0] ?? null)
    const usd = (n: number) => '$' + n.toLocaleString('en-US')
    const span = (n: number) => n >= 36500 ? 'in perpetuity' : `for ${n} days`
    if (top) for (const a of answers) {
      const q = a.question.text.toLowerCase()
      if (!/\b(?:price|cost|costs|how much|charge|worth)\b/.test(q) || !/\b(?:alone|only|separately|separate|on (?:its|their) own|by (?:itself|themselves)|each|without|break ?down|itemi[sz]e\w*)\b/.test(q)) continue
      const rights: [RegExp, 'usageRightsDays' | 'exclusivityDays' | 'sparkAdsDays', string][] = [[/usage|rights|paid ads|whitelist/, 'usageRightsDays', 'the usage rights'], [/exclusiv/, 'exclusivityDays', 'the exclusivity'], [/spark/, 'sparkAdsDays', 'Spark Ads access']]
      const parts: string[] = []
      for (const [re, key, label] of rights) {
        if (!re.test(q) || !top.terms[key]) continue
        const without = priceOption(top.kind, { ...top.terms, [key]: 0 }, top.ratio, creator.policy, next.category)
        const share = top.terms.totalFee - without.terms.totalFee
        if (share > 0) parts.push(`${label} ${span(top.terms[key])} ${parts.length ? 'for' : 'account for'} about ${usd(share)}`)
      }
      if (parts.length) a.text = `Of the ${usd(top.terms.totalFee)}, ${parts.join(' and ')}. Taking one of them out lowers the price by about that much.`
    }
  }
  // "what would it cost to extend usage on both videos by another 30 days?" once the campaign is done: the price of
  // the extra days on the videos already made, at the level the deal was agreed at. Nothing is booked by asking.
  // a price for an extension is open for one reply: a yes to it is acted on, anything else lets it lapse
  if (next.extensionQuoted) next.extensionQuoted = null
  if (reading.extendsBy && next.agreed && decision.options.length === 0 && !['IGNORE', 'WAIT', 'CLOSE', 'DECLINE', 'HOLD'].includes(decision.action)) {
    const a0 = next.agreed
    const usd = (n: number) => '$' + n.toLocaleString('en-US')
    const base = priceOption(a0.kind, a0.terms, a0.ratio, creator.policy, next.category).terms.totalFee
    const parts: string[] = []
    for (const [key, label] of [['usageRightsDays', 'the usage rights'], ['sparkAdsDays', 'Spark Ads access']] as const) {
      const add = reading.extendsBy[key]
      if (!add) continue
      const cost = priceOption(a0.kind, { ...a0.terms, [key]: a0.terms[key] + add }, a0.ratio, creator.policy, next.category).terms.totalFee - base
      if (cost > 0) parts.push(`${label} by ${add} days would be about ${usd(cost)}`)
    }
    if (parts.length) {
      next.extensionQuoted = parts.join(', and ')
      const text = `Extending ${parts.join(', and ')}, for the ${a0.terms.videos === 1 ? 'video' : `${a0.terms.videos} videos`} already made. Nothing changes unless you ask me to go ahead; if you do, I will confirm it and send a short addendum.`
      const mine = answers.filter(a => /\bextend/i.test(a.question.text))
      if (mine.length) { mine[0]!.text = text; for (const m of mine.slice(1)) answers.splice(answers.indexOf(m), 1) }
      else answers.push({ question: { text: 'what would the extension cost?', category: 'usage_rights' }, text })
      // the price just given is the answer to "what would that cost?"
      for (const a of answers.filter(a => a.question.category === 'rates' && a.text === null && a.question.text.split(/\s+/).length <= 14)) answers.splice(answers.indexOf(a), 1)
      decision = { ...decision, notes: decision.notes.filter(n => n !== 'no_change' && n !== 'what_if'), escalate: [...decision.escalate, 'The brand asked what it would cost to extend the rights on a finished campaign; I gave the price and booked nothing.'] }
    }
  }
  // the status answers the message: there is nothing left to pass on
  if (decision.notes.length === 1 && decision.notes[0] === 'passed_on' && answers.some(a => !!a.text && (a.text.startsWith('Here is where things stand') || a.text.startsWith('Everything on this deal is done'))) && answers.every(a => !!a.text)) {
    decision = { ...decision, notes: [], escalate: decision.escalate.filter(e => e !== 'message on an agreed deal that needs a person') }
  }
  // a question the creator already has is not raised again; the reply still says it is being checked
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const waiting = new Set(next.openQuestions.map(key))
  const escalations = answers.filter(a => a.text === null || a.tell).map(a => `${topicLabel(a.question.category)}: ${a.question.text}`).filter(e => !waiting.has(key(e)))
    .filter((e, i, all) => all.findIndex(x => sameAsk(x) === sameAsk(e)) === i)
  if (decision.action === 'ESCALATE') escalations.push(`Unclear terms: ${decision.clarify.length ? decision.clarify.map(u => u.key).join(', ') : decision.reasons.join('; ')}`)
  // a cut to the agreed fee is something the creator hears about, even though the reply holds the agreed price
  if (deal.agreed && deal.amendFloor === null && next.amendFloor !== null && next.agreed && reading.terms.totalFee && reading.terms.totalFee.value < deal.agreed.terms.totalFee && (reading.terms.videos?.value ?? deal.agreed.terms.videos) >= deal.agreed.terms.videos)
    decision = { ...decision, escalate: [...decision.escalate, `The brand asked to cut the agreed fee from $${deal.agreed.terms.totalFee.toLocaleString('en-US')} to $${reading.terms.totalFee.value.toLocaleString('en-US')}. I kept to the agreed price.`] }
  escalations.push(...decision.escalate)
  next.openQuestions.push(...escalations)

  // whoever wrote this email is the one the reply greets, whatever path the decision took
  if (reading.contactName && reading.category === 'deal' && !reading.signals.includes('handoff') && !reading.misaddressed && next.contactName && next.contactName !== reading.contactName) next.contactName = reading.contactName
  if (reading.category === 'deal' && /\b(?:i(?:'ll| will| am|'m)? (?:be )?(?:the one )?signing|i(?:'ll| will) sign\b|i sign (?:for|everything|all|our)|sign(?:ing)? (?:it )?myself|(?:it'?s|its|that'?s|thats|that would be|that will be) (?:just )?me\b|\bme,? i'?m the (?:owner|founder|signer))/i.test(emailText)) next.signerSelf = true
  let email = render(decision, next, creator, answers)
  if (email) {
    const problems = validateOutbound(email, decision, creator, answers)
    if (problems.length) {
      // never send a figure the engine did not produce: hold, and hand over to the creator
      next.log.push(`validator blocked reply: ${problems.join('; ')}`)
      decision = { ...decision, action: 'ESCALATE', options: [], clarify: [], notes: [], asks: [] }
      if (next.status === 'open') next.status = 'escalated'
      escalations.push(`Reply blocked by validator: ${problems.join('; ')}`)
      email = render(decision, next, creator, [])
    }
  }
  if (email) { const v = varyOpening(email, next.lastOpening ?? null); email = v.email; next.lastOpening = v.opening }
  next.rightAsked = !email ? next.rightAsked ?? null : /tell me how long you would need and I will quote it/.test(email) ? 'usageRightsDays' : /tell me how many days of Spark Ads access/.test(email) ? 'sparkAdsDays' : null
  return { deal: next, reading, decision, email, escalations, events: decision.events }
}

/** The brand has not replied: a short reminder to send, or null when there is nothing to chase. No model involved. */
export function followUp(deal: Deal, creator: Creator): { deal: Deal, email: string } | null {
  const result = nudge(deal)
  if (!result) return null
  const email = render(result.decision, result.deal, creator, [])
  if (!email || validateOutbound(email, result.decision, creator, []).length) return null
  return { deal: result.deal, email }
}

/**
 * Is the model reader worth calling for this message? Machine notices, bulk mail and plain fraud
 * that the rules recognise with confidence are dropped without spending a call.
 */
export function needsModel(rules: Reading): boolean {
  return !(rules.categoryConfidence === 'high' && (rules.category === 'auto' || rules.category === 'spam' || rules.category === 'scam'))
}

/**
 * The normal entry point. If the model call fails, the rules reader stands alone for this one message:
 * a first email is then held for the creator, and inside a thread every term is confirmed back before it binds.
 */
export async function handleInboundWithLlm(deal: Deal, emailText: string, creator: Creator, config: LlmReaderConfig = {}, options: InboundOptions = {}): Promise<Turn> {
  if (options.creatorSays && deal.heldFirst) deal = { ...deal, heldFirst: false, turns: 0 }
  const ctx = readContext(deal, creator)
  const second = needsModel(readWithRules(emailText, ctx)) ? await readWithLlm(emailText, ctx, config) : null
  return handleInbound(deal, emailText, creator, second, { holdUncheckedFirstContact: true, ...options })
}
