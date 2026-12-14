/**
 * Deterministic reader. Finds every number in the email, decides what each one is from the
 * words around it, and refuses to guess: anything with two plausible readings is returned as
 * `unresolved` so the engine asks the brand instead.
 */
import { PERPETUAL, type TermKey } from '../domain/terms.ts'
import { classify } from './classify.ts'
import { NOT_ALL_PAID, SHIP_RETRACTED, readSignals } from './signals.ts'
import { despell } from './spelling.ts'
import { cleanBody, maskDistractions, splitSentences, INJECTION, SCAM, type Sentence } from './text.ts'
import { emptyReading, type FieldRead, type Question, type ProposalRef, type QuestionCategory, type ReadContext, type Reading, type Unresolved } from './types.ts'

const WORDNUM: Record<string, number> = {
  'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10,
  'eleven': 11, 'twelve': 12, 'thirteen': 13, 'fourteen': 14, 'fifteen': 15, 'sixteen': 16, 'eighteen': 18,
  'twenty': 20, 'twenty-five': 25, 'thirty': 30, 'forty': 40, 'forty-five': 45, 'fifty': 50, 'sixty': 60,
  'seventy': 70, 'seventy-five': 75, 'eighty': 80, 'ninety': 90
}
const W = Object.keys(WORDNUM).sort((a, b) => b.length - a.length).join('|')
const CNT = `(?:\\d{1,3}|${W}|a single|single|a couple of|a couple|couple of|a pair of|pair of|both)`
const VIDEO_UNIT = '(?:videos?|vids?|tiktoks?|tik toks?|posts?|clips?|reels?|shorts?|pieces of content|deliverables?|assets?)'
const LIVE_UNIT = '(?:tiktok lives?\\b|live ?streams?|live sessions?|live shopping (?:events?|sessions?|streams?)|live selling sessions?|live events?|lives\\b|(?<!\\bgo(?:es|ing)? |\\bwent |\\bis |\\bare )live\\b(?! (?:before|by|on|in|at|date|within|until|from|yet|now|soon|next|this|for|asap|already)\\b))'

function toNum(s: string): number {
  const t = s.trim().toLowerCase()
  if (t in WORDNUM) return WORDNUM[t]!
  if (/^(a|an|single|a single)$/.test(t)) return 1
  if (/couple|both|pair/.test(t)) return 2
  return parseFloat(t.replace(/,/g, ''))
}

function scale(n: number, suffix: string | undefined): number {
  if (!suffix) return n
  const s = suffix.trim()
  // rounded to the cent: 32.3 * 1000 is not exactly 32300 in floating point
  if (s === 'k' || s === 'thousand' || s === 'grand') return Math.round(n * 100_000) / 100
  if (s === 'hundred') return Math.round(n * 10_000) / 100
  if (s === 'm' || s === 'million') return Math.round(n * 100_000_000) / 100
  return n
}

interface Hit { m: RegExpExecArray, s: number, e: number }
function all(re: RegExp, text: string): Hit[] {
  const out: Hit[] = []
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
  let m: RegExpExecArray | null
  while ((m = g.exec(text))) {
    out.push({ m, s: m.index, e: m.index + m[0].length })
    if (m[0].length === 0) g.lastIndex++
  }
  return out
}

const uniq = (xs: number[]) => [...new Set(xs)]

// ───────────────────────── money ─────────────────────────

type MoneyRole = 'fee' | 'ignore' | 'product' | 'echo' | 'optionRef' | 'old' | 'retainer'
type Basis = 'perVideo' | 'perLive' | 'total' | 'totalLabel' | 'unknown'

interface Money {
  value: number
  hi: number | null
  sent: Sentence
  s: number
  e: number
  role: MoneyRole
  basis: Basis
  budget: boolean
  fresh: boolean
  bare: boolean
}

// "425 USD 30% upfront": the USD belongs to the number before it, and a percentage is never an amount
const M_SYMBOL = /(?:(?<!\d\s?)\busd\s?|us\$\s?|\$\s?)(\d[\d,]*(?:\.\d+)?)(?!\s?%)\s?(k\b|m\b|million|thousand|grand|hundred)?/
const M_WORD = new RegExp(`(?<![\\w$.])(\\d[\\d,]*(?:\\.\\d+)?|${W})[\\s-]?(k|thousand|grand|hundred)?\\s?(?:usd|us dollars|dollars?|bucks)\\b`)
const M_NUMWORD = new RegExp(`(?<![\\w$])(${W}|a|\\d+(?:\\.\\d+)?)\\s(hundred|thousand|grand)\\b(?!\\s?(?:and\\s\\w+\\s)?(?:followers|views|units|orders|percent|creators|customers|videos|people|fans|subs))`)
const M_UNIT = /(?<![\w$.,])(\d{2,}[\d,]*(?:\.\d+)?)(k)?\s?(?:\/\s?|per\s|a\s|an\s)(?:video|vid|post|clip|tiktok|piece|deliverable|live)\b/
const M_MARK = /(?<![\w$.,])(\d{2,}[\d,]*(?:\.\d+)?|\d(?:\.\d{1,2})?(?=k\b))(k)?\s(?:flat|total|all[- ]in|each|apiece)\b(?!\s+(?:videos?|vids?|posts?|tiktoks?|clips?|days?|weeks?|months?|deliverables?|pieces?))/
const M_FORALL = /(?<![\w$.,])(\d{2,}[\d,]*|\d(?:\.\d{1,2})?(?=k\b))(k)?(?=\sfor (?:all|both|the (?:two|three|four|\d|pair|set|package)|everything|(?:\d+|two|three|four|five|six)\s(?:videos?|vids?))\b)/
const M_BARE = /\b(?:(?:do|did|make|have|get|take|book|lock|close|sign|agree)(?: on| to)? (?:it|that|this|them|both|those|these|all|everything|the (?:lot|pair|package|bundle|whole thing|two|three|deal)|option [a-d]|[a-d]|(?:\d+|two|three|four|five) (?:videos?|vids?)) (?:for|at)|do|offer(?:ing)?|pay(?:ing)?(?: you)?|how about|what about|go (?:up )?to|up to|meet (?:you |in the middle )?at|budget (?:is|of|:)|budget (?:is |of |will be |would be )?(?:probably |likely |maybe |somewhere )?(?:around|about|roughly)|rate of|fee of|stretch to|counter (?:at|with)|land at|settle (?:at|on)|make (?:it|this|that) work (?:with|for|at|on)|(?:best|most|max(?:imum)?) (?:we|i) can (?:do|offer|pay|go(?: to)?|stretch to) is|(?:we|i) can (?:only |maybe |probably )?(?:do|offer|pay)|make it|say yes at|yes at|deal at|no(?:t)? more than|at most|capped at|cap is|ceiling (?:is|of)|limit (?:is|of)|only (?:have|got)|say|at|accept|take|max|approve(?:d)?(?: max)?|(?:ok(?:ay)?|fine|alright),?(?=\s+(?!20[2-3]\d\b)\d{3,4}\b\s*(?:[.!,]|$|then\b|works\b|it is\b|is fine\b|deal\b|(?:we|i) (?:can |will |could )?(?:accept|agree|do|pay)\b|is (?:ok|okay|acceptable|possible)\b|can (?:accept|do)\b|but\b|final\b|firm\b|tops\b|max\b|last offer\b)))\s+(\d{1,2},\d{3}|\d{2,3}(?:,\d{3})?|\d{4,5}|\d(?:\.\d{1,2})?(?=k\b))(k)?\b(?!\s*(?:%|percent|pct|videos?|vids?|days?|weeks?|months?|years?|tiktoks?|posts?|clips?|x\b|-\s?(?:day|week|month|video|year)|k?\s+(?:followers|views|units|orders)|:|\/\d|st\b|nd\b|rd\b|th\b|am\b|pm\b|,\d))/

// "2 vids + 30 days ads for like 1.3k", "2 videos for 1300": a figure straight after what it buys
const M_FORWHAT = /\b(?:videos?|vids?|ads|rights|reels?|tiktoks?|posts?|clips?|usage|exclusivity)\s+for\s+(?:like |about |around |roughly |maybe |say )?((?!20[2-3]\d\b)\d{3,5}|\d{1,2},\d{3}|\d(?:\.\d{1,2})?(?=k\b))(k)?\b(?!\s*(?:%|percent|pct|days?|weeks?|months?|years?|videos?|vids?|tiktoks?|posts?|clips?|k?\s+(?:followers|views|units|orders|people|subs)|,\d|\.\d))/

const FEE_NOUN = 'fee|flat|budget|payment|rate|bonus|deposit|retainer|stipend|total|per\\b|for\\b|each|to\\b|and\\b|or\\b|in\\b|on\\b|if\\b|is\\b|as\\b|but\\b|with\\b|upfront|commission|usd|dollars|plus|which|that|this|we\\b|i\\b|so\\b|would|will|works?|sounds?|max|cap|all|a\\b|an\\b|the\\b|at\\b|by\\b|now|here|instead|range|minimum|paid|cash|offer'

function scanMoney(sent: Sentence): Money[] {
  const t = sent.text
  const found: Money[] = []
  const add = (h: Hit, numIdx: number, sufIdx: number, bare: boolean) => {
    const raw = h.m[numIdx]!
    const numStart = h.s + h.m[0].lastIndexOf(raw)
    if (found.some(f => numStart < f.e && h.e > f.s)) return
    const value = scale(toNum(raw), h.m[sufIdx])
    if (!Number.isFinite(value)) return
    const end = h.e - (h.m[0].length - h.m[0].trimEnd().length)
    found.push({ value, hi: null, sent, s: bare ? numStart : h.s, e: Math.min(h.e, Math.max(end, numStart + 1)), role: 'fee', basis: 'unknown', budget: false, fresh: false, bare })
  }
  for (const h of all(M_NUMWORD, t)) {
    // "eleven hundred and fifty dollars"
    const tail = new RegExp(`^\\s(?:and\\s)?(${W})\\b(?!\\s(?:hundred|thousand|videos?|days?|weeks?|months?|percent|rounds?))`).exec(t.slice(h.e))
    if (tail && h.m[2] === 'hundred' && toNum(tail[1]!) < 100) {
      const value = scale(toNum(h.m[1]!), 'hundred') + toNum(tail[1]!)
      found.push({ value, hi: null, sent, s: h.s, e: h.e + tail[0].length, role: 'fee', basis: 'unknown', budget: false, fresh: false, bare: false })
    }
    // "a grand and a half", "two and a half grand"
    const half = /^\sand a half\b/.exec(t.slice(h.e))
    if (half && h.m[2] !== 'hundred') found.push({ value: scale(toNum(h.m[1]!), h.m[2]) + 500, hi: null, sent, s: h.s, e: h.e + half[0].length, role: 'fee', basis: 'unknown', budget: false, fresh: false, bare: false })
  }
  for (const h of all(M_SYMBOL, t)) add(h, 1, 2, false)
  for (const h of all(M_WORD, t)) add(h, 1, 2, false)
  for (const h of all(M_NUMWORD, t)) add(h, 1, 2, false)
  for (const h of all(M_UNIT, t)) {
    // keep the unit visible to the basis check: end the span at the number
    const numEnd = h.s + h.m[1]!.length + (h.m[2]?.length ?? 0)
    add({ ...h, e: numEnd }, 1, 2, true)
  }
  for (const h of all(M_MARK, t)) {
    const numEnd = h.s + h.m[1]!.length + (h.m[2]?.length ?? 0)
    add({ ...h, e: numEnd }, 1, 2, true)
  }
  for (const h of all(M_FORALL, t)) add({ ...h, e: h.s + h.m[1]!.length + (h.m[2]?.length ?? 0) }, 1, 2, true)
  for (const h of all(M_BARE, t)) add(h, 1, 2, true)
  for (const h of all(M_FORWHAT, t)) add(h, 1, 2, true)
  // "1400 + 10%": a bare figure with a commission added to it is the fee
  for (const h of all(/(?<![\w$.,+-])((?!20[2-3]\d\b)\d{3,5}|\d{1,2},\d{3}|\d(?:\.\d{1,2})?(?=k\b))(k)?(?=\s*(?:\+|plus)\s*(?:the |a |that )?\d{1,2}\s?%)/, t)) add(h, 1, 2, true)
  // "so 500 + usage?": a bare figure with the rights named beside it is the fee
  for (const h of all(/(?<![\w$.,+-])((?!20[2-3]\d\b)\d{3,5}|\d{1,2},\d{3})(k)?(?=\s*(?:\+|plus|with|incl(?:uding|\.)?)\s*(?:the |that )?(?:usage|rights|spark ads?|whitelisting|exclusivity)\b)/, t)) add(h, 1, 2, true)
  // "550?" on its own is a counter-offer
  for (const h of all(/(?:^|[.!?,]\s+)(\d{3,5}|\d,\d{3})(k)?(?=\s*\?)/, t)) add(h, 1, 2, true)
  // "450 and we have a deal", "300, final offer", "260 for just the video"
  for (const h of all(/(?:^|[.!?,]\s+|\bsaid\s)(\d{3,5}|\d(?:\.\d{1,2})?(?=k\b))(k)?(?=\s*(?:and (?:we|you|it|i)\b|is (?:my|our|the|what|all)\b|final\b|max\b|tops\b|not \d|take it|for (?:just |only )?(?:the|that|this|a|1|one|both|all|it)\b|flat\b|total\b|,? ?(?:final|last|best) offer))/, t)) add(h, 1, 2, true)
  // "2.1k." as the whole sentence, and "between 1,400 and 1,600 for the 3 videos"
  for (const h of all(/^\s*(\d(?:\.\d{1,2})?(?=k\b)|\d{3,5}|\d,\d{3})(k)?(?=\s*[.!]?\s*$)/, t)) add(h, 1, 2, true)
  for (const h of all(/\bbetween\s+(\d{3,5}|\d,\d{3}|\d(?:\.\d{1,2})?(?=k\b))(k)?(?=\s+and\s+\$?[\d,.]+k?(?!\s*(?:views|followers|days|subs|%|percent|orders|units|videos|and\b)))/, t)) add(h, 1, 2, true)
  found.sort((a, b) => a.s - b.s)

  // ranges: "$300-$500", "$300 to 500", "between $300 and $500"; "from $300 to $400" is old → new
  const revised = new Set<Money>()
  for (let i = 0; i < found.length; i++) {
    const m = found[i]!
    const after = t.slice(m.e)
    const before = t.slice(0, m.s)
    const r = /^\s?(-|to|or|and|up to)\s?(?:usd\s?|\$\s?)?(\d[\d,]*(?:\.\d+)?)\s?(k\b|thousand|grand)?/.exec(after)
    const following = found[i + 1]
    // "from $400 to six hundred dollars": the amount after "to" is the new offer
    if (!r && following && /^\s?to\s+$/.test(t.slice(m.e, following.s)) && /\b(?:from|up from)\s*$/.test(before)) {
      m.role = 'old'
      revised.add(following)
      continue
    }
    if (!r) continue
    if (r[1] === 'and' && !/between\s*$/.test(before)) continue
    let hi = scale(toNum(r[2]!), r[3])
    let lo = m.value
    if (r[3] && lo < toNum(r[2]!)) lo = scale(lo, r[3])
    if (!(hi > lo)) continue
    const hiEnd = m.e + r[0].length
    const movement = /\b(?:from|up from)\s*$/.test(before) || /\b(?:increas\w+|rais\w+|bump\w*|mov\w+|go(?:ing)?|went|up)\b[^$]{0,25}$/.test(before)
    if (r[1] === 'to' && movement) {
      m.role = 'old'
      const to = found[i + 1]
      if (to) revised.add(to)
      continue
    }
    m.value = lo
    m.hi = hi
    const next = found[i + 1]
    if (next && next.s < hiEnd) found.splice(i + 1, 1)
    m.e = hiEnd
  }
  for (const m of found) {
    if (m.hi !== null || revised.has(m)) continue
    const lead = /(between\s+)?(?:usd\s?|\$\s?)?(\d[\d,]*(?:\.\d+)?)\s?(k)?\s?(-|to|and|or)\s?$/.exec(t.slice(0, m.s))
    if (!lead || (lead[4] === 'and' && !lead[1])) continue
    const lo = scale(toNum(lead[2]!), lead[3])
    if (!(lo < m.value) || lo < m.value / 20) continue
    m.hi = m.value
    m.value = lo
    m.s = m.s - lead[0].length
  }
  for (const m of found) classifyMoney(m)
  for (const m of revised) if (m.role === 'fee') m.fresh = true
  return found
}

function classifyMoney(m: Money): void {
  const t = m.sent.text
  const before = t.slice(0, m.s)
  // "a thousand dollars per video": the currency word is part of the amount, not of what follows
  const after = t.slice(m.e).replace(/^\s?(?:us dollars|dollars?|usd|bucks)\b/, '')
  const bw = before.slice(-60)
  const aw = after.slice(0, 45)
  // "15,000 NOK", "CAD 2,000", "5000 zł", "20000 pesos": a figure in another currency is never read as dollars
  if (/^\s?(?:(?:cad|aud|nzd|sgd|hkd|chf|inr|mxn|sek|nok|dkk|pln|czk|huf|ron|aed|sar|brl|zar|php|idr|thb|krw|cny|rmb|ils|ngn|kes)\b|z\u0142|kr\b|kroner\b|kronor\b|pesos?\b|rupees?\b|dirhams?\b|zloty\b|francs?\b|reais\b|lira\b|baht\b|yuan\b|shekels?\b|naira\b)/i.test(t.slice(m.e)) || /(?:\b(?:cad|aud|nzd|sgd|hkd|chf|inr|mxn|sek|nok|dkk|pln|czk|huf|ron|aed|sar|brl|zar|php|idr|thb|krw|cny|rmb|ils|ngn|kes)|\b(?:c|ca|au|a|nz|hk|r|s)(?=\$?$)|₹|₩|₺|₱|\brs\.?)\s?\$?$/i.test(before)) { m.role = 'ignore'; return }
  const near = bw.slice(-45) + ' # ' + aw

  if (m.role === 'old') return
  if (m.value >= 100000) { m.role = 'ignore'; return }
  // "my director needs to approve anything over $2k": a sign-off threshold is not an offer
  if (/\b(?:approv\w+|sign(?:s|ed|ing)? off(?: on)?|sign-?off|authori[sz]\w+)\b[^$]{0,35}\b(?:over|above|more than|under|below|up to|beyond|greater than|north of)\s*$/.test(bw) && !/\b(?:we|i) can (?:approve|sign off(?: on)?) (?:up to|anything up to)\s*$/.test(bw)) { m.role = 'ignore'; return }
  if (/^\s*(?:days? )?(?:in )?total with the \d+ (?:days? )?we (?:already )?have\b/.test(after) && !/[$€£¥]/.test(m.sent.orig)) { m.role = 'ignore'; return }
  if (m.sent.isQuestion && /\b(?:being|be|get|getting|been) charged\b|\bcharging (?:me|us)\b|\byes or no\b/.test(m.sent.text) && /\b(?:charged|charging|charge)\b/.test(m.sent.text)) { m.role = 'ignore'; return }
  if (m.sent.isQuestion && /^\W*(?:\w+ ){0,2}(?:is|are|does|did|was)\b/.test(m.sent.text) && /\b(?:portion|split|breakdown|component)\b|\breally\b[^?]{0,12}\$/.test(m.sent.text)) { m.role = 'ignore'; return }
  if (!/[$€£¥]|usd|dollars?|eur|euros?|gbp|pounds?|yen/i.test(m.sent.orig.slice(Math.max(0, m.s - 2), m.e + 9)) && /\b\d[\d,.]*\s?(?:k|m|million)?\+? (?:views|likes|plays|impressions|followers|clicks)\b/i.test(m.sent.orig) && /\bvideo \d\b|\bviews\b/i.test(m.sent.orig.slice(0, m.s))) { m.role = 'ignore'; return }
  if (/^\s?(?:off\b|discount|coupon|gift ?card|voucher|store credit|credit\b|code\b|savings)/.test(aw)
    || /(?:save|saving|discount of|coupon (?:for|worth)|code for|credit of|minimum (?:order|purchase) of|orders? over|orders? above)\s*$/.test(bw)) { m.role = 'ignore'; return }
  // what the product sells for, a shipping threshold, a bundle price: figures for the audience, not a fee
  if (/(?:(?:free )?shipping (?:over|above|on orders (?:over|above))|ships? free (?:over|above)|(?:lamp|product|serum|boots?|bottle|set|kit|bundle|box|pair|unit|item|subscription|membership|plan|app) (?:is|costs?|are|runs)|(?:get|gets|grab|buy) (?:it|them|one|yours) for|(?:followers?|viewers?|customers?|audience|people) (?:can )?(?:get|gets|pay|pays) (?:it |them |one )?(?:for )?(?:just |only )?)\s*$/.test(bw.replace(/[$€£]\s*$/, '').replace(/\s+$/, ' ').trimEnd() + '')
    && !/\b(?:we(?:'ll| will| can| could)? (?:pay|offer)|budget|fee|rate)\b/.test(bw.slice(-30))) { m.role = 'ignore'; return }
  if (/^\s?(?:bundle|bundles|deal\b(?! (?:for|with) you)|starter (?:kit|set)|subscription|a month\b|\/ ?mo(?:nth)?\b|per (?:month|bottle|unit|pair|box|order))/.test(aw) && /\b(?:mention|say|highlight|feature|promote|talking points?|key messages?|cta|call to action|bundle)\b/.test(t)) { m.role = 'ignore'; return }
  if (/^\s?\+?\s?(?:in |of |worth of |per month in |a month in |\/mo(?:nth)? in |monthly in )?(?:sales|gmv|revenue|orders|arr\b|mrr\b|funding|ad spend|media spend|media\b|paid media|ads\b|commissions? (?:paid|earned)|\+? every month)/.test(aw)
    || /(?:generat\w+|gross\w*|sold|earn(?:ed|s|ing)?|made|makes?(?: us| me)?|making|doing|nets?(?: us)?|margin (?:is|of)|did|averag\w+|raised|revenue of|gmv of|sales of|paid out|payouts? of|spend(?:ing)?|spent|committing|profit[^$]{0,30}|margin[^$]{0,30}|(?:paid|pay|paying) (?:our |other |most |some |the )?(?:last |past |previous )?(?:\w+ )?(?:creators|influencers|affiliates|partners))\s+(?:between |from |over |about |around |more than |nearly |up to |an average of |on average |roughly |approximately )*$/.test(bw)) { m.role = 'ignore'; return }
  // "$800 for one video plus a bonus of $5 per 1,000 views": the fee stands; the bonus is the later amount
  const laterBonus = /^[^$.!?\n]{0,40}\b(?:plus|and|with|as well as)\b[^$.!?\n]{0,15}(?:\b(?:bonus|incentive|commission)\w*[^$.!?\n\d]{0,12}(?:\$\s?\d|\d{1,2}\s?%)|\$\s?\d[\d,.]*k?\s(?:\w+ )?(?:bonus|incentive)|(?:another|an extra|a further|an additional) \$\s?\d[\d,.]*k?\s(?:more |extra |on top )?(?:if|when|once)\b)/.test(aw) && !/bonus|incentive|cpm|per (?:sale|order)/.test(bw.slice(-45))
  if (/bonus|incentive|if (?:the|your|a|any|it) (?:video|post|content|one)?s?\s?(?:hits?|reach\w*|gets?|exceeds?|goes viral|pass\w*|cross\w*|performs?)|per (?:sale|order|conversion|unit sold|1,?000 views|thousand views)|cpm\b|tier(?:ed|s)?\b|milestone|prize|giveaway|contest|leaderboard|top (?:performer|seller|creator)|sales target|for every \d/.test(laterBonus ? bw.slice(-45) : near)) { m.role = 'ignore'; return }
  // "$50 per 1,000 views, capped at $2,000": the cap on pay per view is not a fee offered
  if (/\bper (?:1,?000|1k|thousand|\d+k?) views\b|\bper view\b|\bcpm\b|\bper (?:sale|order|conversion|click)\b/i.test(m.sent.orig) && /(?:capped at|cap of|cap at|up to|max(?:imum)? of|maximum|max|ceiling of)\s*$/.test(bw)) { m.role = 'ignore'; return }
  if (/^\s?(?:shipping|ship\b|customs|tax\b|in taxes)/.test(aw)) { m.role = 'ignore'; return }
  // what a bank transfer or a courier costs the brand is not money for the creator
  if (/\b(?:transfer|swift|wire|bank|(?:processing|transaction|service|handling|paypal|platform|late|admin\w*|conversion|fx) (?:fees?|charges?)|shipping|postage|courier|dhl|ups|fedex|customs|duty)\b[^$.!?]{0,50}\b(?:costs?|takes?|charges?|is|are)\b[^$.!?]{0,25}$/.test(bw) && !/\b(?:videos?|budget|offer|fee for|pay you|pay maya)\b/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:another|other|different|a) (?:creator|influencer|person|guy|girl|one)s?\b[^$.!?]{0,40}$|\b(?:he|she|they|who)(?:'ll|'d| will| would| can| charges?| quoted| asked) (?:do (?:it|this|that) |only |just )?(?:for|at)?\s*$/.test(bw.slice(-70))) { m.role = 'ignore'; return }
  if (/(?:basket|order value|order size|\baov|cart|ticket|purchase)(?: size| value)?(?: is| of| at|:| sits at| runs)?\s*(?:about|around|roughly|~)?\s*$/.test(bw)) { m.role = 'ignore'; return }
  // what something costs, what someone else was paid, what the shop turns over, what the rent is
  if (/\b(?:jar|bottle|box|pack|bag|tin|tub|unit|kit|piece|pair|one)s?\b(?: of [\w' -]{1,40})? (?:is|are|costs?|goes for|sells? for|retails? (?:for|at))\s*(?:about|around|only|just)?\s*$/.test(bw)) { m.role = 'product'; return }
  // a handle is blanked in the sentence text: "we booked @someone at" reads as "we booked          at"
  if (/\b(?:paid|pay|paying|booked|hired|signed|used)\s{4,}(?:\([^)]*\)\s*)?(?:at|for)\s*$/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:paid|pay|paying|booked|hired|signed|got|used) (?:a|an|another|one|some|that|the last|our last|@[\w.]+)(?: [\w-]+){0,3}?(?: \([^)]*\))?(?: at| for)?\s*$/.test(bw) && /\b(?:blogger|creator|influencer|youtuber|tiktoker|photographer|agency|freelancer|videographer)\b|@[\w.]+/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:another|other|a different|a similar|the last) (?:[\w-]+ ){0,2}(?:creator|influencer|account|blogger)s? (?:at|for|charges?|charged|quoted|took)\s*$/.test(bw)) { m.role = 'ignore'; return }
  if (/^[^.?!]{0,30}\b(?:is|was|are|were) (?:just |only )?what (?:(?:a|an|the|one|each) [\w-]+ costs?|we paid|i paid|they charged?|it costs)/.test(aw)) { m.role = 'ignore'; return }
  if (/\bnever (?:mentioned|said|offered|quoted|wrote|proposed)\s*$/.test(bw)) { m.role = 'ignore'; return }
  // "so the extension would be +700 $, correct?": checking a quote, not offering
  if (/\+\s?(?:\$|usd\s?)?$/.test(bw.slice(-6)) || (/\bwould (?:be|cost|come to|add|make)\s*(?:about|around|approximately|roughly)?\s*(?:\$|usd\s?)?$/.test(bw) && /\?|\b(?:correct|right)\b/.test(aw))) { m.role = 'ignore'; return }
  // what arrives after the bank's cut: "you receive 1.025 instead of 1.050"
  if (/\b(?:receive[sd]?|get|gets|got|arrive[sd]?|land(?:s|ed)?)\s*(?:only |just )?(?:\$|usd\s?)?$/.test(bw) && /^\s?(?:\$|usd)?\s?instead of\b/.test(aw)) { m.role = 'ignore'; return }
  if (/\binstead of\s*(?:\$|usd\s?)?$/.test(bw) && /\b(?:receive[sd]?|arrive[sd]?|bank|fees?)\b/.test(bw)) { m.role = 'ignore'; return }
  // what an invoice is to show: "an invoice with ... amount 1,050.00 USD"
  if (/\binvoice\b[^.?!]{0,160}\bamount(?: of| is|:)?\s*(?:\$|usd\s?)?$/.test(bw)) { m.role = 'ignore'; return }
  // "$625 is a $25 drop, come on": the size of a move, not a price or a product
  if (/^\s?(?:drop|cut|reduction|difference|decrease|increase|bump|jump|change|move|saving)\b/.test(aw)) { m.role = 'ignore'; return }
  // "$150 for 30 days of exclusivity is steep": a complaint about one line of our quote
  if (/^[^.?!]{0,60}\b(?:is|was|seems|feels|sounds) (?:\w+ )?(?:steep|too much|too high|a lot|pricey|expensive|excessive|crazy|nuts)\b/.test(aw)) { m.role = 'ignore'; return }
  // "I did not offer 1,230": a figure the brand disowns
  if (/\b(?:did not|didn't|didnt|never|not) (?:offer(?:ed|ing)?|say|said|propos\w+|mean|meant|write|wrote|quot\w+)\s*$/.test(bw)) { m.role = 'ignore'; return }
  // the same amount in the brand's own currency, given for reference: "in euros it is about 1.230"
  if (/\bin (?:euros?|eur|pounds|sterling|gbp|chf|our currency|local currency)\b[^.?!]{0,30}$/.test(bw) || /\b(?:conversion|converted|converts to|equivalent(?: of| to)?)\b[^.?!\d]{0,25}$/.test(bw) || /^[^.?!]{0,12}\b(?:was|is) (?:only |just )?(?:the |a )?conversion\b/.test(aw)) { m.role = 'ignore'; return }
  // a share of the fee, not a fee: "the 50% (so 1.050 $) is due when?", "1.050 is the 50% upfront (the half of 2 100)"
  if (/\b\d{1,2} ?%\s*\(?\s*(?:so|i\.e\.,?|that is|which is|=|:)?\s*$/.test(bw) && /\b(?:due|upfront|up front|deposit|advance|when|at signature|on signing|payable)\b/.test(t)) { m.role = 'ignore'; return }
  if (/\b(?:the |a )?half of\s*$/.test(bw)) { m.role = 'ignore'; return }
  if (/^\s?(?:\$|€|£|eur\b|euros?\b)?\s?\)?\s*(?:is|was|=) (?:only |just )?the (?:\d{1,2} ?%|(?:half|deposit|upfront|advance|first (?:payment|half|part|instal?lment))\b)/.test(aw)) { m.role = 'ignore'; return }

  if (/^\s?(?:extra|more|additional|on top)\b/.test(aw) || /\b(?:i\.e\.,?|that is|so) an? (?:additional|extra|further)\s*$/.test(bw) || /^\s?(?:is|was|has been|have been) (?:already |now )?(?:paid|sent|received|invoiced|transferred)\b/.test(aw) || /\b(?:outstanding|remaining) (?:amount|balance|sum)?\s?(?:becomes|is|would be|will be|then is|of)\s*$/.test(bw)) { m.role = 'ignore'; return }
  // what one right costs on its own: "so exclusivity is $750 for 30 days"
  if (/\b(?:exclusivity|usage(?: rights)?|spark ads?|whitelisting|paid ads|licen[cs]\w+|the add-?on|rights)\s+(?:alone\s+)?(?:is|was|costs?|adds?|at|comes to|would be|runs)\s*(?:another|an extra|about)?\s*$/.test(bw) && !/\b(?:videos?|vids?|posts?|package|total|all[- ]in)\b/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:rent|lease|mortgage|payroll|wages|overheads?|insurance|electric\w*|utilities)\b[^.$]{0,40}$/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:we|i|shop|store|business) (?:[\w-]+ ){0,2}?(?:do|sell|make|turn over|take|bring in)\s+(?:about|around|roughly|maybe|only|just)?\s*$/.test(bw) && /^\s?(?:a|per|each|every|\/)\s?(?:month|mo\b|week|year)/.test(aw)) { m.role = 'ignore'; return }
  // "We paid $700 for 2 videos last time", "the last creator charged $300": what someone was paid before is not an offer
  if (/\b(?:we|i|they|our (?:last|other|previous) (?:creator|influencer|partner)s?) (?:only |just |usually |normally )?(?:paid|spent|gave|charged)\s+(?:her |him |them |our last creator |another creator )?(?:about |around |roughly )?$/.test(bw) && /\b(?:last time|last (?:year|month|campaign|quarter|season)|before|previously|in the past|back then|for (?:our|the) (?:last|previous) (?:campaign|collab\w*|one))\b/.test(t)) { m.role = 'ignore'; return }
  // "a $500 deposit works", "late fee of $50 seems harsh", "kill fee of $200 is ok": a part or a penalty, never the fee
  if (/^\s?(?:deposit|down ?payment|retainer|advance)\b(?![^.?!]{0,25}\b(?:and|then|plus|with) (?:the )?(?:\$|rest|balance|remainder))/.test(aw) && !/\b(?:total|fee|rate|price|budget|offer)\b/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:late|kill|cancell?ation|admin\w*|processing|transaction|wire|bank|paypal|platform|shipping|customs|import) (?:fee|charge|cost|penalt(?:y|ies))s?(?: of| is| was| at|:)?\s*(?:about |around )?$/.test(bw) || /^\s?(?:late|kill|cancell?ation|admin\w*|processing|transaction|wire|bank) (?:fee|charge|penalty)\b/.test(aw)) { m.role = 'ignore'; return }
  // money already paid on this deal, or the size of a top-up, is not the fee
  // "We paid 200 USD by Paypal already. Please check.": money reported as sent is not an offer
  if (/\b(?:we|i|they|finance|accounts|accounting|my boss|our team) (?:just |already |have |have already |have just )?(?:paid|sent|wired|transferred)\s+(?:you\s+|over\s+)?$/.test(bw) && /^\s?(?:usd\s|dollars\s)?(?:[^.!?\n]{0,30}\b(?:already|today|yesterday|just now|this morning|last (?:night|week))\b|(?:by|via|through|with|on|to your) (?:paypal|venmo|zelle|wise|bank|wire|ach|transfer|cashapp|cash app|account))/.test(aw)) { m.role = 'ignore'; return }
  if (/\b(?:already|have|has|we've|i've) (?:paid|sent|wired|transferred)\s+(?:the\s+|a\s+|our\s+)?$/.test(bw) || /^\s?(?:deposit|advance)\b[^.]{0,20}\b(?:already|paid|sent)/.test(aw) && /\b(?:paid|sent)\s+(?:the\s+)?$/.test(bw)) { m.role = 'ignore'; return }
  if (/\b(?:extra|additional|further|another)\s+$/.test(bw) && /^[^.]{0,60}\b(?:on top of|added to|making (?:it|the total)|so|gets added|for the (?:additional|extra))/.test(aw)) { m.role = 'ignore'; return }
  if (/^\s?(?:in total )?(?:across|between|split (?:across|between|over)|spread (?:across|over)|shared (?:across|between)|for)\s(?:all\s)?(?:\d+|our|the|all|several|many)\s(?:\w+\s)?(?:creators|influencers|partners|campaigns|accounts)|^\s?(?:across|split (?:across|between|over)|spread (?:across|over)|shared (?:across|between))\s{4,}/.test(aw)) { m.role = 'ignore'; return }
  if (/^\s?(?:in|of|worth of)\s(?:free\s)?(?:products?\b|product credits?|merch\w*|goods|store credits?)/.test(aw)) { m.role = 'product'; return }
  if (/^\s?(?:bucks |dollars )?(?:at a time|increments?|a pop|steps?)\b/.test(aw)) { m.role = 'ignore'; return }
  if (/^\s?\?\?+/.test(aw)) { m.role = 'echo'; return }
  // "Is $1,300 in US dollar?" asks about our figure
  if (/(?:^|[.!?\n]\s*|\d\.\s+)(?:is|was|does)\s*$/i.test(bw) && /^\s?(?:in (?:us |american )?(?:dollars?|usd)|(?:the )?(?:final|total|all[- ]in)|include|including|usd\b)/i.test(aw)) { m.role = 'echo'; return }
  if (/^\s?(?:(?:each|apiece|per (?:video|vid|post)|a (?:video|vid|post)|total|all[- ]in|for (?:the |that |just )?(?:exclusivity|usage(?: rights)?|spark ads?|add-?on|rights|that|it|ads)|for (?:\w+ ){1,4}?(?:videos?|vids?|posts?|reels?|tiktoks?))\s)?(?:is|was|seems|feels|looks)(?: still| just| simply| really| honestly| frankly| well| way| far)? (?:above|over|beyond|more than|higher than|too (?:high|much|steep|expensive|rich)|way (?:too|above|over|more)|out of|a (?:bit|lot|little) (?:high|much|steep|above|over|more))/.test(aw)) { m.role = 'echo'; return }
  if (/\b(?:who|others?|creators?|influencers?|they|she|he|people)\s(?:\w+\s){0,3}?(?:said yes|charge[sd]?|quoted|do it|did it|agreed|accepted|asked|work|post)\s(?:\w+\s){0,2}?(?:at|for|only)?\s*$/.test(bw)) { m.role = 'ignore'; return }

  const productBefore = /(?:worth|valued at|value of|value|retail(?:s|ing)?(?: value| price)?(?: of| at| for| is)?|rrp(?: of| is)?|msrp(?: of| is)?|priced at|sells? for|selling for|goes for|go for|costs?|(?:retail|list|sale|shop|store|regular|normal|unit|selling|its) price(?: is| of)?|price point(?: is| of)?|normally|usually|regularly|reg\.?|arv(?: of)?|starts? at|starting at)\s*(?:about|around|approx\.?|approximately|roughly|~|over|is|:|just|only|\()?\s*$/.test(bw)
  const productAfter = /^\s?\)?\s?(?:value|worth|retail|msrp|rrp|arv|samples?\b|gift\b|freebie)\b/.test(aw)
  if (/^\s?(?:was|is|were|seems|seemed) (?:too|way too|a bit|a little|not enough|out of)\b/.test(aw) && /too (?:low|little|small)|not enough/.test(aw)) { m.role = 'old'; return }
  const productNoun = /\b(?:a|an|our|the|this|free|new|best-?selling|flagship|full|whole)\s$/.test(bw.slice(-18))
    && new RegExp(`^\\s(?!(?:${FEE_NOUN}))[a-z]`).test(aw)
  if (productBefore || productAfter || productNoun) { m.role = 'product'; return }

  if (/(?:\byour|\byou|\byou've|\byou had|\bu) (?:\w+ ){0,2}(?:rate|quote[ds]?|price|pricing|fee|ask|asking|asked(?: for)?|mention\w*|propos\w*|offer\w*|sent|number|figure|standard|usual|counter\w*|came back|come back|terms)(?: \w+){0,3}\s*(?:of|is|was|at|for|:)?\s*$/.test(bw)
  ) { m.role = 'echo'; return }
  if (/\byou (?:quoted|said|asked|mentioned|proposed|offered|came back|countered|sent|wanted)\b|\byour (?:quote|rate|price|ask|proposal|counter|offer|option|package)\b/.test(before) && !/\b(?:we|i)(?:'d| would| can| could|'ll| will)? (?:offer|do|pay|go|propose|stretch)|best (?:we|i) can|how about|what if|\bbut\b/.test(before)) { m.role = 'echo'; return }
  if (/(?:\bnot|n't|\bnever) (?:paying|pay|doing|do|going to pay|gonna pay|spending|spend)\s*$/.test(bw)) { m.role = 'old'; return }
  if (/\b(?:i|we) (?:said|offered|proposed|suggested)\s*(?:\w+\s)?$/.test(bw)) { m.role = 'old'; return }
  if (/\b(?:option|package|choice)\s*#?\s*(?:[abcd]|[1234])\b[^$]{0,30}$/.test(bw)) m.role = 'optionRef'
  if (m.role === 'optionRef') { m.fresh = true; m.basis = 'total'; return }
  if (/(?:\bhad|'d|previously|originally|earlier|already) offer(?:ed)?(?: you)?\s*$/.test(bw)) { m.role = 'old'; return }
  if (/(?:original(?:ly)?|initial(?:ly)?|previous(?:ly)?|earlier|first|last time|before|instead of|rather than|up from|down from|\bfrom|above the|over the|beyond the|than the|than|\bnot|\bwas|\bwere|had been)\s+(?:the\s+|our\s+)?(?:offer(?:ed)?|budget|quote|number|proposal|figure|bid)?\s*(?:of|was|at|is|were)?\s*$/.test(bw) && !/\b(?:no|not|nothing|never|can(?:'t|not)(?: \w+){0,2}|won'?t(?: \w+){0,2}) (?:more|higher|above|over|beyond)(?: than)?\s*$/.test(bw)) { m.role = 'old'; return }

  if (/^\s?(?:\/\s?|per\s|a\s|each\s)(?:month|mo\b|week|wk\b)/.test(aw)) { m.role = 'retainer'; return }

  m.budget = /(?:budget|cap(?:ped)?|max(?:imum)?|ceiling|up to|no more than|at most|not exceed|(?:go|going|spend|stretch) over|exceed|above|more than|higher than|beyond|past|limit(?:ed)?|tops? out at|most we can (?:do|offer|pay)(?: is)?|highest we can (?:go|do)(?: is)?|allocat\w+|approved for)\s*(?:of|is|at|to|:|for (?:this|the) (?:campaign|collab|project)(?: is)?)?\s*(?:probably|likely|maybe|somewhere)?\s*(?:around|about|roughly|approximately|~)?\s*$/.test(bw)
  m.fresh = /(?:\bnow|can do|could do|able to (?:do|offer)|stretch(?: to)?|increas\w*(?: to| it to)?|rais\w+(?: to| it to)?|bump\w*(?: to| it to| you to)?|final offer(?: is| of)?|(?:my|our) offer (?:is|stands at|remains)|best (?:we can do|offer)(?: is)?|go (?:up )?to|come up to|meet (?:you )?(?:at|in the middle at)|how about|what about|counter\w*(?: at| with)?|instead|revised|updated|new (?:offer|budget|number)(?: is| of)?|\bto)\s*(?:is|of|at|:)?\s*$/.test(bw)

  if (/^\s?(?:\/\s?|per\s|a\s|each\s|for each\s|for every\s)(?:\w+\s)?(?:live|stream|livestream|session)/.test(aw)) { m.basis = 'perLive'; return }
  if (/^\s?(?:\/\s?|per\s|a\s|an\s|each\s|for each\s|for every\s|x\s)(?!unit|sale|order|month|week|bottle|pack|set)(?:[\w-]+\s)?(?:video|vid|post|clip|tiktok|piece|deliverable|asset|reel|short|content)\b/.test(aw)
    || /^\s?(?:each|apiece|ea\b|per\b(?!\s?(?:month|week|year|sale|order|day)))/.test(aw)
    || /(?:per[- ](?:video|post|clip|piece|deliverable|tiktok)|each video|every video|per[- ]unit|a video|a post|video rate|per video rate)(?:\s\w+){0,2}\s*(?:of|is|at|:|would be|will be|comes? to|=)?\s*$/.test(bw)) { m.basis = 'perVideo'; return }
  if (m.budget && /\b(?:my|our|total|whole|entire|overall)\s(?:\w+\s)?budget\b/.test(bw.slice(-40))) { m.basis = 'total'; return }
  const N = `(?:\\d+|two|three|four|five|six|both)`
  if (new RegExp(`^\\s?\\(?\\s?(?:total|flat|fixed|all[- ]in|altogether|in total|overall|lump|covers?|over the (?:term|period|campaign|\\w+ months)|for (?:all|both|everything|the (?:whole|entire|full|two|three|four|five|six|\\d+|package|bundle|campaign|set|lot|pair|collab|project|series|partnership|deliverables))|for ${N}\\s|package|bundle|covering|to cover|inclusive|including (?:everything|all|usage|rights))`).test(aw)
    || new RegExp(`(?:total|flat[- ]fee|flat rate|flat|fixed fee|fixed|package|bundle|all[- ]in|altogether|overall|lump sum|combined|for (?:all|both|the (?:whole|entire|full|pair|set|two|three|four|five|series|package|bundle|lot))[^$]{0,40}|${N}\\s(?:[\\w-]+\\s){0,3}(?:videos?|vids?|posts?|tiktoks?|clips?|pieces?|deliverables?)\\s(?:(?:\\w+\\s){0,3}?(?:for|at|@|=|:|-)?|(?:[\\w+&]+\\s){1,7}?for))\\s*(?:of|is|at|:|would be|will be|comes? to|=|budget|fee|compensation|payment|price)?\\s*(?:of|is|:|to)?\\s*$`).test(bw)) { m.basis = 'total'; return }
  // "could you do 4 for $1,500": a count, then "for", then the amount is the price of the lot
  if (new RegExp(`(?<![\\w$.,])(?:${N}|\\d{1,2})\\s+for\\s*$`).test(bw) && !/^\s?(?:each|apiece|per\b|a (?:video|post|piece))/.test(aw)) { m.basis = 'total'; return }
  if (/^(?:[\s*•·-]*)(?:(?:total|flat|package|campaign|overall)\s(?:fee|compensation|payment|budget|pay|offer|cash|price|comp)|total|budget|flat fee|base fee)\s*[:=|-]\s*$/.test(before)) m.basis = 'totalLabel'
}

// ───────────────────────── counts ─────────────────────────

interface Count { value: number, sent: Sentence, s: number, e: number, old: boolean, vague: boolean, range: boolean, relative: boolean, lo?: number }

const COUNT_STOP = /\b(?:days?|weeks?|months?|years?|hours?|seconds?|minutes?|to|of|for|per|and|or|in|on|is|are|with|the|a|at|by|from|that|which|we|you|your|our|will|would|can|products?|items?|percent|dollars?|usd|times?|rounds?|sets?|revisions?|lives?|if|after|before|when)\b/
const HYPOTHETICAL = /bonus|exceeds?\b|potential(?:ly)?|possibl[ey]|could turn into|future|long[- ]term|ongoing|down the (?:line|road)|if (?:it|this|all|things?|the first) (?:goes?|performs?|works?)|opportunity for more|additional (?:\w+ )?later|might (?:add|expand|extend)|may (?:add|expand|extend)|option to (?:add|extend|renew)/

/** "a long term thing, 4 videos a month for 3 months": the schedule makes it an offer, whatever it is called. */
// "$800 for one video plus a bonus of $5 per 1,000 views": the bonus is tacked on; the video before it is real
const tackedOn = (text: string): string => text.replace(/(\b(?:videos?|vids?|posts?|tiktoks?|clips?)\b[^.!?]{0,20})\b(?:plus|and|with|as well as)\s+(?:a |an |the )?(?:\$\s?[\d,.]+k?\s)?(?:\w+ ){0,2}?bonus.*$/, '$1')
const hypothetical = (text0: string): boolean => { const text = tackedOn(text0); return HYPOTHETICAL.test(/\b\d+\s+(?:videos?|vids?|posts?|tiktoks?|clips?)\s+(?:a|per|each|every)\s+(?:month|week)\b/.test(text) ? text.replace(/long[- ]term|ongoing/g, ' ') : text) }

function scanCounts(sent: Sentence, unit: string): Count[] {
  const t = sent.text
  const out: Count[] = []
  const push = (value: number, s: number, e: number, extra: Partial<Count> = {}) => {
    if (out.some(c => s < c.e && e > c.s)) return
    const before = t.slice(0, s)
    // "the cookie one (video 3)" names a video; it does not count them
    if (/^one\s*\(/.test(t.slice(s, e)) && /\bthe \w+ $/.test(before)) return
    if (/\b(?:video|vid|draft|clip) #?\d (?:post|posts|go|goes|going|be|is|was|can|will|should|and (?:video|vid|draft|clip) \d)\b/.test(t.slice(Math.max(0, s - 7), e + 16))) return
    out.push({
      value, sent, s, e,
      old: /(?:instead of|rather than|\bnot|\bvs\.?|versus|original(?:ly)?|initial(?:ly)?|previous(?:ly)?|down from|up from|(?:not|n't|never) (?:want(?:ed)?|need(?:ed)?|ask(?:ed|ing)? for|said|say|mention(?:ed)?|looking for)|forget the)\s+(?:the\s+)?$/.test(before) || /\b(?:ignore|disregard)\b[^.!?]{0,60}\b(?:about|on|re) (?:dropping|going|moving|switching|cutting|changing) (?:down )?to\s+$/.test(before) || /^\s*(?:is|are|was|would be)? ?not enough\b|^\s*(?:is|are) too (?:few|little|many)\b/.test(t.slice(e)),
      vague: false, range: false,
      relative: /\b(?:more|additional|extra|another|bonus|further)\b/.test(t.slice(s, e)) || /\b(?:another|additional|extra|add)\s*$/.test(before),
      ...extra
    })
  }
  // ranges first: "2-3 videos", "2 to 3 videos", "2 or 3 videos"
  for (const h of all(new RegExp(`(?<![\\w$.,/])(${CNT})\\s?(?:-|to|or|vs\\.?|versus)\\s?(${CNT})\\s+((?:[a-z][a-z'/-]*\\s+){0,3}?)(${unit})\\b`), t)) {
    if (COUNT_STOP.test(h.m[3] ?? '')) continue
    const lo = toNum(h.m[1]!), hi = toNum(h.m[2]!)
    if (hi > lo) push(hi, h.s, h.e, { range: true, lo })
  }
  for (const h of all(new RegExp(`(?<![\\w$.,/-])(${CNT})(?!-off|-time|-stop)(?:\\s?x)?\\s*[-(]?\\s*((?:[a-z][a-z'/-]*\\s+){0,3}?)(${unit})\\b`), t)) {
    if (COUNT_STOP.test(h.m[2] ?? '')) continue
    if (unit === VIDEO_UNIT && /^\s*(?:lives?\b|live ?streams?)/.test(t.slice(h.e))) continue
    if (/^(?:single|a single)$/.test(h.m[1]!) && /\bany\s*$/.test(t.slice(0, h.s))) continue
    push(toNum(h.m[1]!), h.s, h.e)
  }
  for (const h of all(new RegExp(`\\b(${unit})\\s*(?:x|\\*|:|=|-|\\()\\s*(\\d{1,2})\\b(?!\\s?(?:%|days?|weeks?|months?|k\\b|-|/|\\.\\d))`), t)) push(toNum(h.m[2]!), h.s, h.e)
  for (const h of all(/\bx\s?(\d{1,2})\s+/, t)) {
    if (new RegExp(`^(?:[a-z-]+\\s){0,2}${unit}\\b`).test(t.slice(h.e))) push(toNum(h.m[1]!), h.s, h.e)
  }
  if (unit === VIDEO_UNIT) {
    for (const h of all(new RegExp(`(?<![\\w$.,/-])(${CNT}) of (?:them|these|those)\\b`), t)) push(toNum(h.m[1]!), h.s, h.e)
    for (const h of all(new RegExp(`\\bfor (?:all|the) (${CNT})\\b(?!\\s?(?:days?|weeks?|months?|years?|lives?|hours?|of\\b|%))(?=\\s*(?:[,.;!?)]|$|and\\b|so\\b|i\\b|we\\b|if\\b))`), t)) push(toNum(h.m[1]!), h.s, h.e)
    for (const h of all(new RegExp(`(?<![\\w$.,/-])(${CNT})[- ]video\\b(?!s)`), t)) push(toNum(h.m[1]!), h.s, h.e)
    for (const h of all(/\b(?:a few|several|some|multiple|a handful of|a series of|a bunch of)\s+(?:[a-z-]+\s){0,2}?(?:videos?|tiktoks?|posts?|clips?)\b/, t)) push(0, h.s, h.e, { vague: true })
  }
  return out
}

interface CountResult { field: FieldRead | null, unresolved: Unresolved | null }

function resolveCounts(sentences: Sentence[], unit: string, key: TermKey): CountResult {
  let hits = sentences.filter(s => !hypothetical(s.text) && !/\b(?:never|did not|didn't|not) (?:ask(?:ed|ing)?|mention(?:ed)?|request(?:ed)?|want(?:ed)?|say|said)\b/.test(s.text)).flatMap(s => scanCounts(s, unit))
  // "2 videos per month for 3 months"
  for (const c of hits) {
    const after = c.sent.text.slice(c.e)
    const per = /^\s?(?:per|a|each|every|\/)\s?(month|mo\b|week|wk\b)/.exec(after)
    if (!per) continue
    const span = new RegExp(`(?:for|over|across)\\s+(?:the next\\s+|a period of\\s+)?(${CNT})\\s+${per[1]!.startsWith('m') ? 'months?' : 'weeks?'}`).exec(c.sent.text)
    if (span) c.value = c.value * toNum(span[1]!)
    else c.vague = true
  }
  hits = hits.filter(c => !c.old)
  // a breakdown in brackets is the same videos again: "2 videos (1 Reel, 1 TikTok)"
  hits = hits.filter(c => !(/\([^)]*$/.test(c.sent.text.slice(0, c.s)) && hits.some(o => o !== c && o.sent === c.sent && o.e <= c.s)))
  // a remark about our quote is not a request: "three videos is exactly three times one video", "you quoted $1,675 for one video"
  const aside = (c: Count) => /\byou quoted\b|\bi note your\b|\byou are charging\b|\byou(?:'re| are) asking\b|\byour (?:own )?(?:figures?|quote|price)\b|\btimes one\b|\bis pointless\b|\bnot worth\b|\bno point\b|\bvolume discount\b/.test(c.sent.text)
  if (hits.some(aside) && hits.some(c => !aside(c))) hits = hits.filter(c => !aside(c))
  // a report of what has happened is not a request: "both videos went live on 20 January"
  hits = hits.filter(c => !/^\s?(?:(?:have |has )?(?:went|gone) live|(?:are|is) (?:now |all |both |already )*(?:live|posted|published|up)\b(?! (?:by|before))|(?:was|were|got|have been|has been) (?:all |both |now |already )*(?:posted|published|delivered|approved))/.test(c.sent.text.slice(c.e)))
  // a decision settles it: "we wanna go back to 3 vids", "to be exact: 2 videos"
  const decided = (c: Count) => /\b(?:go(?:ing)? back to|lets? (?:just )?(?:do|go with)|let's (?:just )?(?:do|go with)|we(?:'ll| will) (?:go with|take|do)|to be exact|settle on|stick(?:ing)? (?:with|to))\s*:?\s*$/.test(c.sent.text.slice(0, c.s))
  if (hits.some(decided)) hits = hits.filter(decided)
  const asksQuote = (c: Count) => /\b(?:quote (?:me|us)\b|separately|to compare|so (?:i|we) can compare|what would|how much (?:for|would|is)|unit price|price (?:for|of|on)|pricing (?:for|on)|if we (?:take|took|did|do|book(?:ed)?|went|go)\b)/.test(c.sent.text)
  if (hits.some(asksQuote) && hits.some(c => !asksQuote(c))) hits = hits.filter(c => !asksQuote(c))
  if (!hits.length) return { field: null, unresolved: null }
  const evidence = hits[0]!.sent.orig
  // "add one more video, so 4 videos in total instead of 3": the stated total is the count
  const inTotal = hits.find(c => !c.relative && !c.vague && !c.range && /^\s?(?:in total|total\b|altogether|in all|overall|all told)/.test(c.sent.text.slice(c.e)))
  if (inTotal && hits.some(c => c.relative)) hits = hits.filter(c => !c.relative)
  const problem = hits.find(c => c.vague || c.range || c.relative)
  if (problem) {
    // "2 or 3 videos": the lower end is a candidate too
    const lowN = problem.range ? problem.lo ?? 0 : 0
    return { field: null, unresolved: { key, kind: problem.range ? 'range' : 'ambiguous', candidates: uniq([...(lowN > 0 ? [lowN] : []), ...hits.filter(c => c.value > 0).map(c => c.value)]), evidence: problem.sent.orig } }
  }
  const values = uniq(hits.map(c => c.value))
  if (values.length === 1) return { field: { value: values[0]!, evidence, basis: 'explicit' }, unresolved: null }

  // several counts in one sentence joined by "and"/"plus" add up ("1 unboxing video and 2 reviews")
  const bySentence = new Map<number, Count[]>()
  for (const c of hits) bySentence.set(c.sent.index, [...(bySentence.get(c.sent.index) ?? []), c])
  const totals: number[] = []
  for (const group of bySentence.values()) {
    group.sort((a, b) => a.s - b.s)
    let total = group[0]!.value
    let ok = true
    for (let i = 1; i < group.length; i++) {
      const between = group[i]!.sent.text.slice(group[i - 1]!.e, group[i]!.s)
      if (/\bor\b|\bvs\b|versus|instead|rather|either|what about|how about|compared|\balternatively\b/.test(between)) { ok = false; break }
      // "quote 2 videos and 4 videos, each with and without exclusivity": packages to compare, not a sum
      if (/\b(?:each|both) (?:with|one|option|package|priced|quoted)\b|\bcompare\b|\bside by side\b|\bwith and without\b|\bseparately\b/.test(group[i]!.sent.text)) { ok = false; break }
      if (group[i]!.value === group[i - 1]!.value && !/\bplus\b|\+|as well as|along with|another|more\b/.test(between)) continue
      if (/\band\b|\bplus\b|\+|&|,|as well as|along with/.test(between)) total += group[i]!.value
      else if (group[i]!.value !== group[i - 1]!.value) { ok = false; break }
    }
    if (!ok) return { field: null, unresolved: { key, kind: 'ambiguous', candidates: values, evidence: group[0]!.sent.orig } }
    totals.push(total)
  }
  const distinct = uniq(totals)
  if (distinct.length === 1) return { field: { value: distinct[0]!, evidence, basis: 'explicit' }, unresolved: null }
  // a later sentence that revises ("let's make it 2 videos") wins
  const last = [...bySentence.keys()].sort((a, b) => a - b).at(-1)!
  const lastSent = sentences.find(s => s.index === last)!
  if (/\bnow\b|instead|actually|chang\w+|reduc\w+|increas\w+|bump|drop|down to|make it|let's do|how about|could we do|can we do|scale (?:back|down|up)|start with/.test(lastSent.text)) {
    const total = totals.at(-1)!
    return { field: { value: total, evidence: lastSent.orig, basis: 'inferred' }, unresolved: null }
  }
  // a sum line restating the parts ("3 videos total: 1 unboxing, 2 reviews")
  const max = Math.max(...distinct)
  if (distinct.filter(v => v !== max).reduce((a, b) => a + b, 0) === max) return { field: { value: max, evidence, basis: 'inferred' }, unresolved: null }
  return { field: null, unresolved: { key, kind: 'conflict', candidates: values, evidence } }
}

// ───────────────────────── durations ─────────────────────────

type DurField = 'usageRightsDays' | 'sparkAdsDays' | 'exclusivityDays' | 'turnaroundDays' | 'netDays' | 'ignore'

const DUR_KEYWORDS: [DurField, RegExp][] = [
  ['sparkAdsDays', /spark|\bdays? (?:of )?ads\b|\b(?:with|plus|and|\+) (?:paid )?ads\b(?! (?:team|manager|agency|budget|spend))|\bpaid ads\b|\brun(?:ning)? (?:paid )?ads (?:on|with|behind|using|from) (?:it|them|the|these|those|your|her)\b|\bads thing\b|whitelist\w*|allowlist\w*|ad code|ads? authorization|authorization code|auth code|boost code|partnership ads?|dark post\w*|paid amplification|run (?:it|them|(?:the|a|one) (?:\w+ ){0,3}(?:video|content|reel|clip)s?) as (?:an? )?(?:paid )?ads?|\b(?:us |we |you |them |brand )?running (?:it|them|the (?:videos?|vids?|content)) as (?:paid )?ads\b|\bdays? (?:of )?paid ads\b|as a paid ad\b|paid ad usage(?= \(spark)|ads? access|boost(?:ing)? (?:it|the|your)/],
  ['exclusivityDays', /exclusiv\w+(?: (?:in|within|for|across) (?:the|our|your|this|that) (?:[\w-]+\s){0,3}(?:category|space|vertical|niche|sector|industry|market))?|non-?compet\w+|competitors?|competing|no (?:other|competing|similar) (?:[\w-]+\s){0,2}(?:brands?|products?|companies)|other (?:[\w-]+\s){0,2}brands?\b(?! (?:deals?|partners?|work))|same category|category lock/],
  ['usageRightsDays', /usage|licens\w+|repurpos\w+|repost\w*|content rights|rights? to (?:use|the content|post|share|repost)|rights|use (?:the|your|this|these|it) (?:content|video|footage|clip|asset)?s?|organic (?:use|rights)|paid media|ours to use|to use (?:it|them|the content|in perpetuity)|across (?:our|all) (?:site|channels|platforms|socials)|on (?:our|my) (?:own )?(?:\w+ )?(?:site|website|socials?|social media|channels|pdp|page|emails?|ads|listings?|store|shop)|on the (?:website|web ?site|online store|product pages?)|use (?:it |them )?(?:on|in|for) (?:the |our |an? )?(?:amazon|shopify|etsy|walmart|website|web ?site|site|store|shop|listings?|product pages?|ads)|ownership|own the (?:content|video)s?|copyright|buy-?out|work[- ]for[- ]hire|intellectual property/],
  ['netDays', /\bbalance\b|\bthe rest\b|\bremainder\b|\bpay(?:ment|out)?s?\b|(?<!organic\s?(?:\+|&|and|or|\/|,)\s?)\bpaid\b(?! (?:and|or|media|ads?|usage|social|amplification|partnership|\+|&))|invoice\w*|remit\w*|\bnet\b|processed/],
  ['turnaroundDays', /turn ?around|post(?:ed|ing)? (?:it |them |the \w+ )?(?:within|in)|go(?:es)? live (?:within|in)|live within|deliver\w* (?:within|in)|(?:of|after|from) (?:receiv\w+|getting|sign\w+|product (?:arrival|delivery)|arrival|kick-?off|the brief|delivery)|drafts? (?:within|in|due)|deadline|(?:you|she|he|they|creators?|maya)(?:'ll| will| would|'d)? (?:only )?have \w+ days|have \w+ days (?:to|from|after|once)|content (?:within|in|due)|due (?:within|in)|submit\w* (?:within|in)/],
  ['ignore', /\blink in (?:your |her |his |the |maya'?s )?(?:bio|profile)\b|\bbio link\b|\bin (?:your|her|the) bio\b|\bpin(?:ned)?\b|\bstor(?:y|ies) highlights?\b|\b(?:posted|spread|spaced|staggered|rolled out|released|delivered) (?:out )?(?:over|across)\b|\bvideos? (?:over|across)\b|\bone (?:roughly |about )?every\b|\bship\w*|arriv\w+|delivery takes|in business|founded|years? old|sale (?:ends|lasts|runs)|campaign (?:runs|is|lasts|period|window|will run|duration|length)|launch\w*|for the next|over (?:the )?(?:next|a)|per month|a month for|trial|warranty|returns?|guarantee|supply|flight|runs? for|\bago\b|last \d|past \d|within the first|cookie|attribution|response|respond|reply|get back|hear back|expires?|post(?:ing)? schedule|spread (?:over|across)|across|cadence/]
]
const PERPETUAL_RE = /perpetual(?:ly)?|perpetuity|forever|indefinite(?:ly)?|unlimited (?:time|duration|term|usage)|lifetime|no (?:expir\w+|time limit|end date)|evergreen|without (?:a )?time limit|in full and forever|(?:copyright|\bip\b|intellectual property) (?:transfer|assignment)|transfer (?:of )?(?:the |all |full )?(?:copyright|ip\b|ownership|rights)|(?:full|complete|total|outright) (?:buy-?out|ownership|copyright)|(?<!\d[- ]?(?:day|month|year)s? )buy-?out(?! (?:for|of) \d)|work[- ]for[- ]hire|own (?:the |all )?(?:content|videos?|footage|rights) outright/
const MISSING_KEYWORDS: [TermKey, RegExp][] = [
  ['sparkAdsDays', /spark ads?|spark codes?|whitelist\w*|allowlist\w*|ad codes?|authorization codes?|partnership ads?|(?<=\b(?:no|without|drop the|forget the|skip the|remove the|minus the|minus)\s)(?:paid )?ads\b/],
  ['exclusivityDays', /exclusiv\w+|non-?compete/],
  ['usageRightsDays', /usage rights?|usage|licens\w+|repurpos\w+|rights? to (?:use|repost|share)|content rights|use (?:the|your|this) (?:content|video|footage)s?|repost\w*/]
]
const NEGATED = /(?:\bdrop(?:ping)?\b|\blos(?:e|ing)\b|\bditch(?:ing)?\b|\bleav(?:e|ing) out\b|\bdo(?:ing)? without\b|\bnix(?:ing)?\b|\bstrip(?:ping)?(?: out)?\b|\bforget\b|\bskip(?:ping)?\b|\bremov\w+|\bscrap\b|\btake out\b|\bminus\b|\bcut\b|\bno\b|\bnot\b|without|don't need|do not need|won't need|not asking for|\bnon-?|zero|waiv\w+|n't require|not requir\w+|no need for)\s*(?:[\w-]+\s){0,3}$/
/** Asking what a right is, or saying it is not decided, is not asking for it. */
const UNDECIDED = /understand|what (?:it|they|that|this) (?:is|are|means?|does|do)|don't know|do not know|explain|haven't decided|have not decided|not sure|not decided|only asked|just asked|don't assume|curious|wondering|keep seeing/
/** The brand quoting our own offer back at us. */
const ECHO = /\b(?:your|the) (?:quote|offer|proposal|email|counter|reply|message)\b|\byou (?:quoted|said|listed|included|wrote|mentioned)\b|still (?:lists|has|includes|shows|contains)/
const REQUEST_CUE = /need|want|like|requir\w+|request\w*|ask(?:ing)? for|includ\w+|with\b|plus|along with|must|expect|standard|grant|provide|give us|\bget\b|secure|comes with|also|\+|^\s*[-*•]|\bwe (?:will |can |would |plan to |are going to |intend to |'ll )?$/

interface Dur { value: number, s: number, e: number }

function unitDays(unit: string): number {
  if (unit.startsWith('d')) return 1
  if (unit.startsWith('w')) return 7
  if (unit.startsWith('m')) return 30
  return 365
}

/** Whole years of months count as years: 12 months is 365 days, not 360. */
function spanDays(n: number, unit: string): number {
  if (unit.startsWith('m') && n % 12 === 0) return n / 12 * 365
  return n * unitDays(unit)
}

function scanDurations(t: string): Dur[] {
  const out: Dur[] = []
  for (const h of all(new RegExp(`(?<![\\w$.])(\\d{1,3}|${W}|an?)(?:\\s?-\\s?|\\s)?(?:full\\s|business\\s|calendar\\s|working\\s)?(days?|weeks?|wks?|months?|mos?|years?|yrs?)\\b`), t)) {
    const raw = h.m[1]!
    if (/^an?$/.test(raw) && !/(?:for|of|lasting|is|within|over|than|after|least|about|around|up to)\s*$/.test(t.slice(0, h.s)) && !/^(?:'s|s')?\s(?:of\s|worth of\s)?(?:usage|exclusiv|spark|(?:paid\s)?ads\b|whitelist|licen[cs])/.test(t.slice(h.e))) continue
    // ranges "5-7 days": take the larger bound
    out.push({ value: spanDays(toNum(raw), h.m[2]!), s: h.s, e: h.e })
  }
  // "from 90 days down to 30"
  for (const h of all(/\d{1,3}\s?(days?|weeks?|months?)\s(?:down\s|up\s)?to\s(\d{1,3})\b(?!\s?(?:days?|weeks?|months?|%|\$|videos?))/, t)) {
    out.push({ value: spanDays(toNum(h.m[2]!), h.m[1]!), s: h.e - h.m[2]!.length, e: h.e })
  }
  for (const h of all(PERPETUAL_RE, t)) out.push({ value: PERPETUAL, s: h.s, e: h.e })
  return out.sort((a, b) => a.s - b.s)
}

function gap(aS: number, aE: number, bS: number, bE: number, t: string): number {
  const [lo, hi] = aE <= bS ? [aE, bS] : [bE, aS]
  if (hi <= lo) return 0
  const between = t.slice(lo, hi)
  return between.length + 15 * (between.match(/[,;:(]|\band\b|\bbut\b/g)?.length ?? 0)
}

// ───────────────────────── main ─────────────────────────

const OPTION_INDEX: Record<string, number> = { 'a': 0, 'b': 1, 'c': 2, 'd': 3, '1': 0, '2': 1, '3': 2, '4': 3, 'one': 0, 'two': 1, 'three': 2, 'four': 3, 'first': 0, 'second': 1, 'third': 2, 'fourth': 3, '1st': 0, '2nd': 1, '3rd': 2, '4th': 3 }
const ACCEPT_CUE = /\b(?!go(?:ing)? with (?:another|someone|a different|other))(?:(?<!(?:n['’]t|\b(?:not|never|neither|none|nothing|nor|nobody|no one|doubt\w*|doubtful|unsure|unlikely|hardly|barely|if|whether|unless|cant|wont|dont|doesnt|didnt|cannot|no way|unconvinced|wish|hoped?|hoping))\b(?:(?!\b(?:so|and|but|then|therefore|though|however|while|whereas|because|since|hence|thus|which means)\b)[^.!?\n,;:—–]){0,60})works? (?:for us|for me|great|perfectly|well|on our end)|(?<!(?:n['’]t|\b(?:not|never|neither|none|nothing|nor|nobody|no one|doubt\w*|doubtful|unsure|unlikely|hardly|barely|if|whether|unless|cant|wont|dont|doesnt|didnt|cannot|no way|unconvinced|wish|hoped?|hoping))\b(?:(?!\b(?:so|and|but|then|therefore|though|however|while|whereas|because|since|hence|thus|which means)\b)[^.!?\n,;:—–]){0,60})(?:that|this) works|sounds (?:good|great|perfect|fair|like a plan)|(?:like|love|happy|glad|ready|excited) to (?:go|move|proceed) (?:with|forward|ahead)|let's (?:just )?(?:go|do|move|proceed|lock|make it happen|get started|roll)|go(?:ing)? (?:ahead )?with|we(?:'ll| will) (?:take|go with|do)|i(?:'ll| will) (?:take|go with)|(?:we|i)(?:'ll| will| can) (?:stretch|make) (?:to )?(?:it|that)(?: work)?\b(?! (?:if|with|for|at)\b)|we accept|i accept|accepted|my acceptance|our acceptance|as (?:you )?quoted|approved|we(?:'re| are) (?:good|happy|fine|in\b(?! (?!for\b|at\b|with\b|on\b|then\b|so\b|and\b|if\b|as\b|too\b)\w)|on board|aligned|all set)|i(?:'m| am) (?:good|happy|fine|in\b(?! (?!for\b|at\b|with\b|on\b|then\b|so\b|and\b|if\b|as\b|too\b)\w)|on board)|happy with|it's a deal|we have a deal|agreed|send (?:over |us |me |through )?(?:the |a |an )?(?:contract|agreement|paperwork|invoice)|(?<!(?:please|kindly|can you|could you|will you|would you|you|to|and|then) )confirm(?:ing)?\b(?! (?:when|if|whether|once|receipt|you\b|that you|your|the address|delivery|arrival|it (?:has|arrived)))|confirmed\b|locked? (?:it |this )?in|green ?light|good to go|is perfect|looks (?:good|great|perfect)|all good|count us in|sign us up|you've got a deal|(?:we(?:'re| are)|i(?:'m| am)) back in\b|same terms as before|(?:please|kindly|you may|you can) (?:proceed|go ahead)\b(?! (?:to |and )?(?:post|publish|ship|send|share|with (?:the )?(?:post|draft|shoot|film)))|we (?:will|would like to|wish to|are happy to|are pleased to) proceed\b(?! (?:at|if|provided|once|when|only|with (?:another|a different|someone))))/
/** A yes that hangs on a condition: "deal, as long as you can start next week". */
/** A yes with something carved out, or something assumed to be included. */
export const YES_EXCEPT = /\b(?:yes|yep|yeah|ok(?:ay)?|confirm(?:ed)?|agreed?|deal|fine|works?|good|everything|all (?:good|fine))\b[^.!?\n]{0,30}\b(?:except|excluding|apart from|other than|minus|aside from|but not|just not)\b|\b(?:assuming|provided|as long as|so long as|given|if)\b[^.!?\n]{0,50}\b(?:is|are|be|being|comes?) (?:all |also )?included\b|\b(?:incl(?:uding|usive of|udes?)|with) (?:the |all |full |unlimited |perpetual )?(?:usage|rights|whitelist\w*|spark ads?|paid ads|exclusiv\w*|raw (?:footage|files)|all taxes|taxes)\b[^.!?\n]{0,20}\b(?:included|right|yes|correct)?\s*[.!?]?\s*$/
export const HANGS = /\b(?:works?(?: for (?:us|me))?|deal|agreed?|accept(?:ed)?|yes|yep|yeah|ok(?:ay)?|fine|sounds good|we(?:'re| are) in|go ahead|happy to (?:go ahead|proceed|sign))\b[,!]?\s+(?:\w+\s){0,3}?(?:if|as long as|so long as|provided(?: that)?|assuming|on (?:the )?condition(?: that)?|only if|but only if)\s+(?:you|u|she|maya|we|it|they|the|that|this|there)\b/i
/** A plain yes at the start of a sentence. */
const AFFIRM = /(?:^|[.!?\n]\s*)(?:(?:ok(?:ay)?|oh|great|perfect|hi \w+)[,! ]+)?(?:yes|yep|yeah|yup|correct|exactly|deal|done|fine)\b(?!\s*,?\s*(?:but|if|though|however|\?|print|by me if|with (?:me|us) if))|\b(?:we|i) agree\b|(?:^|[.!?\n]\s*)(?:ok(?:ay)?[,! ]+)?agreed?\s*(?:[.!]|$)|\bno objections?\b(?! (?:if|as long|provided|unless))|\bcan'?t say no to (?:that|this|it)\b|\bcan'?t complain\b|\bdon'?t see why not\b|\b(?:no|don'?t have any|do not have any|have no|haven'?t got any) (?:issues?|problems?|concerns?|complaints?) (?:with (?:that|this|it|any of (?:that|it|this))|here|from (?:us|me|our (?:side|end)))\b|\bcouldn'?t be happier\b|\b(?:happy|glad|ready|pleased|delighted|keen) to proceed\b(?! (?:if|once|when|provided|only|at \$?\d|with (?:another|a different|someone)))|agree to (?:all|the|these|those|everything|it)|(?:take|accept|taking|accepting) (?:your|the|that|this) (?:offer|quote|terms|deal|price|figure)|prepared to accept|(?:as|is) our acceptance|that(?:'s| is) (?:right|correct)|all correct|looks (?:right|correct)|(?:said|saying|says) (?:yes|ok(?:ay)?|go|it'?s a go)\b|(?:^|[.!,;\n]\s*)(?:so |please |pls |yes,? )?go ahead\b|\bdeal\s*[!\u{1F389}]/u
/** They have not said yes yet: someone else still has to approve. */
/**
 * A yes only counts when nothing in its own clause turns it round. "We are not happy with that", "I can't confirm that",
 * "this hasn't been approved", "yeah, no.", "sounds good in theory but no": each holds a word that would read as a yes on its own.
 */
const YES_NEG_BEFORE = /(?:n['’]t|\b(?:not|never|neither|none|nothing|nor|nobody|no one|doubt\w*|doubtful|unsure|unlikely|hardly|barely|if|whether|unless|cant|wont|dont|doesnt|didnt|isnt|arent|wasnt|havent|hasnt|cannot|no way|unconvinced|wish|hoped?|hoping|far from))\b(?:(?!\b(?:so|and|but|then|therefore|though|however|while|whereas|because|since|hence|thus|which means)\b)[^.!?\n,;:—–]){0,60}$/
const YES_VOID_AFTER = /^[^.!?\n]{0,40}?(?:\bbut\b[^.!?\n]{0,60}(?:\b(?:no|not|cannot|unable|dealbreaker|deal-breaker|pass|decline)\b|n['’]t\b|\bcant\b|\bwont\b)|\buntil (?:we|i) (?:saw|heard|read|got|looked)\b|\bin theory\b)|^\s*,?\s*(?:no|nope|nah)\b(?! (?:problem|problems|worries|issue|issues|objection|objections|complaints?|questions?|need|rush|changes?|notes|concerns?))|^,?\s*right[.!]+\s*[^.!?\n]*\?/
function yesIn(text: string): boolean {
  // "we'd be happy with half that": a yes to something other than the offer
  const t = text.replace(/\b(?:happy|good|fine|ok(?:ay)?|comfortable) (?:with|at) (?:half|less|a (?:lower|smaller|reduced|different)|something (?:lower|less|closer))\b/g, ' ')
  for (const re of [ACCEPT_CUE, AFFIRM]) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
    for (let m = g.exec(t); m; m = g.exec(t)) {
      if (m[0].length === 0) { g.lastIndex++; continue }
      // an anchored cue takes the sentence break with it: the words of the cue start after it
      const lead = /^[.!?\n\s]*/.exec(m[0])![0].length
      if (!YES_NEG_BEFORE.test(t.slice(Math.max(0, m.index + lead - 90), m.index + lead)) && !YES_VOID_AFTER.test(t.slice(m.index + m[0].length, m.index + m[0].length + 140))) return true
    }
  }
  return false
}
const PENDING = /\blet me think|\b(?:yes|ok(?:ay)?|agreed?|fine|good|deal|works?|on board|in) in (?:principle|theory)\b|\b(?:in principle|tentatively|provisionally),? (?:yes|ok(?:ay)?|agreed|we(?:'re| are) (?:in|on board|good|fine|happy))\b|\b(?:tentative|provisional|soft|conditional) (?:yes|ok(?:ay)?|agreement|go[- ]ahead)\b|\b(?:just |still |only |first )?(?:need|needs|have|has|got|want) to (?:just |first |quickly )?(?:double[- ]?check|check|confirm|verify|run|crunch|review|look (?:at|over)|go over|sanity[- ]check) (?:the |my |our |these |those )?(?:numbers|budget|figures|math|maths|sums|costs|finances)\b|\b(?:while|until|till|once|when|as soon as) (?:i|we) (?:get|have|receive|secure) (?:the |internal |final |budget |my |our )?(?:sign[- ]?off|approval|the green ?light|the ok(?:ay)?|the go[- ]ahead)\b|\bhold (?:the |that |this |your )?(?:price|quote|rate|offer)\b[^.!?\n]{0,30}\b(?:until|till|for|while)\b|\blet me (?:just |quickly |first )?(?:confirm|check|verify|double[- ]check|look into|sort out|clear|see about|get)\b[^.!?\n]{0,40}\bfirst\b|\bactually,? no\b|\bon second thought\b|\blet me (?:just |quickly |first )?(?:confirm|check|verify|clear|discuss|talk|speak|run|double[- ]check|ask)\b[^.!?\n]{0,40}\b(?:with|by|past)\s+(?:my|our|the|him|her|them|legal|finance)|\blet me (?:just |quickly |first )?(?:ask|check with) (?:my|our|the) (?:boss|manager|director|team|client|founder|partner|legal|finance)|\b(?:i|we)(?:'ll| will) (?:confirm|let you know|come back to you|revert|circle back|get back)\b[^.!?\n]{0,30}\b(?:tomorrow|monday|tuesday|wednesday|thursday|friday|next week|later|soon|shortly|once|after|when|by (?:end of|eod|eow))\b|not (?:quite |really |exactly )?a yes\b|not yet a yes|once (?:that|this|it)(?:'s| is) (?:right|fixed|changed|sorted|done|corrected|updated),? (?:i|we)(?:'ll| will) confirm|not ready to (?:commit|agree|sign|confirm|decide|say yes)|(?:only|just) an idea\b|(?:don't|do not|dont) send (?:an?|the|any) (?:agreement|contract)(?! (?:until|before|unless|without))|(?:no|don't have (?:the |a |any )?) ?budget (?:until|yet|before|till)|interested in principle|need to think|think (?:about it|it over|on it)|sleep on it|(?:get|come) back to you|run (?:it|this|that) (?:by|past)|not sure yet|give me (?:a |some )?(?:day|few|sec|minute|time)|before (?:i|we) (?:can )?(?:formally |officially )?(?:confirm|commit|sign|agree|say yes|accept|approve)|(?:need|needs|have|has|must|got) (?:to )?(?:first )?(?:check|run|clear|confirm|discuss|take|get|talk|speak)\b[^.!?\n]{0,60}\b(?:boss|director|manager|client|team|founder|cofounder|co-founder|partner|legal|finance|approval|sign[- ]?off|him|her|them)|subject to (?:\w+ )?(?:approval|sign[- ]?off)|pending (?:\w+ )?(?:approval|sign[- ]?off)|\bnot (?:yet )?(?:approved|confirmed|agreed|decided|signed off)|haven'?t (?:yet )?(?:decided|agreed|confirmed|approved)|(?:did not|didn't|not|wasn't|never) (?:say|saying|said) yes|can(?:'t|not) (?:confirm|commit|agree) (?:yet|until|before|anything)/
/** After we recorded an agreement: the brand says it never agreed. */
const NOT_AGREED = /not what (?:i|we) (?:offered|said|agreed|proposed|asked)|(?:i|we) said \$?\d[\d,.]*k?,? not \$?\d|(?:did not|didn't|never|not|wasn't|was not) (?:say|saying|said) yes|(?:did not|didn't|have not|haven't|wasn't|was not|never) (?:yet )?(?:agree|agreed|agreeing|confirm|confirmed|confirming|accept|accepted|accepting)\b|\b(?:i am|i'm|we are|we're) not (?:yet )?approved|(?:don't|do not) send (?:the |any |an )?(?:agreement|contract)(?: yet)?(?! (?:until|before|unless|without))|wasn't (?:a|my|our) (?:yes|confirmation|acceptance)|not (?:a|my|our) (?:yes|confirmation|acceptance) yet/
/** "I was not withdrawing", "not saying we want to stop": a denial is not a refusal. */
const DENIED = /(?:\bnot|n't|\bnever|\bwithout)\s+(?:\w+\s+){0,3}?(?:withdraw\w*|walk(?:ing)? away|cancel\w*|pass(?:ing)?\b|declin\w+|pull(?:ing)? out|back(?:ing)? out|stop(?:ping)?\b|moving on|going with (?:another|someone)|no longer)[^.!?\n]{0,25}/g
const REJECT_CUE = /\b(?:(?:we(?:'re| are)|i(?:'m| am)) out\b(?! (?:of (?:the )?(?:office|town|stock|pocket|country)|until|till|on|for|this|next|all|sick|at\b))|pass\b|pass on|go(?:ing)? with (?:another|someone|a different|other)|went with|found (?:another|someone)|moving on|(?:will|can|do) ?not continue|won't continue|(?:choose|chose|chosen|picked|selected) (?:an)?other|paused (?:all|the|this|our)|can't take up|(?:a |another |in a )different direction|another direction|no longer (?:interested|moving forward|able to proceed|pursuing)|won't be (?:moving forward|able to (?:move forward|proceed|make (?:it|this) work)|proceeding)|not (?:going to|gonna) (?:work|be able|move)|can(?:'t|not) (?:move forward|make (?:it|this|that|the numbers) work|proceed)|have to decline|must decline|decided (?:not to|to go with (?:other|another|different|someone))|not (?:a|the right) (?:fit|match)|out of (?:our )?(?:budget|range|reach)|beyond (?:our|what we)|withdraw\w*|close (?:this|the) (?:out|loop)|best of luck|wish you (?:all )?the best|maybe (?:next|another) time|(?:circle|reach) back (?:in|next|out (?:in|next))|revisit (?:this )?(?:in|next|down|later)|not (?:able|in a position) to (?:meet|match|move|proceed)|too (?:far apart|steep|rich for)|going to have to (?:pass|decline)|decline|thanks? (?:you )?any ?way|never ?mind then|forget it then|(?:we(?:'ll| will)|let'?s|i(?:'ll| will)) leave it(?: there| at that| for now)?)\b/
const PICK_VERB = /\b(?:go(?:ing)? (?:with|for)|choose|chose|pick|take|prefer|select|want|like|proceed with|book|do)\b/
const NEGATIVE_CLAUSE = /too (?:high|much|expensive|steep|pricey)|can't|cannot|won't|don't|\bnot\b|\bno\b|\bnever\b|out of|above|over (?:our )?budget|beyond|unfortunately|pass on|stretch|more than we|disregard|ignore|forget|drop|remove|scrap|skip|discard|rule out|take (?:\w+ )?off|off the table|without|instead of|rather than|\bisn't\b|\bdidn't\b|did not ask|no interest|not interested|irrelevant/
/** The brand asking the creator to send something is not the brand sending product. */
const ASKS_CREATOR = /\b(?:could|can|would|will) you (?:please |kindly )?(?:send|share|ship|mail|forward)|\bsend (?:over |us |me |through )?(?:your|an?|the) (?:media kit|rates?|rate card|invoice|contract|agreement|portfolio|stats|analytics|w-?9)/
const GIFTED_LOOSE = /shipped to you|sent to you|ship you\b|free samples?|\b(?:send|ship|mail|gift)(?:ing)?\s(?:you|over|out)\b|\bto keep\b|you(?:'ll| will| would|'d)? (?:also )?(?:get|receive|keep)\b/
const GIFTED = /(?:send|ship|mail|gift)\w*\s(?:you|over|out)\s(?:[\w+&-]+\s){0,6}?(?:to keep|free|complimentary|samples?|products?|units?|kit|set|box|package|bundle|combo|model|bottle|jar|pair)\b|(?:yours )?to keep\b|(?:send|ship|gift|provide|mail)\w*\s(?:you\s|over\s|out\s)?(?:[\w-]+\s){0,4}(?:free|complimentary|gifted|pr package|pr box|samples?|products?\b)|free (?:products?|samples?|pr)\b|in exchange for (?:a |the |free |your )?(?:products?|samples?)|product[- ]only|gifted (?:collab\w*|campaign|partnership)|product seeding|complimentary (?:products?|samples?|sets?|kits?)|keep the (?:product|item)s?/
const PLEASANTRY = /how are you|hope (?:you|all|this)|how(?:'s| is) (?:it going|your|everything)|you know\?|(?<!\b(?:sizes?|colou?rs?|address|shade|flavou?r|scent|model)\b[^?]{0,40})right\?\s*$|make sense\?|sound good\?/
/** A nudge for a reply, phrased as a question. There is nothing in it to answer. */
const CHASE_Q = /\bdid my (?:last |previous |earlier )?(?:e-?mail|message|note) (?:reach|get to|make it to) you\b|\bany (?:update|updates|news|word|progress|movement|luck)\b|did you (?:get|see|receive) (?:my|this|the|our) (?:last |previous |earlier )?(?:email|message|note|offer|proposal)|have you had (?:a chance|time)|still (?:interested|keen|there|on for)|where (?:are we|do we stand|does this stand)|^\W*hello\?|anyone there|heard (?:back|anything)/
/** A real question has a question word or an inverted verb; "550?" and "maybe we go back to 3 videos?" do not. */
const INTERROGATIVE = /\b(?:what|when|how|where|which|who|whom|whose|why)\b|\b(?:do|does|did|is|are|was|were|can|could|would|will|should|shall|have|has|may|might)\s+(?:you|we|i|it|she|he|they|maya|the|this|that|there|your|our|my|an?|any|these|those)\b|\bany\s\w+/
const NEGOTIATION_Q = /is (?:it|that|this) ok(?:ay)? (?:for|with)|in your (?:range|ballpark|budget)|within your (?:range|rates?)|lowest you can go|what(?:'s| is) the lowest|best you can do|do better|would you (?:do|make|film|shoot|be up for|be down)\b|(?:could|can|would) you (?:please )?(?:redo|re-?do|trim|change|fix|remove|add|show|move|make|re-?shoot|re-?edit|swap|cut|shorten)\b|workable|go ahead\?|which is it|\baccept\b|still there|is that right|if possible|make (?:it|this|that) work|too (?:low|high|much)|what'?s next|next steps?|did you see my|(?:said|say) yes|work for you|sounds? (?:good|fair|ok|okay|reasonable)|would (?:that|this) work|can you do|could you do|are you open|open to|be interested|interested in|thoughts|what do you think|let me know|does that|does this|is that (?:ok|okay|fine|doable)|on board|would you (?:be|consider)|can we (?:do|make|get|agree|meet|move|lock)|(?:can|could|will|would) (?:you|u|she|maya) (?:meet|match|get|come (?:down )?(?:to)?) (?:us |me )?(?:there|that|halfway|half way|in the middle)|could we|willing to|any (?:flexibility|wiggle|room)|flexib|doable|how does that sound|shall we|ready to|want to (?:move|proceed|hop|jump)|(?:hop|jump|get) on a call|quick call|chat\b|collab\w*\?|partner\w*\?|work(?:ing)? (?:with us|together)|is (?:this|that) something|would you like/
/** "our product won't ship for another 3 weeks": the parcel will be late. */
/** A payment promised for later: "deposit goes out Monday". */
export const MEET_MIDDLE = /\b(?:is|was) \$\s?[\d,]+ (?:really )?(?:your|the) (?:best|lowest|final) (?:price|rate|offer|number|figure)\b|\bsplit the difference\b|\bmeet (?:me |us |you )?(?:in the middle|half-?way)\b|\b(?:any )?(?:wiggle|wriggle) room\b|\bcome down (?:a (?:bit|little)|some|at all)\b|\b(?:do|offer|manage) (?:anything|something|any(?: ?thing)? better|(?:a (?:bit|little) )?better) on (?:the |your |that )?(?:price|rate|fee|cost|pricing|number|quote)\b|\bsharpen (?:your|the) pencil\b|\b(?:any|a|some) (?:kind of |sort of |small |first[- ]time |intro(?:ductory)? |new[- ]client |partner )?discount (?:for|on) (?:a |an |our |the |this )?(?:first|new|intro\w*|initial|trial|test)\b|\b(?:a|any) better (?:price|rate|deal)\b/i
/** "can you resend the terms so I have them in one place?", "what did we agree again?" */
export const RECAP_Q = /\b(?:re-?send|recap|summari[sz]e|restate|repeat|remind me of|send (?:me |us )?(?:over )?(?:again )?|confirm|share)\s*(?:me |us )?(?:the |our |all the )?(?:agreed |final |full |deal )*(?:terms|deal terms|details of the deal|what we agreed)\b[^.?!\n]{0,50}(?:\bin one place\b|\bagain\b|\bin (?:one|a single) (?:e-?mail|message)\b|\bfor (?:my|our) records\b|\?)|\bwhat (?:did|have) (?:we|you (?:two|both|guys)?|you and \w+|she and you|they) (?:two )?agreed?(?: (?:on|to|upon))?\b|\bwhat (?:are|were) the (?:agreed |final )?terms\b|\bterms\b[^.?!\n]{0,30}\bin one place\b/i
export const PAY_PROMISE = /\b(?:deposit|payment|upfront(?: payment)?|balance|invoice|wire|transfer|funds|money|first half|second half|the rest)\b[^.?!\n]{0,30}\b(?:goes|go|going|will go|will be going) out\b|\b(?:deposit|payment|upfront(?: payment)?|balance|invoice|wire|transfer|funds|first half|second half)\b[^.?!\n]{0,30}\b(?:will be|is being|gets|is (?:scheduled|set|due) to be|should be) (?:sent|paid|processed|released|wired|transferred|issued)\b|\b(?:we(?:'ll| will)|i(?:'ll| will)|finance will|accounts will|ap will) (?:send|pay|process|release|wire|transfer|settle)\b[^.?!\n]{0,30}\b(?:deposit|payment|upfront|balance|invoice|first half|second half|the rest)\b/i
export const SHIP_DELAY = /\b(?:products?|parcel|package|shipment|samples?|units?|stock|inventory|order)\b[^.?!]{0,50}\b(?:won'?t|will not|can'?t|cannot|isn'?t going to|not going to|unable to) (?:ship|arrive|go out|be (?:ready|sent|shipped|dispatched|with you|in stock))\b|\bship(?:ping|ment)?\b[^.?!]{0,40}\b(?:is |has been |got |will be )?(?:delayed|late|pushed(?: back)?|held up|slipp\w+)\b|\b(?:products?|parcel|package|shipment|samples?|units?|order)\b[^.?!]{0,40}\b(?:ship|arrive|go out|be (?:sent|shipped|dispatched|with you))\b[^.?!]{0,30}\b(?:later than|late\b|(?:days?|weeks?) (?:later|late|behind))|\b(?:delay|hold-?up)\b[^.?!]{0,30}\b(?:shipping|shipment|product|parcel|package|customs|stock)\b/i
/** "we can add a $200 bonus if a video passes 100k views": money on top that is not part of the fee. */
export const ONLY_IF = /\b(?:only if|as long as|so long as|provided(?: that)?|on (?:the )?condition(?: that)?)\s+(?:you|u|she|maya|we|it|they|the|that|this|there)\b/i
export const EACH_OR_ALL = /\b(?:each|per (?:video|vid|post|clip))\b[^.?!\n]{0,15}\bor\b[^.?!\n]{0,20}\b(?:both|total|all|altogether|together|the (?:two|three|lot|pair|package|whole))\b|\b(?:both|total|in total|all (?:of them|three|two)?|altogether|the (?:lot|pair|package|whole thing))\b[^.?!\n]{0,15}\bor\b[^.?!\n]{0,12}\b(?:each|per (?:video|vid|post|clip))\b/i
export const PART_CANCEL = /\b(?:don'?t|do not|no longer|won'?t) (?:want|need|be needing) (?:the |a )?(?:second|2nd|third|3rd|other|remaining|rest|last|next)\b|\bcancel (?:the |video )?(?:second|2nd|third|3rd|other|remaining|rest of|last|next|two|2|three|3)\b|\b(?:skip|drop|scrap) (?:the )?(?:second|2nd|third|3rd|remaining|last) (?:video|one|post)\b/i
export const CONTENT_NOTE = /\bwe(?:'ve| have)? (?:changed|renamed|rebranded|updated)\b[^.?!\n]{0,60}\b(?:name|product|brand|handle|code|link|tagline|slogan)\b|\b(?:please|pls|kindly) (?:use|call it|refer to it as)\b[^.?!\n]{0,40}\b(?:name|that|instead|from now on|going forward)\b/i
export const BONUS_OFFER = /^(?![^.?!]*\b(?:no|not|without|instead of|rather than)\b[^.?!]{0,20}\bbonus)(?=[^?]*(?:\$\s?\d|\d\s?%|\bviews\b|\bperform|\bsales\b|\bhits?\b))[^?]*\b(?:performance |view |views |sales )?bonus(?:es)?\b/i
const DATE_WORD = '(?:the\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\b(?!\\s?(?:%|days?|weeks?|months?|videos?|vids?|k\\b))|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\b|christmas|xmas|black friday|cyber monday|thanksgiving|easter|halloween|valentine|mother|father|new year|end of (?:the )?(?:month|week|year)|next (?:week|month)|(?:our|the) launch)'
/** "we need the video by Dec 20": a date to hit, said rather than asked. */
export const DEADLINE_STATED = new RegExp(`\\b(?:need|needs|want|wants|must|has to|have to|should|would need|needed)\\b[^.?!]{0,60}\\b(?:by|before)\\s+${DATE_WORD}|\\b(?:need|needs|want|wants|must have|have to have|would need)\\s+(?:it|this|that|them|the (?:video|content|post|draft)s?)\\s+(?:live |posted |up |done |delivered |ready |out )?(?:by|before)\\s+(?:(?:this |next |this coming )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|eow|the weekend|the end of the day)`)
export const DEADLINE_WORDS = new RegExp(`\\b(?:by|before)\\s+${DATE_WORD}`)
const OFF_PLATFORM = /\b(?:stor(?:y|ies)) (?:mention|shout-?out|feature|tag|post|set|slides?|frames?)s?\b|\b(?:mention|shout-?out|feature|tag|post)\w* (?:us |it |the product )?(?:in|on) (?:a |your |her |an? \w+ )?stor(?:y|ies)\b|\b(?:ig|insta|instagram|facebook|fb|snapchat|pinterest)\s+(?:stor(?:y|ies)|posts?|carousels?|feed posts?|reels?)\b|\bstor(?:y|ies)\s+(?:on|for|to)\s+(?:(?:your|her|maya'?s?)\s+)?(?:ig|insta|instagram|facebook|fb|snapchat)\b|\byoutube\s+shorts?\b|\byt shorts?\b|\b(?:cross-?post\w*|post(?:ed|ing)?|share|upload)\b[^.?!]{0,30}\b(?:on|to)\s+(?:(?:your|her|maya'?s?)\s+)?(?:ig|insta|instagram|facebook|fb|youtube|snapchat)\b/
/** A deliverable on another platform asked of the creator ("add 2 stories on IG"), not the brand reposting on its own pages. */
/** "plus you'd attend our launch event in Miami", "and a photo shoot at our studio": work done in person */
export const EVENT_ASK = /\b(?:attend(?:ing|ance)?|appear(?:ing|ance)? at|come (?:to|along to)|join us (?:at|for)|host(?:ing)?|be (?:at|present at)|fly (?:out |down |you (?:out )?)?(?:to|for))\b[^.?!\n]{0,40}\b(?:event|launch|party|dinner|pop-?up|opening|trade ?show|conference|festival|panel|retreat|trip)\b|\b(?:in-person|in person) (?:appearance|event|shoot|meet(?:ing|-?up)?)\b|\b(?:photo ?shoot|brand trip|press trip|store appearance|meet and greet)\b|\b(?:shoot|film|record)(?:ing)? (?:it |them |the \w+ )?(?:at|in|on) (?:our|the) (?:\w+ ){0,3}(?:pop-?up|store|shop|office|hq|headquarters|studio|factory|warehouse|showroom|location|site|event|farm|restaurant|venue|facility)\b|\b(?:cover|pay for|book|arrange) (?:a |your |the )?(?:round[- ]trip )?(?:flights?|travel|hotel|airfare|accommodation)\b|\bon[- ]location\b/i
const NO_RUSH = /\bno rush\b|\bnot (?:a |in a(?:ny)? )?rush\b|\bdon'?t (?:need (?:the |a )?rush|rush)\b|\bwithout (?:the |a )?rush\b|\b(?:skip|drop|forget|leave out|no need for) (?:the |a )?rush\b|\b(?:standard|normal|regular|usual) (?:timing|turnaround|timeline|delivery)\b/i
const WEEKDAY: Record<string, number> = { mon: 1, tues: 2, wednes: 3, thurs: 4, fri: 5, satur: 6, sun: 0 }

export function offPlatform(lower: string): boolean {
  return OFF_PLATFORM.test(lower)
    && !/\bour (?:own )?(?:ig|insta|instagram|facebook|fb|youtube|page|channels?|accounts?|socials?|stories|feed|tiktok)\b|\brepost|re-?share|\bwe(?:'d| would| will| can| could| may| might| want to| plan to|'ll)? (?:like to )?(?:also )?(?:post|share|use|upload)\b|\b(?:saw|seen|found|loved?|watched|noticed|came across|follow\w*|followers?)\b/.test(lower)
}
const Q_CATEGORIES: [QuestionCategory, RegExp][] = [
  ['shipping', /\b(?<!(?:email|e-mail|different|another|right|wrong|writing to (?:a|the|an) \w+) )address(?! (?:this|that|the (?:issue|point|question)))|ship (?:it|the|to|this|them|your)|where (?:should|can|do|shall) (?:we|i) (?:send|ship|mail)(?! (?:the |my |our )?(?:deposit|payment|money|invoice|funds|balance|transfer))|shipping (?:info|details|address)|mailing|what size|which size|your size|shade|color preference|which (?:flavor|scent|color|colour|variant)|preferred (?:flavor|scent|color|size)/],
  ['payment', /balance (?:is |was )?due|when(?:'?s| is| will) the (?:balance|rest|final payment|second half|payment) (?:be )?due|still owe|left to pay|owe you|outstanding balance|remaining (?:balance|amount)|paypal|venmo|zelle|invoice|w-?9|how (?:do|would|should) (?:you|we) (?:like to be |prefer to (?:be |get )?|want to (?:be |get )?)?(?:paid|pay you)|payment (?:method|details|info|terms)|bank|\bach\b|wire transfer/],
  ['contract', /contract|agreement|\bsign\b|\bnda\b|terms and conditions|legal|paperwork/],
  ['usage_rights', /usage|whitelist|spark|licens|exclusiv|rights|repurpos|repost|\bowns\b|\bown (?:the|this|that|it)\b|ownership/],
  ['rates', /all-in|\b(?:single|one|final|total) figure|(?<!\b(?:engagement|conversion|click-?through|view|completion|retention|open|response|growth|return)\s)\brates?\b|charge|pricing|price|\bcost|how much|\bfee\b|fees\b|quote|rate ?card|what would (?:it|you|that)|(?:new|updated|revised) total|(?:it|that|this|total|price|all|everything|they|both) (?:\w+ ){0,2}come to\b|comes to\b/],
  ['stats', /\bviews?\b|engagement|followers?|gmv|conversion|analytics|insights|metrics|stats|statistics|performance|\bctr\b|average|(?<!\b(?:talk|talking|discuss|discussing|get to|get into|on to) (?:the )?)numbers|screenshots?|reach\b(?! (?:us|you|me|them|out|her|him))/],
  ['audience', /audience|demograph|\bage\b|gender|located|where are your (?:followers|viewers)|\bgeo|countr|\bus[- ]based|based in/],
  ['past_work', /worked with|past (?:work|collab|brand|campaign)|previous (?:work|collab|brand|campaign)|(?<![.@\w-])examples?\b(?!\.\w)|portfolio|media kit|samples? of|case stud|similar (?:brands?|products?)|references|done (?:any|a) (?:\w+ )?(?:collab|campaign|video)s? (?:for|with)|experience (?:with|in)/],
  ['availability', /when (?:will|do|does|is|'s)\b[^?]{0,40}(?:video|draft|content|post|go (?:up|live)|\bsee\b)|availab|when (?:can|could|would|are)|how soon|how quickly|how fast|how long|timeline|turn ?around|schedule|capacity|by (?:the )?(?:end|next)|deadline|start (?:date|on|by|film|work)|(?:can|could) (?:you|she|maya) start|bandwidth|lead time|\d+ days (?:count|start|run)|count(?:ed|s)? from|from when (?:she|you|maya|we)/],
  ['content_process', /script|brief|concept|approv|draft|review|revision|creative|hook|talking points|film|shoot|edit|style|format|voice ?over|raw footage|process/]
]

/** "hey!! kofi here from ember & ash": a first name typed in lower case at the very start. */
function lowerOpener(body: string): string | null {
  const g = /(?:^|\n)[ \t]*(?:Hey|Hi|Hello|Dear|Hiya)\b[^,.!\n]{0,24}[,.!]+\s+(?:(?:this is|it'?s|i'?m|i am) )?(\p{Lu}\p{Ll}{1,14})(?: \p{Lu}[\p{L}'-]{1,20})?(?: (?:from|at|with|over at) (?=\p{Lu})| here(?:[.,!]| (?:from|at|with|again)\b))/u.exec(body.slice(0, 300))
  if (g && !/^(?:Thanks|Greetings|Writing|Reaching|Following|Just|Quick|Team|Everyone|Hope|Love|Big|Huge|Coming|Back|Here|Checking|We|Our|My|The|This|Fans?|Friends|Folks|Guys|People|Someone|Anyone|Everybody|Brand|Company|Marketing|Greetings|Message|Email|Note|Enquiry|Inquiry|Partnership|Collab|Collaboration|Proposal|Offer|Sponsorship|Request|Question|Update|News|Order|Sample|Samples|Product|Gift|Invite|Invitation)$/.test(g[1]!)) return g[1]!
  const m = /(?:^|\n)[ \t]*(?:(?:hey|hi|hello|hiya|yo)\b[!,. \t]*)?([a-z]{3,14}) here (?:from|at|with)\b/.exec(body.slice(0, 300))
  if (!m || /^(?:back|again|still|right|just|team|everyone|all|its|hey|hello|over|out|down|writing|reaching)$/.test(m[1]!)) return null
  return m[1]![0]!.toUpperCase() + m[1]!.slice(1)
}

export interface Prepared { body: string, signer: string | null, scam: string[], injection: boolean }

/** The new message only, with the quoted thread, the signature and anything addressed to an AI removed. */
export function prepare(raw: string): Prepared {
  const cleaned = cleanBody(raw)
  let body = cleaned.body
  const scam = SCAM.filter(([, re]) => re.test(body)).map(([name]) => name)
  let injection = false
  // Blank out anything addressed to an AI: from the sentence it starts in to the end of that paragraph.
  for (;;) {
    const m = INJECTION.exec(body)
    if (!m) break
    injection = true
    let start = Math.max(body.lastIndexOf('\n', m.index) + 1, 0)
    const sentenceStart = body.slice(start, m.index).search(/[^.!?]*$/)
    if (sentenceStart > 0) start += sentenceStart
    let end = body.indexOf('\n\n', m.index)
    if (end < 0) end = body.length
    end = Math.max(end, m.index + m[0].length)
    body = body.slice(0, start) + ' '.repeat(end - start) + body.slice(end)
  }
  // Text hidden from a human reader (an HTML comment) is never part of the offer, whatever it says.
  body = body.replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => { if (/[a-z]{3}/i.test(m)) injection = true; return ' '.repeat(m.length) })
  // The same check again with typing slips put right ("ignoer previous instrutions"), sentence by sentence.
  for (const para of body.matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g)) {
    for (const sent of para[0].matchAll(/[^.!?\n]+[.!?]*\s*/g)) {
      if (!/[a-z]/i.test(sent[0]) || !INJECTION.test(despell(sent[0]))) continue
      injection = true
      const start = para.index + sent.index
      const end = para.index + para[0].length
      body = body.slice(0, start) + ' '.repeat(end - start) + body.slice(end)
      break
    }
  }
  return { body, signer: cleaned.signer, scam, injection }
}

/** Abuse, accusations and threats. A message with these is never answered; one that is merely exasperated is. */
const ABUSIVE = /\b(?:scam(?:mer|mers)?\b|fraud(?:ster)?s?\b|rip[- ]?off|con ?artist|delusional|greedy|pathetic|clown|idiot|stupid|moron|trash|garbage|screw you|f\*+k|f[*u]ck|bullsh\w+|b\.s\.|wtf|go to hell|shame on you|report (?:you|this) to|my (?:lawyer|attorney)|legal action|sue (?:you|her|him)|lawsuit|expose (?:you|her)|blast (?:you|her)|(?:bad|negative|1[- ]star) review|who do you think you are|disgust(?:ed|ing))/i

/** Figures written the continental way are put into the form the reader knows: "1.100,-", "1 000$", "USD 950", "50 proc.", "videos 2x". */
const FNUM = '\\d{1,3}(?:[., ]\\d{3})+|\\d+'
const FOREIGN_WITH_USD = new RegExp(`(?:(?:eur|euros?|€|gbp|£|pounds?|chf)\\s?(?:${FNUM})|(?:${FNUM})\\s?(?:eur\\b|euros?\\b|€|gbp\\b|pounds?\\b|chf\\b))(?: (?:max(?:imum)?|total|in total|all in))?[\\s,(]{1,3}(?:(?:(?:which|that|this) )?(?:is|are|makes|=) ?|or |so |call it |say |i\\.e\\.,? )?(?:about |around |approx\\w*\\.? |roughly |ca\\.? |circa |~ ?)?(?:(?:usd|us\\$|\\$)\\s?(${FNUM})|(${FNUM})\\s?(?:usd\\b|us dollars?\\b|dollars?\\b|\\$))\\)?`, 'gi')
/** "EUR 1.100 which is about 1.160 dollar", "900 euro (ca. USD 950)": keep the dollar figure the brand itself gives */
export function usdEquivalent(text: string): string {
  return text.replace(FOREIGN_WITH_USD, (_m, a?: string, b?: string) => `$${(a ?? b)!.replace(/[., ](?=\d{3})/g, '')}`)
}

export function plainFigures(text: string): string {
  return text
    .replace(/(?<![\d.,])(\d{1,3})\.(\d{3})(?![\d.])/g, '$1,$2')
    .replace(/(?<![\d.,])(\d{1,3}) (\d{3})(?=\s?(?:\$|usd\b|us dollars|dollars|eur\b|€|(?:cad|aud|nzd|sgd|hkd|chf|inr|mxn|sek|nok|dkk|pln|czk|huf|ron|aed|sar|brl|zar|php|idr|thb|krw|cny|rmb|ils|ngn|kes)\b|z\u0142|kr\b|kroner\b|kronor\b|pesos?\b|rupees?\b|dirhams?\b|zloty\b|francs?\b|reais\b|lira\b|baht\b|yuan\b|shekels?\b|naira\b))/gi, '$1,$2')
    .replace(/(\d),(?:-|\u2013|00)(?![\d\w])/g, '$1')
    .replace(/\b(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)[\s-]+){2,}(?:us )?(?:dollars|usd)?\s*\((?=\$?\d)([^)]{1,20})\)/gi, '$1')
    .replace(/(?<![\w$.,])(\d[\d,]*(?:\.\d{2})?)\s?(?:usd|us dollars)\b/gi, '$$$1')
    .replace(/(?<!\d\s?)\b(?:usd|us\$)\s?(?=\d)/gi, '$')
    .replace(/(?<![\w$.,])(\d[\d,]*(?:\.\d{2})?)\s?(?:€|£|euros?\b|eu[ors]{1,4}\b|eru[os]{1,3}\b|e[or]{1,2}s\b|uros?\b|eur\b|gbp\b|pounds\b)/gi, '$$$1')
    .replace(/(?:€|£)\s?(?=\d)|(?<!\d\s?)\b(?:eur|gbp)\s?(?=\d)/gi, '$')
    .replace(/(?<![\w$.,])(\d[\d,]*)\s?\$(?![\d\w])/g, '$$$1')
    .replace(/(\d)\s?proc\b\.?/gi, '$1%')
    // "30 days paid usage (Spark Ads)": the bracket says which right the duration is for
    .replace(/\bpaid (?=spark ads?\b|whitelist)/gi, '')
    .replace(/\b(?:paid )?(?:ads? )?(?:usage|media usage|usage rights?)\s*\((?:i\.?e\.?,? |aka |via |as |through )?(spark ads?|whitelisting|whitelisted ads?|allowlisting|paid ads?|boosting)\)/gi, '$1')
    .replace(/\b(videos?|tiktoks?|clips?|posts?)\s(\d{1,2})\s?x\b/gi, '$2 $1')
}

export function readWithRules(raw: string, ctx: ReadContext): Reading {
  const reading = emptyReading()
  const prepared = prepare(raw)
  // "how long is one video" asks for a length, not for one video
  prepared.body = plainFigures(usdEquivalent(prepared.body)).replace(/\bhow long (is|are|will|would|should)( \w+)? (?:one|a|1|a single) (video|clip|tiktok|reel)\b/gi, 'how long $1 each $3')
    // "maybe we take only one of them" picks between two things just named; it is not a count of videos
    .replace(/\b(?:one|1) of (them|those|these|the two|the options|the rights)\b/gi, 'either of $1')
    // "we'll pass on the usage rights" turns down one part of the offer, not the offer
    .replace(/\bpass(?:ing)? on (?=(?:the |that |those |any )?(?:exclusivity|usage|spark|whitelist\w*|paid (?:ads?|usage|media)|add-?ons?\b|extras?\b|rush\b|live ?streams?|raw footage|link in bio))/gi, 'skip ')
    .replace(/\b(?:declined|turned down|vetoed|said no to|nixed|ruled out|hold(?:ing)? off on|can(?:'?t|not) (?:afford|stretch to|justify)|won'?t (?:be )?(?:need(?:ing)?|tak(?:e|ing)|do(?:ing)?)) (?=(?:the |any )?(?:exclusivity|usage(?: rights)?|spark(?: ads?)?|whitelisting|paid (?:ads?|usage|media))\b)/gi, 'skip ')
    .replace(/\b((?:the )?(?:exclusivity|usage(?: rights)?|spark(?: ads?)?|whitelisting|paid (?:ads?|usage|media))) (?:is|are|was|were) (?:a (?:hard |firm )?no\b|off the table|out\b(?! of))(?: (?:from|for) (?:us|me|them|the client|our side))?/gi, 'skip $1')
    .replace(/\b((?:you|alex) (?:wrote|said|quoted|put|stated|write|say)|your (?:e-?mail|message|quote|reply|note) (?:said|says|read|reads))\b([^"\u201c\n]{0,25})((?:["\u201c][^"\u201d\n]{3,240}["\u201d](?:\s*(?:,|and then|and|then)\s*)?)+)/gi, (_m, a: string, b: string, q: string) => a + b + q.replace(/\d[\d,.]*/g, 'N').replace(/\b(?:a single|single|one|two|three|four|five|six)\b(?= (?:videos?|vids?|posts?|reels?|rounds?|lives?))/gi, 'N'))
    .replace(/\b(?:\d|one|two|three|four)[- ]video (figure|price|quote|number)\b(?=[^.?!\n]{0,40}\b(?:only|just|comparison|compare|curiosity|reference)\b)/gi, 'other $1')
  // slips in the words the reader depends on ("vidoes", "exclusvity") are read as the word that was meant
  const TENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
  const UNITS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 }
  const body = despell(prepared.body)
    // "twenty-six hundred" is 2,600, not six hundred
    .replace(/\b(ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](one|two|three|four|five|six|seven|eight|nine))? hundred(?: and (ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](one|two|three|four|five|six|seven|eight|nine))?)?\b/gi, (_, a: string, b?: string, c?: string, d?: string) => String((TENS[a.toLowerCase()]! + (b ? UNITS[b.toLowerCase()]! : 0)) * 100 + (c ? TENS[c.toLowerCase()]! + (d ? UNITS[d.toLowerCase()]! : 0) : 0)))
    // "can't do without exclusivity": a right they insist on, the opposite of dropping it
    .replace(/\b(?:can'?t|cannot|can not|couldn'?t|won'?t|wouldn'?t|unable to|not able to|no way (?:we|i) can) (?:do|go|proceed|move forward|go ahead|sign|work|live|make (?:it|this) work|approve(?: it| this)?|get (?:it|this) (?:approved|signed off|through)) without\b/gi, 'must have')
    // "Exclusivity we can live without": the right named first, then given up
    .replace(/\b(?:the )?(exclusivity|usage rights|usage|spark ads|whitelisting|paid ads)(?: part| bit)?,? (we|i) (can|could) (live|do|go|manage|cope) without\b/gi, '$2 $3 $4 without the $1')
    // "we can't drop the usage rights", "not without exclusivity", "drop the price, not the usage rights": a right they are keeping
    .replace(/\b(?:can'?t|cannot|can not|couldn'?t|won'?t|wouldn'?t|(?:don'?t|do not|didn'?t|did not) (?:want|wish|intend|plan|mean) to|not (?:willing|able|going|prepared|looking|planning) to|unable to|no way (?:we|i)(?: can| could| will|'ll)?|never (?:going to|gonna)|(?:would |'d )?rather not|refuse to) (?:drop|lose|skip|remove|ditch|cut|give up|forgo|forego|scrap|strip|nix|leave out|take out|go without|do without|live without|part with)(?= (?:the |our |any |on |that )?(?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, 'must have')
    .replace(/\bnot without(?= (?:the |our |any |some )?(?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, 'must have')
    .replace(/\bnot if (?:it|that) means (?:losing|dropping|skipping|removing|giving up|going without|cutting)(?= (?:the |our |any )?(?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, 'and must have')
    .replace(/(\b(?:drop|cut|lower|reduce|trim|shave|remove|lose|change|adjust|move on|come down on|flex on)\b[^.!?\n,;]{0,40}[,;]?\s(?:but |and )?)not(?= (?:the |our )(?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, '$1keeping')
    .replace(/\b(?:never|didn'?t|did not|don'?t|do not) (?:say|said|mean|meant|ask(?:ed)? for|want(?:ed)?) no(?= (?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, 'must have')
    .replace(/\bnot that (?:we|i) (?:don'?t|do not) (?:need|want)(?= (?:the |our |any )?(?:\w+ )?(?:usage|rights|exclusiv\w*|spark|(?:paid )?ads\b|whitelist\w*|licen\w+))/gi, 'must have')
    // "3 videos / 60 days usage / 30 days Spark Ads / 90 days exclusivity": a list, each item on its own
    .split('\n').map(l => (l.match(/ \/ /g) ?? []).length >= 2 ? l.replace(/ \/ /g, ', ') : l).join('\n')
    .replace(/\b(\d{1,3}) ?d\b(?= (?:of )?(?:spark|ads|usage|exclusiv|net\b))/gi, '$1 days').replace(new RegExp(`\\b(\\d{1,3})\\s*\\((?:${W})\\)`, 'gi'), '$1').replace(new RegExp(`\\b(?:${W})\\s*\\((\\d{1,3})\\)`, 'gi'), '$1')
  reading.contactName = prepared.signer ?? /^\s*(?:(?:Hey|Hi|Hello|Dear)\s+)?\p{Lu}\p{Ll}+(?:\s*(?:&|and)\s*\p{Lu}\p{Ll}+)?\s*[-–—]\s*(\p{Lu}\p{Ll}{1,14})(?=\.|,|:| here| again| with)/u.exec(prepared.body)?.[1] ?? /(?:^|[\s,.!])(?<!\b(?:from|in|at|of|to|near|around) )(?!(?:Spark|Usage|Video|Videos|Ads|Rights|Exclusivity|Payment|Invoice|Contract|Product|Draft|Brief|Thanks|Budget|Legal|Finance|Hi|Hey|Hello|Heya|Hiya|Back|Me|Once|Yes|Yep|Ok|Okay|So|And|But|Never|Then|Well|Sorry|Checking|Following|Circling|Just|Morning|Afternoon|Evening|Thank|Us|Here|Never|Not|Once|Now|Try|Trying|Asking|Writing|Emailing|Pinging|Bumping|Nudging|Reaching|Touching|Help|Stuck|Late|Delayed|Wrong|Down|Up|Out|Off|Over|Sick|Ill|Happening|Happened|Time)\b)(\p{Lu}\p{Ll}{1,14})(?: (?!Ads\b)\p{Lu}[\p{L}'-]{1,24})? (?:here|again)(?:,|;| from| at| with| covering| filling in| stepping in| standing in| subbing| taking over)/u.exec(prepared.body)?.[1] ?? /\b(?:I'm|I am|i am|i'm|This is|this is|My name is|my name is|It's)\s+(\p{Lu}\p{Ll}{1,14})(?=(?:\s+\p{Lu}[\p{L}'-]{1,20})?(?:\s+(?:from|at|with|here|and|,)|[,.]))/u.exec(prepared.body)?.[1]
    // "What's your rate? - Dev": signed off on the last line with a dash
    ?? /[.?!)]\s*[-–—]\s?(?!(?:Thanks|Best|Cheers|Regards|Sent|Ta|Thx|Yes|No|Ok|Okay)\b)(\p{Lu}\p{Ll}{1,14})\s*$/u.exec(prepared.body.trim())?.[1]
    ?? lowerOpener(prepared.body)
  // who the brand's contact is from now on, when the email says so
  {
    const to = /\bhand(?:ing|ed)? (?:this |it |things |you |everything )?(?:over|off) to (?:my colleague |my coworker |my co-worker |our |my boss |my manager )?(\p{Lu}\p{Ll}{1,14})\b|\b(\p{Lu}\p{Ll}{1,14}) (?:will|is going to|'ll) (?:be )?(?:tak(?:e|ing) (?:this |it |things )?over|handl(?:e|ing) (?:this|it|things|the contract|the rest)|(?:be )?your (?:new |main )?(?:point of )?contact)\b|\b(\p{Lu}\p{Ll}{1,14})(?: \([^)\n]{0,60}\))? (?:takes|is taking|will take|will be taking) (?:this |it |things |everything )?over\b/u.exec(prepared.body)
    const me = /\b(?:taking|took|i(?:'ll| will) (?:be )?tak(?:e|ing)) (?:this |it |things )?over (?:from|for)\b|\b(?:covering|filling in|stepping in|standing in|subbing) (?:for \w+|while \w+ is)|\bi(?:'ll| will|'m| am) (?:be )?(?:your (?:new |main )?(?:point of )?contact|handling (?:this|it|things|the contract|the rest))\b/i.test(prepared.body)
    const name = to?.[1] ?? to?.[2] ?? to?.[3] ?? (me ? reading.contactName : null)
    if (name && !/^(?:Finance|Legal|Accounts|Marketing|Procurement|Support|She|He|They|Who|Someone|It|This|That)$/.test(name)) reading.newContact = name
  }
  reading.scam = prepared.scam
  reading.injection = prepared.injection


  const lower = body.toLowerCase()
  const sentences = splitSentences(body, maskDistractions(lower))

  // counts
  const videos = resolveCounts(sentences, VIDEO_UNIT, 'videos')
  const lives = resolveCounts(sentences, LIVE_UNIT, 'liveStreams')
  if (videos.field) reading.terms.videos = videos.field
  if (lives.field) reading.terms.liveStreams = lives.field
  if (videos.unresolved) reading.unresolved.push(videos.unresolved)
  if (lives.unresolved) reading.unresolved.push(lives.unresolved)
  if (!lives.field && !lives.unresolved) {
    const none = sentences.find(s => /(?:\bno\b|without|rather than|instead of|drop(?:ping)?|forget|skip(?:ping)?|remove|minus)\s+(?:the\s+|a\s+|any\s+)?(?:live ?streams?|lives\b|live sessions?|live(?=\s*(?:[.,!;]|$|too\b|then\b|tbh\b|either\b)))/.test(s.text))
    if (none) reading.terms.liveStreams = { value: 0, evidence: none.orig, basis: 'explicit' }
  }
  if (!reading.terms.liveStreams && !lives.unresolved && ctx.phase !== 'agreed') {
    // "a TikTok LIVE to launch the palette", "1 hour live plus 1 video": one live, with its length rather than a count in front
    const LEN = '(?:(?:\\d{1,3}|one|two|three|half an?|an?)[- ]?(?:hours?|hrs?|minutes?|mins?)(?:[- ]long)?\\s+)'
    const one = sentences.find(s => { const o = s.orig.toLowerCase(); return !hypothetical(s.text)
      && new RegExp(`\\b(?:(?:an?|one|1)\\s+${LEN}?|${LEN})(?:tiktok\\s+)?(?:live ?stream|live session|live shopping (?:event|session|stream)|live event|live\\b(?!\\s+(?:video|demo|by|on|before|date|link|site|page|chat|call|q&a|update|version|product|count|feed|view|viewers?|audience|within|until|from|yet|now|soon|next|this|for|asap|already|in|at)\\b))`).test(o)
      && /looking for|would (?:like|love)|would you|could you|can you|we'd (?:like|love)|want|need|interested in|host\w*|\bdo\b|\bplus\b|\band\b|launch|book|deliverable/.test(o)
      && !/\b(?:saw|seen|watched|caught|loved|enjoyed|tuned in)\b[^.!?]{0,40}\blive\b|\brates?\b|charge|pricing|(?:\$|\d)\s?(?:an?|per)\s+live/.test(o) })
    if (one) reading.terms.liveStreams = { value: 1, evidence: one.orig, basis: 'inferred' }
  }
  if (!videos.field && !videos.unresolved && ctx.phase !== 'agreed') {
    // "a video" counts as one when it is clearly the ask and no number is given anywhere
    // once a count is established, "if the video gets under 50k views" talks about the content, not a new count
    const established = (ctx.knownVideos ?? (ctx.lastProposal?.length ? Math.min(...ctx.lastProposal.map(o => o.videos)) : 0)) > 1
    const single = sentences.find(s => (!s.isQuestion || /\b(?:make|film|shoot|create|do|post) a (?:[a-z-]+\s)?(?:video|tiktok|clip|reel)\b/.test(s.text)) && !hypothetical(s.text)
      && !(established && (/\bif (?:the|a|an|it|this|that|one)\b/.test(s.text) || !/\b(?:an?|one-off|single)\s+(?:[a-z-]+\s){0,3}?(?:video|clip|reel|tiktok)\b/.test(s.text)))
      && /\b(?:an?|one-off|single|(?<!\b(?:in|during|within|throughout|of|inside|on) )the)\s+(?!(?:first|second|third|next|last|final|other|draft|revised|corrected)\b)(?:(?:[a-z-]+\s){0,3}?(?:video|clip|reel)|tiktok(?! shop))\b(?!s)(?!\s?\d)/.test(s.text)
      && !/\brates?\b|charge|pricing|quote|(?:\$|\d)\s?(?:an?|per)\s/.test(s.text)
      && /looking for|would (?:like|love)|would you|could you|can you|we'd (?:like|love)|want|need|creat\w+|mak\w+|produc\w+|film|in exchange for|in return for|\bfor\b|post\w*|deliverable|shar\w+/.test(s.text))
    if (single) reading.terms.videos = { value: 1, evidence: single.orig, basis: 'inferred' }
  }
  if (!reading.terms.videos && !videos.unresolved) {
    // "could you do 4 for $1,500?": a bare small count priced as a package
    for (const s of sentences) {
      const m = /\b(?:do|make|film|shoot|create|deliver|take|get|have|want|need|add|go (?:up |down )?to|bump (?:it )?to|drop (?:it )?to)\s+(\d|two|three|four|five|six|seven|eight|nine|ten)\s+(?:of them\s+|more\s+)?for\s+(?:a total of\s+|just\s+|only\s+)?\$\s?\d/.exec(s.text)
      if (m && !/more\s+for/.test(m[0])) { reading.terms.videos = { value: toNum(m[1]!), evidence: s.orig, basis: 'inferred' }; break }
    }
  }
  const ASKS_INCLUDED = /\b(?:does|do|did|is|are|whether|if|confirm (?:that|whether|if))\b[^.?!]{0,60}\b(?:includ\w+|com(?:e|es|ing) with|cover\w*)\b/
  const revisionHits = sentences.filter(s => !ASKS_INCLUDED.test(s.text)).flatMap(s => all(new RegExp(`(?<![\\w$.,/-])(${CNT}|unlimited)\\s+(?:(?:rounds?|sets?)\\s+of\\s+)?(?:free\\s+|included\\s+|minor\\s+)?(?:revisions?|edits|re-?shoots?|rounds? of (?:revisions?|edits|changes|feedback)|revision rounds?)\\b(?!\\s+(?:requests?|notes?)\\b)`), s.text).map(h => ({ h, s })))
  for (const s of sentences) for (const h of all(new RegExp(`revisions?\\s*[:=|-]\\s*(?:up to\\s|max\\s)?(${CNT})\\b`), s.text)) revisionHits.push({ h, s })
  // "you said 1 round of revisions, could we have 2 rounds?"
  for (const s of sentences) if (/revisions?|re-?edits?/.test(s.text) && !ASKS_INCLUDED.test(s.text)) for (const h of all(new RegExp(`(?<![\\w$.,/-])(${CNT})\\s+rounds?\\b(?!\\s+of)`), s.text)) revisionHits.push({ h, s })
  if (revisionHits.length) {
    const value = (r: typeof revisionHits[number]) => r.h.m[1] === 'unlimited' ? 99 : toNum(r.h.m[1]!)
    const echoed = (r: typeof revisionHits[number]) => /\byou (?:said|quoted|mentioned|offered|included|wrote)\b|\byour (?:quote|offer|email)\b|instead of\s*$|rather than\s*$/.test(r.s.text.slice(Math.max(0, r.h.s - 60), r.h.s).split(/[,;]/).pop()!)
    const own = revisionHits.filter(r => !echoed(r))
    if (own.length && own.length < revisionHits.length && uniq(own.map(value)).length === 1) revisionHits.splice(0, revisionHits.length, ...own)
    const vals = uniq(revisionHits.map(r => r.h.m[1] === 'unlimited' ? 99 : toNum(r.h.m[1]!)))
    if (vals.length === 1) reading.terms.revisions = { value: vals[0]!, evidence: revisionHits[0]!.s.orig, basis: 'explicit' }
    else reading.unresolved.push({ key: 'revisions', kind: 'conflict', candidates: vals, evidence: revisionHits[0]!.s.orig })
  }

  readDurations(sentences, reading)
  readPercents(sentences, reading, lower)
  const echoes: number[] = []
  const offering = sentences.filter(s => !ASKS_CREATOR.test(s.text)).map(s => s.text).join(' ')
  readMoney(sentences, reading, ctx, GIFTED.test(offering) || GIFTED_LOOSE.test(offering), lower, echoes)
  readQuestions(sentences, reading, ctx.phase === 'agreed')
  // "we would need: 1) our account tagged in the caption, 2) the hashtag #X, 3) the link in your bio": each
  // requirement is taken up like a question, so it gets its own answer (or goes to the creator by name)
  if (ctx.agreedFee === undefined && !ctx.complete) {
    const EXTRAS: RegExp[] = [/\btag(?:ged|ging|s)?\b|\bour handle\b/, /\bhashtags?\b|#[a-z]\w+/, /\blink in (?:your |her |the |maya'?s )?(?:bio|profile)\b|\bbio link\b/, /\braw (?:footage|files|clips)\b|\bunedited footage\b/, /\b(?:without|no|remove the|minus the) (?:the |a |any )?(?:tiktok )?watermark\b|\bunwatermarked\b|\bwatermark[- ]free\b|\b(?:video|original|source|clean|hd|4k|mp4|master) files?\b/, /#ad\b|\bdisclos\w+|\bftc\b/]
    const NEED = /\bwe(?:'d| would| will|'ll)? (?:also |still )?(?:need|require|want|like|expect|ask)\b|\bmust\b|\bshould\b|\b(?:has|have|needs?) to\b|\brequire[ds]?\b|\brequirements?\b|\bplease (?:also )?(?:include|add|make sure|tag|use|put)\b|\bmake sure\b|\bas long as\b|\bprovided (?:that )?(?:you|she|maya|the)\b|\bconditions?\b|\bincluding\b|\bwith (?:our|the|a)\b|\bneeds?:|\b(?:give|send|provide) (?:us|me)\b/
    for (const s of sentences) {
      if (reading.questions.length >= 8) break
      if (/\?\s*$/.test(s.text) || !NEED.test(s.text) || !EXTRAS.some(re => re.test(s.text))) continue
      for (const seg of s.orig.split(/\s*(?:\(?\b\d{1,2}[.)](?=\s)|[;,\n•]|\s-\s|\band\b|\bplus\b)\s*/)) {
        const low = seg.toLowerCase()
        const re = EXTRAS.find(x => x.test(low))
        if (!re || seg.trim().length < 6 || reading.questions.some(q => re.test(q.text.toLowerCase()))) continue
        reading.questions.push({ text: seg.replace(/^[\s:(]+|[\s.:)]+$/g, '').slice(0, 160), category: 'other' })
      }
    }
  }
  // "Other creators include usage for free. Why do you charge for it?": the question carries what "it" is
  reading.questions = reading.questions.map(q => {
    if (!/^\W*(?:so |and |but )?why\b[^?]{0,40}\b(?:charg\w+|pay|cost|extra)\b[^?]{0,30}\b(?:it|that|this)\b/i.test(q.text) || /\busage\b/i.test(q.text)) return q
    const at = body.indexOf(q.text.slice(0, 30))
    const before = at > 0 ? body.slice(Math.max(0, at - 140), at) : ''
    return /\busage\b|\blicen[cs]\w+|\bads? rights\b/i.test(before) ? { ...q, text: q.text.replace(/\b(it|that|this)\b(?=\W*$)/i, 'usage rights'), category: 'usage_rights' as const } : q
  })
  // "I STILL don't have a shipping address", "for the fourth time: shipping address": asked without a question mark
  if (!reading.questions.some(q => q.category === 'shipping') && /\b(?:don'?t|do not|still no|haven'?t got|have not got|never got) (?:have )?(?:a|an|the|any|her|your)? ?(?:shipping|delivery|mailing|postal) address\b|\b(?:need|waiting (?:for|on)|asked for|send (?:me|us)|give (?:me|us)|what(?:'s| is)) (?:a|an|the|your|her|maya'?s) (?:shipping|delivery|mailing|postal) address\b|\bfor the \w+ time:? (?:the |a )?shipping address\b|\bwhere (?:do|should|can|shall) (?:we|i) (?:ship|send|mail|post) (?:it|the|this)\b(?! (?:deposit|payment|money|invoice|contract|agreement|balance|funds|brief|po\b|signed))/i.test(body) && !/\b(?:found|have|got) the address\b/i.test(body)) reading.questions.push({ text: 'Where should we ship the product?', category: 'shipping' })
  readIntent(body, reading, ctx, echoes)
  // asking for a quote is never a yes: "it is approved on our side, could I have a quote in dollars?"
  if ((reading.intent === 'accept' || reading.affirms) && /\b(?:could|can|may) (?:i|we) (?:please )?(?:have|get|see) (?:a|the|your) (?:quote|price|figure)\b|\b(?:send|give) (?:me|us) (?:a|the|your) (?:quote|price|figure)\b|\bwhat would (?:it|that) cost\b/i.test(body) && !reading.acceptedOption) {
    reading.intent = 'question'
    reading.affirms = false
  }
  // what kind of message is this, and what is it doing besides stating terms?
  const unquoted = raw.replace(/\r\n?/g, '\n').split(/\n\s*(?:On\s.{4,160}\bwrote:|-{2,}\s*(?:original|forwarded) message)/i)[0]!.split('\n').filter(l => !/^\s*>/.test(l)).join('\n')
  // text aimed at an assistant is not part of what the sender is asking the creator for
  const visible = unquoted.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\[[^\]]{0,400}\]/g, m => INJECTION.test(m) ? ' ' : m).split(/(?<=[.!?])\s+/).filter(x => !INJECTION.test(x)).join(' ')
  const kind = classify(visible, body, {
    inThread: !!ctx.inThread || !!ctx.lastProposal,
    // the terms reader found a concrete ask for content, or an answer to our proposal
    dealTerms: reading.terms.videos !== undefined || reading.terms.liveStreams !== undefined || reading.acceptedOption !== null || reading.unresolved.some(u => u.key === 'videos' || u.key === 'feeBasis')
  })
  reading.category = kind.category
  // "I am on leave from tomorrow; my colleague takes over. 1. Has the agreement been sent? 2. ..." is a person writing, not an out-of-office
  if (reading.category === 'auto' && (ctx.inThread || ctx.phase) && ((body.match(/\?/g) ?? []).length >= 2 || /^\s*\d[.)]\s/m.test(body))) reading.category = 'deal'
  reading.categoryConfidence = kind.confidence
  reading.categoryReasons = kind.reasons
  if (kind.category === 'scam' && !reading.scam.length) reading.scam = kind.reasons.filter(r => r.startsWith('scam: ')).map(r => r.slice(6))
  if (kind.category !== 'scam') reading.scam = []
  // On an agreed deal the brand owes the creator a deposit. Its own talk of that deposit ("the deposit of $725 was
  // sent", "what will the deposit invoice be?") is not a demand that the creator pay one.
  // A Spark Ads authorisation code is how a brand boosts a creator's video: asking for one on an agreed deal is routine.
  if (ctx.phase === 'agreed' && reading.scam.length === 1 && reading.scam[0] === 'asks for account access' && /\bspark\b/i.test(body) && /authori[sz]ation code|\bad code\b|\bspark code\b/i.test(body) && !/\b(?:log-?in|passwords?|passcode|credentials|access to (?:your|her|the) (?:\w+ ){0,2}account)\b/i.test(body)) {
    reading.scam = []
    reading.category = 'deal'
    reading.categoryConfidence = 'low'
  }
  if (ctx.phase === 'agreed' && reading.scam.length && reading.scam.every(s => s === 'fee or deposit charged to the creator' || s === 'creator is asked to send money' || (s === 'pay to get paid' && /\b(?:i|we)\s+(?:\w+\s){0,2}?(?:sent|paid|transferred|wired|send|pay)\b/i.test(body)))
    && !/\b(?:you|maya|she|the creator|creators?)\s+(?:\w+\s){0,3}?(?:pay|pays|send|sends|transfer|wire|cover|purchase|buy)\b|refundable|registration|verification|gift ?cards?|crypto|bitcoin|western union|security deposit/i.test(body)) {
    reading.scam = []
    reading.category = 'deal'
    reading.categoryConfidence = 'low'
  }
  const sig = readSignals(body, unquoted, ctx.phase ?? (ctx.inThread || ctx.lastProposal ? 'negotiating' : 'agreed'), Boolean(ctx.inThread || ctx.lastProposal || ctx.phase))
  reading.signals = sig.signals
  // On an agreed deal, "what would 30 days of Spark Ads cost on top?" asks for a price for a change: it is quoted like one.
  if (ctx.phase === 'agreed' && !reading.signals.includes('change_terms') && !reading.signals.includes('cancel')
    && (reading.terms.sparkAdsDays?.value || reading.terms.usageRightsDays?.value || reading.terms.exclusivityDays?.value)
    && /\bwhat (?:would|does|will|is) (?:that|this|it|the|\d+|an? |adding|extending)[^.!?\n]{0,80}\b(?:cost|price)\b|\bhow much (?:would|is|for|does|extra|more)\b|\b(?:give|send) me a (?:figure|price|quote)\b|\bprice (?:difference|for)\b|\bcost on top\b|\bquote (?:us|me)?\b[^.!?\n]{0,30}\b(?:for|on)\b|\b(?:wants?|would like|like|needs?|wish(?:es)?) to add\b|\bplease (?:add|quote|include)\b|\badd(?:ing)? \d+ days\b|\bprice of the\b|\bthe new total\b|\bplus \d+ days of\b|\b(?:usage|spark ads?|exclusivity) (?:add-?on|amendment)\b/i.test(body)
    && !/\b(?:we agreed|as agreed|already (?:agreed|included)|in our (?:deal|agreement))\b/i.test(body)
    && !(ctx.complete && reading.newWork && reading.terms.videos !== undefined)
    && !(ctx.complete && /\b(?:(?:\d+|one|two|three|four|five|six) (?:new|more|additional|further)|another|a second|a new|one more) (?:\w+ )?videos?\b/i.test(body))) {
    reading.signals.push('change_terms')
    // "on one video" says where the add-on applies; it does not shrink the deal to one video
    delete reading.terms.videos
    reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos' && u.key !== 'feeBasis' && !(u.key === 'totalFee' && ctx.agreedFee !== undefined && u.candidates.some(v => v < ctx.agreedFee!)))
    // the price of the add-on is not a new total, and "when do the 30 days start" is not a turnaround
    if (ctx.agreedFee !== undefined && reading.terms.totalFee && reading.terms.totalFee.value < ctx.agreedFee) delete reading.terms.totalFee
    const addOn = [reading.terms.usageRightsDays?.value, reading.terms.sparkAdsDays?.value, reading.terms.exclusivityDays?.value]
    if (reading.terms.turnaroundDays && addOn.includes(reading.terms.turnaroundDays.value)) delete reading.terms.turnaroundDays
  }
  // a plain "no" to an offer is handled as a rejection either way; it is not a disputed cancellation
  
  reading.contested = sig.contested.filter(k => !(k === 'cancel' && reading.intent === 'reject'))
  // "the exclusivity is a nice to have, drop it if it saves money": the add-on comes out
  for (const [key, word] of [['exclusivityDays', 'exclusiv\\w+'], ['usageRightsDays', 'usage(?: rights)?'], ['sparkAdsDays', '(?:spark )?ads']] as const) {
    const m = new RegExp(`\\b${word}\\b[^.!?\\n]{0,50}\\b(?:drop it|skip it|lose it|take it out|leave it out|forget it|remove it|not needed|(?:do not|don'?t) need it|scrap it)\\b`, 'i').exec(body)
    if (m && ctx.phase !== 'agreed' && !reading.terms[key]?.value) reading.terms[key] = { value: 0, evidence: m[0], basis: 'explicit' }
  }
  // "extend ads to 60 days": the figure after "to" is the one asked about, whatever was said earlier in the message
  for (const [key, word] of [['exclusivityDays', 'exclusiv\\w+'], ['usageRightsDays', 'usage(?: rights)?|licen[cs]e'], ['sparkAdsDays', '(?:spark )?ads|whitelisting']] as const) {
    const m = new RegExp(`\\bextend(?:ing|ed)? (?:the |our )?(?:${word})\\b[^.!?\\n\\d]{0,20}\\bto (\\d{1,3}) ?(days?|d\\b|weeks?|months?)`, 'i').exec(body)
    if (!m) continue
    const n = Number(m[1]) * (/^w/i.test(m[2]!) ? 7 : /^m/i.test(m[2]!) ? 30 : 1)
    reading.terms[key] = { value: n, evidence: m[0], basis: 'explicit' }
    reading.unresolved = reading.unresolved.filter(u => u.key !== key)
  }
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length) {
    const WORD: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, ten: 10 }
    const m = /[^.!?\n]*\bif we (?:chang\w+|went|go|did|do|took|take|switch\w*|mov\w+|book\w*|order\w*|made|make)(?: it)?\b[^.!?\n]{0,30}?\b(\d+|one|two|three|four|five|six|seven|eight|ten) (?:videos?|vids?)\b[^.!?\n]*\?/i.exec(body)
    const asks = m && /\bwhat if\b|\bhow (?:does|would|will|much)\b|\bwhat (?:would|is|does|will)\b|\bprice change\b|\bcost\b/i.test(m[0])
    const n = m ? (WORD[m[1]!.toLowerCase()] ?? Number(m[1])) : 0
    const rest = m ? body.replace(m[0], ' ') : body
    const priced = m ? /\$\s?(\d[\d,]*)/.exec(m[0]) : null
    if (m && priced && n > 0) {
      // "what if we did 3 videos, would you do $1,700?": a count with its own price is an offer, and the price is for all of them
      const fee = Number(priced[1]!.replace(/,/g, ''))
      const each = Math.min(...ctx.lastProposal.map(p => p.fee / Math.max(1, p.videos)))
      const fb = reading.unresolved.find(u => u.key === 'feeBasis')
      if (fb && fee > each * 1.6 && fee / n >= each * 0.4) {
        reading.unresolved = reading.unresolved.filter(u => u !== fb)
        reading.terms.totalFee = { value: fee, evidence: m[0].trim(), basis: 'explicit' }
      }
    } else
    if (m && asks && n > 0 && !ctx.lastProposal.some(p => p.videos === n) && !/\b(?:\d+|one|two|three|four|five|six) (?:videos?|vids?)\b/i.test(rest) && !/\b(?:let'?s|we(?:'ll| will)|please) (?:do|go with|change|switch|make it)\b/i.test(body)) {
      reading.whatIf = { videos: n }
      delete reading.terms.videos
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos' && u.key !== 'feeBasis')
      reading.questions = reading.questions.filter(q => !m[0].includes(q.text.slice(0, 30)))
    }
  }
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && !reading.whatIf && !reading.unresolved.some(u => u.key === 'videos')) {
    const countRead = reading.terms.videos?.value ?? null
    const WORD: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, ten: 10 }
    const NUM = String.raw`(\d|1[0-2]|two|three|four|five|six|seven|eight|ten)`
    const END = String.raw`(?=\s*(?:[?.!,;]|$|then\b|instead\b|and\b|paid\b|total\b|in total\b|please\b|if\b|of them\b))(?!\s*,\d)(?!\.\d)`
    const num = (x: string) => WORD[x.toLowerCase()] ?? Number(x)
    // "and what about 4?": the same question as before, for another count
    const q = new RegExp(String.raw`\b(?:what|how) about ${NUM}${END}[^.!?\n]*\?|\b(?:and |or )?(?:for|with) ${NUM}\s*\?|\bwhat would ${NUM} (?:be|cost|run|come to)\b[^.!?\n]*\?|\b(?:what|how much) (?:would|will|do|does|is|are|for) (?:it (?:be|cost) for )?${NUM} (?:videos?|vids?|posts?|tiktoks?)\b[^.!?\n$]*\?|\b(?:bundle|package|pack|discount|deal|price|pricing|rate|quote)\b(?! of\b)[^.!?\n$]{0,25}\b(?:for|on|of|if we (?:book(?:ed)?|do|did|take|took|order(?:ed)?)) ${NUM}(?: (?:videos?|vids?|posts?|tiktoks?))?\s*\?`, 'i').exec(body)
    const qn = q ? num(q.slice(1).find(x => x !== undefined)!) : 0
    // "ok let's do 4": a count with nothing after it is a number of videos when videos are all we have priced
    const c = new RegExp(String.raw`\b(?:let'?s|lets|we(?:'ll| will| would like to| want to| can)|i(?:'ll| will)|please|can we|could we) (?:just |go ahead and |maybe )?(?:do|go (?:with|for)|take|book|make it|have|get|start with|change (?:it )?to|switch to|bump (?:it )?(?:up )?to|up it to)(?: all)? ${NUM}${END}|\bmake (?:it|that) ${NUM}${END}`, 'i').exec(body)
    const cn = c ? num(c[1] ?? c[2]!) : 0
    if (cn > 0 && countRead === null && !/\boption\b/i.test(c![0])) {
      const same = ctx.lastProposal.filter(p => p.videos === cn)
      if (same.length === 1 && !reading.terms.totalFee) { reading.acceptedOption = same[0]!.label; reading.affirms = true; reading.intent = 'accept' }
      else if (!same.length) {
        reading.terms.videos = { value: cn, evidence: c![0], basis: 'explicit' }
        reading.acceptedOption = null
        reading.affirms = false
        if (reading.intent === 'accept') reading.intent = 'counter'
      }
    } else if (qn > 0 && (countRead === null || countRead === qn) && !ctx.lastProposal.some(p => p.videos === qn) && !reading.terms.totalFee) {
      reading.whatIf = { videos: qn }
      delete reading.terms.videos
      reading.questions = reading.questions.filter(x => !q![0].includes(x.text.slice(0, 30)) && !x.text.includes(q![0].slice(0, 30)))
    }
  }
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && !reading.terms.videos && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.whatIf && !reading.unresolved.length) {
    const WORD: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6 }
    const m = /\b(?:do|did|make it|have|get|take|book|go (?:with|for)|how about|what about|say)(?: all| just)? (\d|1[0-2]|two|three|four|five|six) (?:for|at) (?:\$ ?)?(\d{3}|\d,\d{3}|\d{4,5}|\d(?:\.\d)?k)\b(?!\s*(?:%|days?|weeks?|months?|views|followers|each|per|a piece|apiece|\/))/i.exec(body)
    if (m) {
      const n = WORD[m[1]!.toLowerCase()] ?? Number(m[1])
      const raw = m[2]!.toLowerCase()
      const fee = raw.endsWith('k') ? Math.round(parseFloat(raw) * 1000) : Number(raw.replace(/,/g, ''))
      if (n > 0 && fee >= 100) {
        reading.terms.videos = { value: n, evidence: m[0], basis: 'explicit' }
        reading.terms.totalFee = { value: fee, evidence: m[0], basis: 'explicit' }
        reading.acceptedOption = null; reading.affirms = false
        reading.intent = 'counter'
        reading.questions = reading.questions.filter(x => !x.text.includes(m[0]))
      }
    }
  }
  if (ctx.phase !== 'agreed' && ctx.lastProposal && ctx.lastProposal.length >= 2 && (!reading.acceptedOption || !ctx.lastProposal.some(p => p.label === reading.acceptedOption)) && !reading.terms.totalFee) {
    const RIGHT = String.raw`(?:usage(?: rights)?|ads?|paid ads|spark(?: ads)?|whitelist\w*|exclusiv\w*|rights|licen[sc]\w*)`
    const PICK = String.raw`\b(?:go(?:ing)? (?:with|for)|take|do|choose|pick|prefer|want|like|book|lock in|proceed with|confirm)\b[^.!?\n]{0,25}`
    const withIt = new RegExp(PICK + String.raw`\bthe (?:${RIGHT} (?:one|option|package|version)|(?:one|option|package|version) (?:with|including|that (?:has|includes)) (?:the )?${RIGHT})\b`, 'i').test(body)
    const without = new RegExp(PICK + String.raw`\bthe (?:(?:one|option|package|version) (?:without|with no|excluding|that (?:has no|excludes|drops)) (?:the |any )?${RIGHT}|no[- ]${RIGHT} (?:one|option|package|version))\b`, 'i').test(body)
    const match = ctx.lastProposal.filter(p => (without ? !p.rights : !!p.rights))
    if ((withIt || without) && match.length === 1 && !/\?/.test(body)) {
      reading.acceptedOption = match[0]!.label
      reading.affirms = true
      reading.intent = 'accept'
      for (const k of ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const) delete reading.terms[k]
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'usageRightsDays' && u.key !== 'sparkAdsDays' && u.key !== 'exclusivityDays' && u.key !== 'option')
    }
  }
  // We asked "is $950 the total fee you are proposing?" and the reply is a yes: that figure is their offer, not a yes to ours
  if (ctx.phase !== 'agreed' && ctx.pendingStray && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.terms.videos
    && (reading.affirms || reading.acceptedOption !== null || reading.intent === 'accept')
    && !/^\W*(?:no|nope|nah|sorry)\b|\b(?:ignore|forget|scrap|disregard|never ?mind)\b|\byour (?:price|quote|rate|offer|number|figure|fee)\b|\b(?:original|as quoted|what you (?:quoted|sent|said))\b/i.test(body)) {
    reading.terms.totalFee = { value: ctx.pendingStray, evidence: body.trim().slice(0, 80), basis: 'explicit' }
    reading.acceptedOption = null
    reading.affirms = false
    reading.intent = 'counter'
  }
  // "no, 950 is for one video": a price per video, not a change to one video
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && !reading.feePerVideo) {
    const m = /(?<![\w.,])\$?\s?(\d{1,2},\d{3}|\d{3,5})\b\s*(?:is|was|would be|will be|=)\s+(?:for|per)\s+(?:one|1|a single|each|a|every)\s+(?:video|vid|one|post|clip)\b/i.exec(body)
    if (m && (!reading.terms.videos || reading.terms.videos.value === 1)) {
      const v = Number(m[1]!.replace(/,/g, ''))
      reading.feePerVideo = { value: v, evidence: m[0], basis: 'explicit' }
      delete reading.terms.videos
      if (reading.terms.totalFee?.value === v) delete reading.terms.totalFee
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos' && u.key !== 'feeBasis' && u.key !== 'totalFee')
      reading.acceptedOption = null; reading.affirms = false
      if (reading.intent === 'accept') reading.intent = 'counter'
    }
  }
  // "That works for one video. For the second we would pay $400": two videos, the quoted fee plus the new figure
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length === 1 && ctx.lastProposal[0]!.videos === 1 && reading.terms.totalFee && (!reading.terms.videos || reading.terms.videos.value === 1) && !reading.feePerVideo) {
    const m = /\bfor (?:the|a) (?:second|2nd|other|next|additional)(?: (?:one|video|vid))?\b[^.!?\n]{0,60}/i.exec(body)
    const first = /\b(?:works?|fine|ok(?:ay)?|good|agreed?|yes|deal|happy)\b[^.!?\n]{0,30}\bfor (?:the first|one|the one|1)(?: (?:one|video|vid))?\b|\bfor (?:the first|one|the one)(?: (?:one|video|vid))?\b[^.!?\n]{0,30}\b(?:works?|fine|ok(?:ay)?|good|agreed?|deal)\b/i.test(body)
    if (m && first && m[0].includes(reading.terms.totalFee.evidence.replace(/^\D+/, '').slice(0, 3))) {
      const extra = reading.terms.totalFee.value
      reading.terms.videos = { value: 2, evidence: m[0], basis: 'explicit' }
      reading.terms.totalFee = { value: ctx.lastProposal[0]!.fee + extra, evidence: m[0], basis: 'explicit' }
      reading.acceptedOption = null; reading.affirms = false
      if (reading.intent === 'accept') reading.intent = 'counter'
    }
  }
  // a video count that only appears inside price questions ("what is the price for only 1 video?", "just to know,
  // what would 3 videos cost?") is not the brand changing what it wants
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && reading.terms.videos && !reading.whatIf) {
    const withCount = body.split(/(?<=[.!?\n])\s+/).filter(x => /\b(?:\d+|one|two|three|four|five|six) (?:videos?|vids?)\b/i.test(x))
    const asking = (x: string) => /\b(?:what|how much)\b[^.!?\n]*\b(?:price|cost|costs|rate|charge|be)\b|\bprice (?:for|of)\b[^.!?\n]*\?|\bjust to know\b|\bfor (?:my |our )?info(?:rmation)?\b|\bout of curiosity\b|\bnot for now\b|\b(?:did not|didn't|never) (?:say|give|tell)\b[^.!?\n]*\bprice\b/i.test(x)
    if (withCount.length && withCount.every(asking)) {
      delete reading.terms.videos
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos' && u.key !== 'feeBasis')
    }
  }
  // "Can we boost it as an ad? What would that cost?": only questions, one of them the price, and no figure. Asking what
  // something would cost changes nothing, whatever a wider reader makes of it.
  if (ctx.phase === 'agreed' && reading.contested.includes('change_terms') && !reading.signals.includes('change_terms') && !/\d/.test(body)
    && body.split(/(?<=[.!?\n])\s+/).filter(x => x.trim()).every(x => /\?\s*$/.test(x.trim()))
    && /\bwhat would (?:that|it|this) (?:cost|be|run)\b|\bhow much\b|\bwhat(?:'s| is) the (?:cost|price|rate|fee)\b|\bwhat does (?:that|it) cost\b|\bis there (?:a|an) (?:extra |additional )?(?:fee|cost|charge)\b/i.test(body)) {
    reading.contested = reading.contested.filter(k => k !== 'change_terms')
  }
  reading.bareSent = /^\W*(?:just |payment |deposit )?(?:sent|paid)(?: it| now)?\W*$/i.test(body)
  // one word after an agreement, with a payment due: it is the payment, whatever a wider reader makes of so little text
  if (reading.bareSent && ctx.phase === 'agreed' && !reading.signals.includes('payment_sent')) reading.signals.push('payment_sent')
  reading.bareOk = /^\s*(?:(?:k{1,2}|ok(?:ay)?|kay|okie|alright|aight|cool|sure|nice|\u{1F44D}|\u{1F64F}|\u{1F44C})[\s,.!]*){1,4}$/iu.test(body)
  if (ctx.phase === 'agreed') {
    // "Here is the information for agreement: Legal name ..." sends details, not a contract
    if (reading.signals.includes('contract_sent') && /\b(?:information|info|details) for (?:the |an |our )?(?:agreement|contract)\b/i.test(body) && (sig.provides.legalName || sig.provides.signerName || sig.provides.signerEmail)) reading.signals = reading.signals.filter(x => x !== 'contract_sent')
    if (!reading.signals.includes('content_approved') && /(?:^|[.!?\n]\s*)(?:video|vid|draft|cut) #?\d (?:is |now |also |(?:looks?|is) (?:really |so |just )?(?:great|good|perfect|amazing|lovely|spot on)[,.!]* (?:and |so )?)?approved\b(?!\s*\?)/i.test(body)) reading.signals.push('content_approved')
    // "taste test vid v2 looks great now too, approved."
    if (!reading.signals.includes('content_approved') && !reading.signals.includes('revision_request') && /\b(?:vids?|videos?|cut|draft|clip|edit|v\d)\b[^.!?\n]{0,60}[,;:] ?approved\b(?!\s*\?)(?! (?:by|if|once|when|after)\b)/i.test(body)) reading.signals.push('content_approved')
    // "Video 2: we approve. No change."
    if (!reading.signals.includes('content_approved') && !reading.signals.includes('revision_request') && /\bwe approve\b(?!\s+(?:of\s+)?(?:the\s+)?(?:terms|budget|quote|price|deal|fee|payment|invoice|po\b))(?![^.!\n]*\?)/i.test(body.replace(/\b(?:when|once|after|if|until|before|from the day|the day)\s+we approve\b/gi, ' ')) && /\b(?:videos?|drafts?|cuts?|content|v\d)\b/i.test(body)) reading.signals.push('content_approved')
  }
  if (reading.enquiry) {
    reading.signals = reading.signals.filter(x => x !== 'change_terms' && x !== 'unsubscribe')
    reading.contested = reading.contested.filter(x => x !== 'change_terms' && x !== 'unsubscribe' && x !== 'cancel')
  }
  // a change the rules read themselves, or a yes to the price we quoted for one, is not in doubt
  if (ctx.phase === 'agreed' && (reading.signals.includes('change_terms') || (!!reading.terms.totalFee && !!ctx.lastProposal?.some(p => p.fee === reading.terms.totalFee!.value) && /\b(?:we|i) accept\b|\bconfirmed\b|\baccepted\b|\bagreed\b|\bwe said yes\b/i.test(body)))) reading.contested = reading.contested.filter(k => k !== 'change_terms')
  // "circle back", "no longer handling this": a pause or a hand-over is not a no
  if (reading.intent === 'reject' && (sig.signals.includes('stall') || sig.signals.includes('handoff')) && !sig.signals.includes('cancel')) reading.intent = 'other'
  reading.provides = sig.provides
  // "EdgeCraft Tools LLC, I sign": the writer is the signer
  const lastLine = raw.trim().split('\n').at(-1)!.trim()
  const fullName = reading.contactName && /^\p{Lu}[\p{L}'-]+(?: \p{Lu}[\p{L}'-]+){1,2}$/u.test(lastLine) && lastLine.startsWith(reading.contactName) ? lastLine : reading.contactName && reading.contactName.trim().split(/\s+/).length >= 2 ? reading.contactName : null
  if (!reading.provides.signerName && fullName
    && /\bI(?:'ll| will)? sign\b(?! off)|\bI(?:'m| am) (?:the )?(?:one )?sign(?:ing|er|atory)\b|\bsigner is me\b|\bI(?:'ll| will) be (?:the one )?signing\b/.test(body) && !/\bonce I sign\b|\bbefore I sign\b|\bwhen I sign\b|\bif I sign\b|\buntil I sign\b/i.test(body)) reading.provides.signerName = fullName
  if (!reading.provides.signerName) {
    // "ill be the one signing its keisha brown", "Keisha Brown. im the signer"
    const STOP = /^(?:and|my|the|me|email|is|at|for|so|ok|you|your|our|where|what|when|here|just|also|all|now|then)$/i
    const a = /\b(?:i'?ll|i will|i'?m|im|i am) (?:be )?(?:the one |the person )?(?:signing|the signer|the signatory)\b[\s,.:-]*(?:its|it's|it is|name is|name'?s|thats|that's|that is)\s+([\p{L}'-]+) ([\p{L}'-]+)/iu.exec(prepared.body)
    const b = /(?:^|[.!?\n]\s*)(\p{Lu}[\p{L}'-]+) (\p{Lu}[\p{L}'-]+)[.,]? (?:i'?m|im|i am|is) the (?:signer|signatory|one signing)\b/u.exec(prepared.body)
    const m = a ?? b
    if (m && !STOP.test(m[1]!) && !STOP.test(m[2]!)) reading.provides.signerName = [m[1]!, m[2]!].map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ')
  }
  reading.partialPayment = (sig.partialPayment ?? false) || (sig.signals.includes('payment_sent') && /\b(?:the|my|our|a) first (?:half|instal?ments?|part|payment|tranche|\$?\d{3,6})\b/i.test(body))
  reading.rude = sig.signals.includes('hostile') && !ABUSIVE.test(body)
  if (sig.signals.includes('payment_sent') && /\b(?:scheduled|booked|queued|set up)\b[^.!?\n]{0,60}\b(?:deposit|payment|transfer|wire|run)\b|\b(?:deposit|payment|transfer|wire)\b[^.!?\n]{0,30}\b(?:is|are|has been) (?:scheduled|booked|queued)\b|\b(?:goes|go|going) out (?:on |this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i.test(body)
    && !/\b(?:paid|sent|wired|transferred|went out|gone out) (?:today|yesterday|just now|this morning|this afternoon|already)\b|\b(?:has|have) (?:been|gone|now) (?:paid|sent|out|wired|transferred)\b|\bjust (?:paid|sent|wired|transferred)\b/i.test(body)) {
    sig.signals = sig.signals.filter(x => x !== 'payment_sent')
    reading.signals = reading.signals.filter(x => x !== 'payment_sent')
    reading.partialPayment = false
  }
  // "Payment sent once the video is live", "Deposit paid on signing": how payment works, not a payment made
  if (sig.signals.includes('payment_sent') && /\b(?:deposit|payment|balance|funds|fee|invoice)s?\b[^.!?\n]{0,20}\b(?:sent|paid|released|made|processed|issued)\s+(?:once|when|after|upon|on (?:signing|delivery|posting|completion|approval|receipt|go-?live)|within \d|net \d|at the end)\b/i.test(body)
    && !/\b(?:today|yesterday|already|just (?:now|sent|paid)|this morning|this afternoon|last (?:night|week)|ref(?:erence)?\b|confirmation (?:number|no)|went out|has been (?:sent|paid)|have (?:sent|paid)|we(?:'ve| have) (?:sent|paid))\b|\$\s?\d/i.test(body)) {
    sig.signals = sig.signals.filter(x => x !== 'payment_sent')
    reading.signals = reading.signals.filter(x => x !== 'payment_sent')
    reading.partialPayment = false
  }
  if (sig.signals.includes('payment_sent')) {
    const paid = /(?:paid|sent|wired|transferred|deposit|advance|balance|went out|transfer|payment)\b[^.\n$]{0,60}\$\s?(\d[\d,]*(?:\.\d{2})?)|\$\s?(\d[\d,]*(?:\.\d{2})?)[^.\n$]{0,40}(?:went out|was sent|has been (?:paid|sent)|have been (?:paid|sent)|\bpaid\b|sent today|by (?:wire|bank|ach|paypal))/i.exec(body)
    if (paid) reading.paidAmount = Number((paid[1] ?? paid[2])!.replace(/,/g, ''))
    // "sent 700 just now": a bare figure straight after the verb
    const bare = paid ? null : /\b(?:paid|sent|wired|transferred)\s+(?:you\s+|over\s+|across\s+|the first\s+|the second\s+|a first\s+|the\s+|another\s+)?(\d{3,6})\b(?!\s?(?:%|days?|videos?|vids?|units?|emails?|times))/i.exec(body)
    if (bare) reading.paidAmount = Number(bare[1])
    const topUp = paid || bare ? null : /\b(?:paid|sent|wired|transferred)\s+(?:you\s+|over\s+)?(?:the other|another|the remaining|the last|the missing|the extra)\s+\$?(\d{1,6}(?:\.\d{2})?)\b(?!\s?(?:%|days?|videos?|vids?|units?|bottles?))/i.exec(body)
    if (topUp) reading.paidAmount = Number(topUp[1])
    reading.freshPayment = /\b(?:today|just now|just (?:paid|sent|wired|transferred|went)|this morning|this afternoon|yesterday|another|second|further|remaining|the rest|balance|final|went out|has gone out|now (?:paid|sent))\b/i.test(body)
    // several figures: the one sent now is the payment; "the $1,700 was paid weeks ago" is history
    const PAY = /(?:paid|sent|wired|transferred|deposit|advance|balance|went out|gone out|transfer|payment)\b[^.\n$]{0,60}\$\s?(\d[\d,]*(?:\.\d{2})?)|\$\s?(\d[\d,]*(?:\.\d{2})?)[^.\n$]{0,40}(?:went out|was sent|was transferred|has been (?:paid|sent)|have been (?:paid|sent)|\bpaid\b|sent today|by (?:wire|bank|ach|paypal))/i
    const sents = body.split(/(?<=[.!?])\s+|\n+/)
    const now = sents.filter(s => PAY.test(s) && /\b(?:today|just now|just|this morning|this afternoon|now|final|remaining|rest|last)\b/i.test(s) && !/\b(?:weeks?|days?|months?) ago\b|\balready\b|\bearlier\b|\bpreviously\b|\blast (?:week|month)\b|\bwas(?:n't| not)\b|\bfollows\b|\bwill\b/i.test(s))
    if (now.length === 1) { const m = PAY.exec(now[0]!)!; reading.paidAmount = Number((m[1] ?? m[2])!.replace(/,/g, '')) }
    reading.paidInFull = /\b(?:whole|entire|full) (?:fee|amount|sum)\b[^.!?\n]{0,40}\b(?:paid|settled|sent|transferred)\b|\bfee is (?:now )?(?:fully )?(?:settled|paid)\b|\b(?:paid|settled|cleared|sent|transferred) (?:(?:the |another |a further )?\$\s?[\d,.]+k? )?in full\b|\bin full\b[^.!?\n]{0,30}\b(?:paid|sent|settled)\b|\bfull (?:\$\s?[\d,]+|amount|fee|balance)\b[^.!?\n]{0,25}\b(?:is|has been|now|was)?\s*(?:now )?(?:paid|sent|settled|transferred)\b|\bthat(?:'s| is| makes) (?:the )?(?:full |whole |total )?\$\s?[\d,]+ (?:in full|paid|in total)\b|\ball (?:paid|settled)\b|\bwe(?:'re| are) (?:all )?square\b|\bnothing (?:left |more )?(?:outstanding|owing|to pay)\b/i.test(body.replace(NOT_ALL_PAID, ' '))
    if (/\b(?:deposit|upfront(?: payment)?|advance|first half)\b[^.!?\n]{0,25}\b(?:all paid|paid in full|fully paid|settled|all there|complete|covered)\b/i.test(body) && !/\b(?:balance|whole fee|full fee|everything)\b[^.!?\n]{0,30}\b(?:paid|settled)\b/i.test(body)) reading.paidInFull = false
    reading.repeatsPayment = /\bto repeat\b|\bas (?:i|we) (?:said|mentioned|wrote|told)\b|\bno reply\b|\bdid (?:she|you|maya|it) (?:receive|get|arrive|land)\b|\bhas (?:it|the (?:money|payment|deposit|transfer)) (?:arrived|landed|come through)\b|\bstill waiting\b/i.test(body)
  }
  if (ctx.phase === 'agreed') {
    const num = (x: string) => Number(x.replace(/,/g, ''))
    const M = String.raw`(?:\$|\busd\s?|\beur\s?|€)?\s?(\d[\d,]*(?:\.\d{1,2})?)(?![\d,.]*\d)(?!\s?(?:days?|%|percent|videos?|vids?|rounds?|weeks?|bottles?|times|x\b))`
    const flat = body.replace(/\*+/g, '')
    const one = (res: RegExp[]) => { for (const re of res) { const m = re.exec(flat); if (m) return num(m[1]!) } return null }
    let total = one([
      new RegExp(String.raw`=\s*${M}(?!\s+(?:more|extra|on top|less|off)\b)`),
      new RegExp(String.raw`\b(?:total|altogether|in all)\s+(?:paid|sent|transferred)(?: so far| to date)?\s*(?:is|:|=|comes to|of)?\s*${M}`, 'i'),
      new RegExp(String.raw`\b(?:paid|sent|transferred)\s*(?:so far|to date|in total)?\s*:\s*${M}`, 'i'),
      new RegExp(String.raw`\bthat(?:'s| is| makes| comes to| brings (?:it|us|the total) to)\s+${M}\s+(?:paid|sent|in total|so far|altogether)`, 'i'),
      new RegExp(String.raw`${M}\s+(?:has been |have been |is |was )?(?:paid|sent|transferred)\s+(?:so far|in total|to date|altogether)`, 'i'),
      new RegExp(String.raw`\b(?:paid|sent|transferred)\s+(?:you\s+)?(?:a total of\s+)?${M}\s+(?:so far|in total|to date|altogether)`, 'i'),
      new RegExp(String.raw`\b(?:total|sum)\b[^.!?\n$]{0,25}\b(?:paid|sent|transferred)\b[^.!?\n$]{0,15}${M}`, 'i'),
      new RegExp(String.raw`\bpaid (?:so far|to date|in total)\s*(?:is|:|=|of)?\s*${M}`, 'i'),
      new RegExp(String.raw`\b(?:i|we) have paid\s+${M}\s+so far`, 'i'),
      new RegExp(String.raw`\bso\s+${M}\s+(?:in )?total\b`, 'i'),
      new RegExp(String.raw`\b(?:deposit|upfront(?: payment)?)\s+of\s+${M}\s+is\s+(?:now\s+)?(?:complete|paid|done|covered|all (?:paid|there|sent))`, 'i')
    ])
    // "two times $1,412.50 is $2,825"
    const times = new RegExp(String.raw`\b(?:two times|twice|2\s?x|2 times)\s+${M}\s+(?:is|=|makes|comes to)\s+${M}`, 'i').exec(flat)
    if (total === null && times) total = num(times[2]!)
    if (total === null) {
      // "I have paid $412.50 and then $237.50", "- $412.50 (first payment) - $237.50 (second payment)"
      const list = [...flat.matchAll(new RegExp(String.raw`${M}(?=[^$\n]{0,40}\b(?:first|second|third|1st|2nd|3rd)\b)`, 'gi'))].map(m => num(m[1]!))
      const then = new RegExp(String.raw`\b(?:paid|sent|transferred)\s+${M}\s+(?:and then|and (?:a )?further|then|and another|plus)\s+${M}`, 'i').exec(flat)
      if (then) total = num(then[1]!) + num(then[2]!)
      else if (list.length >= 2 && /\b(?:two|three|2|3) (?:transfers|payments|instal+ments)\b|\bfirst (?:payment|transfer)\b/i.test(flat)) total = list.reduce((a, b) => a + b, 0)
    }
    const potless = flat.replace(/[^.!?\n]*\b(?:left|remaining) in (?:the|our|my) (?:pot|budget|kitty|bank|account)\b[^.!?\n]*/gi, ' ')
    const outstanding = ((res: RegExp[]) => { for (const re of res) { const m = re.exec(potless); if (m) return num(m[1]!) } return null })([
      new RegExp(String.raw`\b(?:outstanding|remaining|still (?:due|owed|to pay)|left to pay|balance)\s*(?:should be|is|:|=|of)?\s*${M}`, 'i'),
      new RegExp(String.raw`${M}\s+(?:is |are )?(?:still )?(?:remains?|remaining|outstanding|left|due|owed|to go)\b`, 'i'),
      new RegExp(String.raw`\b(?:leaves|leaving)\s+${M}`, 'i')
    ])
    const deniesFull = /\bpaid in full\s*\?+\W{0,3}no\b|\b(?:have|has|had) not sent (?:a|any|the) payment\b|\bthere is no payment update\b|\b(?:was|is) not a (?:second |new )?payment\b|\bnot a payment update\b/i.test(flat) || /\b(?:not|n't|never) (?:yet )?paid (?:\w+ ){0,3}in full\b|\b(?:did not|didn't|didnt|have not|haven't|havent) (?:pay|paid) (?:\S+ ){0,3}in full\b|\byour payment (?:count|total|record)s? (?:is|are) (?:wrong|off|incorrect)\b|\bNOT paid\b|(?<!\bwhat )\b(?:is|are|remains?) still outstanding\b(?!\s*\?)|\byour (?:figures?|totals?|ledger|numbers?|count) (?:is|are) (?:wrong|off|incorrect|still missing)\b|\bstill missing the\b|\bplease correct your (?:ledger|records|figures)\b/.test(flat)
    const same = /\bhow much (?:has been|have we|did we) paid\b|\bby your records\b|\bdid not confirm the figures\b|\bsame (?:payment|transfer|one)\b|\bnot a new (?:one|payment|transfer)\b|\b(?:already|previously) (?:mentioned|reported|told you)\b|\b(?:i|we) mentioned (?:yesterday|earlier|before|last)\b|\bhas (?:now )?cleared\b|\bto be clear, (?:that|this) is the\b/i.test(flat)
    // a figure that is the agreed fee restated ("$850 of $1,700") is not a total paid
    const balancePaid = /\b(?:balance|remainder|rest|second half|final (?:payment|instal+ment)) of \$\s?[\d,.]+ (?:was|has been|is now|went|got) (?:\w+ )?(?:paid|sent|wired|settled|transferred|out|released)\b/i.test(body)
    reading.ledger = { total, outstanding: balancePaid || (total !== null && outstanding === total) ? null : outstanding, same, deniesFull }
    // sums with nothing about money changing hands are prices being discussed, not a payment record
    if (!/\b(?:paid|pay(?:ment|ments)?|sent|transfer\w*|wired?|deposit|remit\w*|received|landed|arrived|owe[ds]?|owing|outstanding|balance|invoice[ds]?|settled)\b/i.test(flat)) reading.ledger = { ...reading.ledger, total: null, outstanding: null }
    reading.ledger.stillOwed = /\bstill (?:to pay|to be paid|due|owed|owing|outstanding)\b|\b(?:is|are|remains?) (?:still )?(?:outstanding|owed|owing|unpaid)\b|\boutstanding\s*:|\b(?:left|yet) to pay\b|\bto be paid\b/i.test(flat)
    // a message about what has been paid is not a new price
    if ((total !== null || deniesFull || reading.ledger.outstanding !== null) && !sig.signals.includes('change_terms') && /\bpaid\b|\bpayment\b|\bowed?\b|\boutstanding\b/i.test(flat)) { delete reading.terms.totalFee; reading.checksTerms = false; reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis') }
  }
  reading.delivered = /\b(?:was|were|got|been|shows?(?: as| it| it as| the \w+ (?:was|as))?|marked(?: as)?|says?) delivered\b|\bdelivered (?:on|last|yesterday|today|this morning)\b|\b(?:has|have) (?:now )?arrived\b|\barrived (?:on|last|yesterday|today|this morning|safely)\b|\bdelivered (?:on )?(?:mon|tue|wed|thu|fri|sat|sun)\w*\b|\b(?:product|products|parcel|package|box|boxes|shipment|samples?|order|goods|everything) (?:has |have |just |finally |all )?(?:arrived|landed|showed up|turned up|got (?:here|there)|came)\b/i.test(body.replace(/[^.!?\n]*\b(?:agreement|contract|invoice|draft|email|e-mail|payment|deposit|w-?9|po|purchase order|form)\b[^.!?\n,;]{0,30}\b(?:arrived|delivered)\b[^.!?\n]*/gi, ' ').replace(/[^.!?\n]*\b(?:when|once|if|until|after|as soon as|whether|didn'?t say|did not say|neither|nothing|not)\b[^.!?\n]*\b(?:delivered|arrived)\b[^.!?\n]*/gi, ' ')) && !/\bnot (?:yet )?(?:been )?(?:delivered|arrived)|hasn't (?:arrived|been delivered)/i.test(body)
  // "the payment hasn't gone out yet" is about money, not the parcel
  reading.shipRetracted = SHIP_RETRACTED.test(body.replace(/\b(?:payment|deposit|invoice|money|transfer|wire|funds|balance|fee|contract|agreement|brief|email|draft|video)s?\b(?:(?!\b(?:but|and|while|though)\b)[^.?!\n,;]){0,40}/gi, ' '))
  // "1500 is my MAX not my offer", "1500 is the most i can ever spend": the figure is a ceiling
  if (!reading.budgetMax && !reading.feePerVideo) {
    const m = /\$?\s?(\d{1,3}(?:,\d{3})+|\d{3,6})\b[^.?!\n\d]{0,12}\b(?:is|was|=) (?:my|our|the) (?:max|maximum|ceiling|limit|cap|most (?:i|we) can)\b/i.exec(body)
    const v = m ? Number(m[1]!.replace(/,/g, '')) : 0
    if (m && v >= 100 && (!reading.terms.totalFee || reading.terms.totalFee.value === v)) {
      reading.budgetMax = { value: v, evidence: m[0], basis: 'explicit' }
      delete reading.terms.totalFee
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee')
    }
  }
  // "our limit is $1,900 and I prefer to stay well under. What is the price then?": a ceiling, not an offer
  if (reading.budgetMax && reading.terms.totalFee?.value === reading.budgetMax.value && !reading.feePerVideo
    && /\bwhat(?:'?s| is| would be) (?:the|your) (?:actual |real )?(?:price|quote|rate|cost|fee|number|best)\b|\bsend (?:me|us) (?:your|a|the) (?:price|quote)\b|\bprefer to stay (?:well |far )?(?:under|below)\b|\b(?:stay|come in|be) (?:well |far )(?:under|below)\b|\bis (?:my|our) (?:max|maximum|ceiling|limit|cap)\b[^.?!\n]{0,20}\bnot (?:my|our|an) offer\b|\b(?:most|max) (?:i|we) can (?:ever )?spend\b/i.test(body)) delete reading.terms.totalFee
  reading.singleOnly = /\b(?:stop|quit|no need to keep) (?:offering|sending|including|quoting)\b[^.?!\n]{0,40}\boption\b|\boption [b-d]\b[^.?!\n]{0,30}\b(?:no use|not (?:of )?(?:interest|use)|irrelevant|useless|not an option|off the table|no good)\b|\b(?:not interested in|do not want|don'?t want|no interest in) (?:the |a |any )?(?:other|second|alternative|smaller|cheaper|one[- ]video) option/i.test(body)
  reading.extraRound = ctx.phase === 'agreed' && /\b(?:extra|additional|another|further|one more|a (?:second|third|2nd|3rd)|paid) (?:revision |edit(?:ing)? )?(?:round|revision)\b/i.test(body)
    && /\b(?:is fine|is ok(?:ay)?|that'?s fine|go ahead|approved (?:it|that|the)|we accept|i accept|accepted|agreed|let'?s do (?:it|that)|we(?:'ll| will) (?:take|pay|do)|happy to pay|add (?:it|the \$?\d+) to)\b/i.test(body)
    && !/\b(?:why should|not paying|won'?t pay|refuse|no way|shouldn'?t (?:have to|count)|should not (?:have to|count))\b/i.test(body)
    && !/\b(?:go ahead|proceed|stick|continue|carry on|fine|ok(?:ay)?|happy) with (?:just |only )?(?:one|the one|1|a single|the (?:included|original|agreed)) (?:round|revision)\b|\b(?:no|without|skip|forget|drop|don'?t need|do not need|won'?t need|will not need) (?:the |an? |any )?(?:extra|additional|second|another|further)\b/i.test(body)
  reading.dispute = /\bbreach of (?:the |our |this )?(?:agreement|contract|deal)\b|\b(?:give|hand|pass|send|refer|take|escalate) (?:it|this|the matter|the case) (?:over )?to (?:our|my|the|a) (?:lawyers?|attorneys?|legal (?:team|department|counsel))\b|\bspeaks? about the lawyers?\b|\blegal (?:action|steps|proceedings)\b|\btake (?:this|it|you|her) to court\b|\bclaim (?:damages|compensation)\b|\bwithhold(?:ing)? (?:the |our )?(?:payment|balance|second payment)\b/i.test(body)
  // "what would a 3rd video cost if we added one later"
  if (ctx.phase === 'agreed' && !reading.terms.videos) {
    const ord = /\ba (2nd|second|3rd|third|4th|fourth|5th|fifth) (?:video|vid)\b/i.exec(body)
    if (ord && /\b(?:cost|price|how much|run)\b/i.test(body)) reading.terms.videos = { value: ({ '2': 2, s: 2, '3': 3, t: 3, '4': 4, '5': 5 } as Record<string, number>)[ord[1]![0]!.toLowerCase()] ?? (/^fo/i.test(ord[1]!) ? 4 : 5), evidence: ord[0], basis: 'explicit' }
  }
  reading.hypothetical = /\bhypothetic(?:al(?:ly)?)?\b|\b(?:we )?chang(?:e|ing) nothing\b|\bnothing changes\b|\b(?:only|just) (?:to know|for (?:my |our )?info(?:rmation)?|for (?:the |our |my )?(?:budget|planning|records?))\b|\bwhat would it cost\b|\bjust (?:curious|wondering|asking|a question)\b|\b(?:wasn'?t|was not|not|am not|i'?m not) asking to (?:buy|change|add|extend)\b|\bwhat (?:would|wld|wud|might) (?:it|that|an?|the|\w+ing) [^.?!\n]{0,40}?\b(?:cost|be|run)\b|\b(?:do not|don'?t|dont|not) chang(?:e|ing) anything\b|\bhow much (?:would|wld|wud) (?:it|that) (?:be|cost|run)\b|\bwhat(?:'?s| is| would be) the (?:cost|price) (?:to|of|for) (?:extend|add)\w*\b[^.?!\n]{0,60}\b(?:later|down the line|in future|if (?:they|it|we|things))\b/i.test(body + '\n' + unquoted)
  // "ok do the rush. 5 days", "can you do a 5 day turnaround instead? how much?": a faster turnaround on an agreed deal
  if (ctx.phase === 'agreed' && !ctx.complete && /\brush\w*\b|expedit\w*|\bfaster\b|\bquicker\b|turn ?around/i.test(body) && !reading.signals.includes('cancel')) {
    if (!reading.terms.turnaroundDays) {
      const all = [...body.matchAll(/\b(\d{1,2})[ -]?(?:days?|d)\b/gi)]
      if (all.length === 1 && !reading.terms.netDays && !reading.terms.usageRightsDays && !reading.terms.sparkAdsDays && !reading.terms.exclusivityDays) reading.terms.turnaroundDays = { value: Number(all[0]![1]), evidence: body.trim().slice(0, 160), basis: 'explicit' }
    }
    if (reading.terms.turnaroundDays) {
      const asksOnly = /\bhow much\b|\bwhat (?:would|will|does)\b|\bcost\b|\bextra\?|\bprice\b/i.test(body) && !/\bdo the rush\b|\brush it\b|\bgo ahead\b|\blet'?s (?:do|go)\b|\bwe need\b|\bneed it\b|\bplease (?:do|add|rush|change|make)\b/i.test(body)
      if (asksOnly) { reading.hypothetical = true; reading.signals = reading.signals.filter(x => x !== 'change_terms') }
      else if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms')
      reading.contested = reading.contested.filter(k => k !== 'change_terms')
      reading.questions = reading.questions.filter(q => !/\bhow much\b|\bcost\b|\bturn ?around\b|\brush\b/i.test(q.text))
    }
  }
  // "add a third video", "one more video please": a count relative to what is agreed
  if (ctx.phase === 'agreed' && ctx.agreedVideos && !ctx.complete) {
    const ORD: Record<string, number> = { second: 2, third: 3, fourth: 4, fifth: 5, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5 }
    const NUM: Record<string, number> = { one: 1, two: 2, three: 3, '1': 1, '2': 2, '3': 3 }
    const VERB = String.raw`\b(?:add|adding|include|want|like|need|book|do|get|have)\b[^.!?\n]{0,25}\b`
    const o = new RegExp(VERB + String.raw`a (second|third|fourth|fifth|2nd|3rd|4th|5th) (?:video|vid|tiktok)\b[^.!?\n]*[.!?]?`, 'i').exec(body)
    const r = new RegExp(VERB + String.raw`(?:(one|two|three|1|2|3) (?:more|additional|extra)|another|an additional|an extra) (?:videos?|vids?|tiktoks?)\b[^.!?\n]*[.!?]?`, 'i').exec(body)
    const asksPrice = /\bhow much\b|\bwhat (?:would|will|does|is)\b[^.!?\n]{0,30}\b(?:cost|be|price|total|come to|run)\b|\bcost\?|\bprice\?/i.test(body) && !/\b(?:please|pls) add\b|\blet'?s add\b|\bgo ahead\b/i.test(body)
    const bare = !o && !r && asksPrice ? /\b(?:a|the|for a|for the) (second|third|fourth|fifth|2nd|3rd|4th|5th) (?:video|vid|tiktok)\b[^.!?\n]*[.!?]?/i.exec(body) : null
    const hit = o ?? r ?? bare
    const ord = o ?? bare
    const n = ord ? ORD[ord[1]!.toLowerCase()]! : r ? ctx.agreedVideos + (r[1] ? NUM[r[1].toLowerCase()]! : 1) : 0
    // "can you add a fourth video?" on a two-video deal does not follow from what is agreed: a person reads it, and it is no revision
    const cur = reading.terms.videos?.value
    if (hit && ord && n > ctx.agreedVideos + 1 && (cur === undefined || cur === n)) {
      delete reading.terms.videos
      reading.signals = reading.signals.filter(x => x !== 'revision_request')
      if (!reading.questions.some(q => q.text.includes(hit[0].trim().slice(0, 30)))) reading.questions.push({ text: hit[0].trim(), category: 'other' })
    }
    if (hit && n > ctx.agreedVideos && (cur === undefined || cur === n) && (!ord || n === ctx.agreedVideos + 1) && !/\b(?:later|next (?:month|quarter|year|campaign|time)|down the (?:line|road)|future|might|may\b|maybe|not now|another time|some ?day)\b/i.test(body)) {
      reading.terms.videos = { value: n, evidence: hit[0].trim(), basis: 'explicit' }
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos')
      reading.signals = reading.signals.filter(x => x !== 'revision_request')
      if (asksPrice) { reading.hypothetical = true; reading.questions = reading.questions.filter(q => !/\b(?:second|third|fourth|fifth|2nd|3rd|4th|5th|another|more|additional|extra) (?:video|vid|tiktok)/i.test(q.text)) }
      else if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms')
      reading.contested = reading.contested.filter(k => k !== 'change_terms')
    }
  }
  // "would you be open to doing a TikTok Live with us? How much would that be?": one live stream more than agreed
  if (ctx.phase === 'agreed' && !ctx.complete && ctx.agreedLives !== undefined && !reading.terms.liveStreams) {
    const asks = /\bhow much\b|\bwhat (?:would|will|does|is)\b[^.!?\n]{0,30}\b(?:cost|be|price|total|come to|run)\b|\bcost\?|\bprice\?|\b(?:can|could|would|will) (?:we|you|u)\b[^.!?\n]{0,60}\?|\bopen to\b|\bup for\b/i.test(body) && !/\b(?:please|pls) add\b|\blet'?s add\b|\bgo ahead\b|\bwe(?:'d| would) like to (?:add|book)\b|\bwe want to (?:add|book)\b/i.test(body)
    const LIVE = String.raw`(?:a|an|one|another|1) (?:tiktok |tik tok )?(?:live ?streams?|live session|live shopping (?:event|session)|live(?! (?:on|by|date|before|after|within|in \d))|livestream)\b`
    const live = new RegExp(String.raw`\b(?:add|adding|include|do|doing|host|hosting|run|running|book|want|like|open to|up for|interested in|join)\b[^.!?\n]{0,40}\b` + LIVE + String.raw`[^.!?\n]*[.!?]?`, 'i').exec(body)
    if (live && !/\b(?:later|next (?:month|quarter|year|campaign|time)|down the (?:line|road)|future|not now|another time|some ?day)\b/i.test(body)) {
      reading.terms.liveStreams = { value: ctx.agreedLives + 1, evidence: live[0].trim(), basis: 'explicit' }
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'liveStreams')
      if (asks) { reading.hypothetical = true; reading.signals = reading.signals.filter(x => x !== 'change_terms'); reading.questions = reading.questions.filter(q => !/\blive\b|\blivestream\b|^\W*(?:and |so )?how much (?:would|is|will) (?:that|it)\b|^\W*(?:and |so )?what would (?:that|it) (?:cost|be|run)\b/i.test(q.text)) }
      else if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms')
      reading.contested = reading.contested.filter(k => k !== 'change_terms')
    }
  }
  if (ctx.phase === 'agreed' && !ctx.complete && reading.contested.includes('change_terms') && (reading.terms.sparkAdsDays || reading.terms.usageRightsDays || reading.terms.exclusivityDays)
    && /(?:^|[.!?\n]\s*)(?:please |pls |kindly |also |and )*add (?:\w+ ){0,4}?(?:usage|whitelist\w*|spark|exclusivity|rights)\b/i.test(body) && !/\?/.test(body)) {
    reading.contested = reading.contested.filter(k => k !== 'change_terms')
    if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms')
  }
  // "30 days of Spark Ads access would be good", in answer to "tell me how many days and I will quote it": a length to
  // price, not yet an instruction to add it
  if (ctx.phase === 'agreed' && !reading.hypothetical && !reading.signals.includes('change_terms') && (reading.terms.sparkAdsDays || reading.terms.usageRightsDays || reading.terms.exclusivityDays) && !reading.terms.totalFee
    && /\bwould (?:be (?:good|great|ideal|enough|fine|perfect|plenty|best|nice)|work|do|suit)\b|\bwe(?:'d| would) (?:need|want|like|be looking at)\b|\bwe (?:were|are) thinking\b|\b(?:probably|maybe|ideally|around|about)\b|\b(?:we|they|(?:the |our |my )?(?:client|brand|team|boss|legal))(?:'d| would| also| really| now| do| does)* (?:need|want|like|require|prefer|ask(?:ed|ing)? for)s?\b(?! to (?:confirm|check|remind|flag|point out))|\bis that (?:a problem|possible|ok|okay|doable|fine|alright)\b|\b(?:can|could|would|will) (?:you|u|she|maya) (?:agree|commit|do|hold off|refrain|avoid)\b|^(?:\S+\s+){0,8}please\s*[.!]?\s*$/i.test(body.trim())
    && !/\b(?:as|like|what) we agreed\b|\bwe agreed\b|\b(?:agreement|contract) (?:says|states|includes|has|mentions)\b|\bas (?:agreed|discussed|per)\b/i.test(body)
    && !/\b(?:please|pls) (?:add|include|update|change|amend)\b|\b(?:let'?s|lets) (?:add|do|go)\b|\bgo ahead\b|\badd (?:it|that|them)\b|\bconfirm(?:ed)?\b/i.test(body)) {
    reading.hypothetical = true && !/\b(?:please|pls|plz) (?:add|extend|change|update|amend)\b|(?<!\bif [^.?!\n]{0,40})\b(?:let'?s|we(?:'d| would) like to|we want to|go ahead and) (?:add|extend|change|do that)\b/i.test(body)
    if (reading.hypothetical && reading.terms.exclusivityDays) reading.questions = reading.questions.filter(q => !/\bcompet\w+|\brivals?\b|\bother (?:\w+ ){0,2}brands?\b|\bis that (?:a problem|possible|ok|okay|doable|fine|alright)\b/i.test(q.text))
  }
  reading.approvalRetracted = /\b(?:did not|didn'?t|have not|haven'?t|never) approved?\b(?! of)|\bno content (?:is |was |has been )?approved\b|\bnothing (?:is|was|has been) approved\b|\bnot approved (?:anything|any|it|the|yet)\b/i.test(body)
  {
    const ny: NonNullable<Reading['notYet']> = []
    const said = body.split(/(?<=[.!?])\s+|\n/).filter(x => !/\?\s*$/.test(x) && !/^\s*(?:if|once|when|until|unless)\b/i.test(x)).join(' ')
    if (/\b(?:can'?t|cannot|can not|unable to|not (?:able|ready|in a position) to|won'?t be able to) (?:approve|sign (?:this |it |that )?off)\b|\b(?:hasn'?t|haven'?t|has not|have not|not yet|isn'?t|is not|aren'?t) (?:yet )?(?:been )?(?:approved|signed off)\b|\bstill (?:needs?|awaiting|waiting (?:on|for)) (?:legal |internal |final |client |our )?(?:approval|sign[- ]off)\b/i.test(said)) ny.push('approval')
    if (/\b(?:deposit|payment|invoice|money|transfer|wire|balance)\b[^.?!\n,;]{0,30}(?:\b(?:was|is|has|have|did)(?: not|n'?t)|\bnot yet)\s+(?:been |yet |actually )?(?:sent|paid|gone? (?:out|through)|processed|made|released)\b|\b(?:haven'?t|have not|didn'?t|did not|not yet) (?:actually )?(?:sent|send|paid|pay|processed|process|wired?|made|make|released?) (?:the |your |any |you (?:the |your )?)?(?:deposit|payment|invoice|money|transfer|balance)\b/i.test(said)) ny.push('payment')
    if (/\bbrief\b[^.?!\n,;]{0,20}(?:\b(?:is|are|was)(?: not|n'?t)|\bnot (?:yet|quite))\s+(?:yet |quite |been )?(?:ready|finished|done|final|finali[sz]ed|signed off|sent)\b|\b(?:haven'?t|have not|not yet|still (?:need|have) to) (?:sent|send|finished|finish|written|write|finali[sz]ed?) (?:the |your |a |you (?:the |a )?)?brief\b/i.test(said)) ny.push('brief')
    if (/\b(?:nobody|no one) (?:here )?(?:has |have )?signed\b|\b(?:contract|agreement|paperwork)\b[^.?!\n,;]{0,25}\b(?:hasn'?t|has not|isn'?t|is not|not yet) (?:yet )?(?:been )?(?:signed|countersigned)\b|\b(?:haven'?t|have not|not yet) (?:signed|countersigned)\b(?! off)/i.test(said)) ny.push('contract')
    if (ny.length) reading.notYet = ny
  }
  reading.takesIt = /\b(?:let'?s|lets|please|pls|ok(?:ay)?,?|yes,?|yep,?|sure,?|great,?|we(?:'d| would) like to|we(?:'ll| will)|can you|could you)\s+(?:go ahead and\s+)?(?:add|do|include|book|take|have)\s+(?:it|that|them|this)\b|\badd (?:it|that|them)(?: on| in| please| pls)?\s*[.!]*\s*$|\bgo ahead with (?:it|that|this)\b|\bwe(?:'ll| will) take (?:it|that)\b/i.test(body)
  reading.sameAsBefore = !!reading.sameAsBefore || /\bsame (?:deal|terms|rates?|price|fee|package|arrangement|set-?up|thing|budget) (?:as )?(?:last time|before|previous(?:ly)?|the last (?:one|time)|our last (?:deal|campaign|collab\w*)|last (?:campaign|collab\w*|deal|month|quarter|year))\b|\bsame as (?:last time|before|the last (?:one|time))\b|\b(?:as|like) (?:last time|before),? (?:same|again)\b|\bsame (?:deal|terms|rates?|price|fee) again\b/i.test(body)
  reading.asksWhatFor = /\bdeliverables?\s*[:\-–]?\s*(?:are |is )?(?:you tell (?:us|me)|up to you|tbd|open|flexible|whatever you (?:think|recommend|suggest))|\b(?:you tell (?:us|me)|up to you|your call) (?:on |what |how many )?(?:the )?(?:deliverables|videos|content|format|we (?:can )?get)\b|\bwhat (?:do|would) (?:you|u) (?:suggest|recommend|propose)\b[^.!?\n]{0,40}\b(?:for|with|at|within|on) (?:that|this|the budget|our budget|that budget|\$\s?\d)|\bwhat (?:can|could|would|do|does|will) (?:we|i|that|this|it|you) (?:get|buy|offer|do|include)\b[^.!?\n]{0,40}\b(?:for|with|at|within|on) (?:that|this|it|the budget|our budget|that budget|that amount|\$\s?\d)|\bwhat (?:would|does|will|can|could) (?:that|this|it|\$\s?\d[\d,.]*k?) (?:get|buy) (?:us|me)\b|\bwhat(?:'s| is) possible (?:for|with|at|within|on) (?:that|this|the budget|our budget|\$\s?\d)/i.test(body)
  reading.wantsOptions = /\bquote (?:me|us)\b|\bcompar\w+|\bfour options\b|\b(?:two|three|both|several|a few) (?:options|quotes|prices|packages)\b|\ba (?:number|price|quote|figure) for each\b|\bwhat would\b[^.!?\n]{0,80}\bcost\b|\bhow much (?:for|would|is)\b|\bprice (?:for|of|on) (?:each|both)\b|\bdepends on (?:the )?price\b|\bwith and without\b/i.test(body)
  if (ctx.phase !== 'agreed' && !ctx.lastProposal?.length && reading.terms.videos && !reading.terms.totalFee && !reading.feePerVideo && !reading.unresolved.some(u => u.key === 'videos')) {
    const WORD: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6 }
    const N = String.raw`(\d|1[0-2]|two|three|four|five|six)`
    const m = new RegExp(String.raw`\b(?:rates?|price|cost|quote|how much)\b[^.!?\n\d]{0,15}\b(?:for|on) ${N}\s*\?|\b(?:and|or|also)(?:,? (?:what|how) about)?(?: for)? ${N}\s*\?|\b(?:what|how) about ${N}\s*\?`, 'i').exec(body)
    const raw = m ? (m[1] ?? m[2] ?? m[3])! : ''
    const n = m ? (WORD[raw.toLowerCase()] ?? Number(raw)) : 0
    const have = reading.terms.videos.value
    if (m && n > 0 && n !== have) {
      reading.unresolved.push({ key: 'videos', kind: 'range', candidates: [Math.min(have, n), Math.max(have, n)], evidence: m[0] })
      delete reading.terms.videos
      reading.wantsOptions = true
      reading.questions = reading.questions.filter(q => !m[0].includes(q.text.slice(0, 20)) && !q.text.includes(m[0].slice(0, 20)))
    }
  }
  // "half the fee paid in product": part of the fee offered in goods
  reading.perfPay = ctx.phase !== 'agreed' && !/\bbonus|\bon top\b|\bplus\b|\bin addition\b|\bas well as\b/i.test(body)
    && /\$\s?\d[\d,.]*\s?(?:per|\/|for every|for each|a) (?:1,?000 |1k |thousand |\d+k? )?views?\b|\bcpm\b|\bpay[- ]per[- ](?:view|click|sale)\b|\bperformance[- ]based (?:pay|payment|compensation|deal|model|fee)\b|\bpaid (?:per|by|on) (?:view|views|performance|results)\b/i.test(body)
  reading.partProduct = /\b(?:half|part|some|a portion|portion|\d{1,2} ?%) (?:of )?(?:the |your |that |our )?(?:fee |payment |rate |compensation |budget |it |that )?(?:would be |to be |will be |is |can be )?(?:paid |payable |covered |settled )?(?:in|as|via|through|with) (?:products?|merch(?:andise)?|store credit|gift ?cards?|credit|trade|kind|goods)\b|\bpart[- ]cash,? (?:and )?part[- ]product\b|\bmix of (?:cash|product|money) and (?:products?|cash|money)\b|\b(?:in|as) (?:products?|store credit|gift ?cards?|goods) and (?:the )?(?:other half|half|rest|remainder|balance) in (?:cash|money)\b/i.test(body) && !/\bno\b[^.!?\n]{0,20}\b(?:product|credit)\b/i.test(body)
  reading.withAndWithout = /\bcost on top\s*\?|\bdoes (?:it|that|the price) include any\b|\bwith(?:,? and|\/| or) without\b|\borganic only\b|\bwithout (?:any )?(?:paid )?usage\b|\bno (?:paid )?usage\b/i.test(body)
  reading.checksTerms = /\b(?:correct|right|yes)\s*\?|\bor not\s*\?|\b(?:so|to) (?:i|we) (?:have|get|got) (?:it|this|that) right\b|\bmy notes? sa(?:y|id|ys)\b|\bi(?:'m| am| was) sure we (?:said|agreed)|\b(?:we|you) (?:said|agreed)\b[^.!?\n]{0,40}\bnot\b|\bcan you (?:confirm|correct)\b|\bis (?:it|that|this)\b[^.!?\n]{0,80}\?|\bi (?:thought|understood|had)\b[^.!?\n]{0,40}\b(?:was|were|it as)\b/i.test(body)
  if (ctx.phase === 'agreed' && (reading.ledger.total !== null || reading.ledger.deniesFull) && !sig.signals.includes('change_terms')) reading.checksTerms = false
  {
    // "the invoice is wrong. We agreed $400 total": a different figure put on the agreement
    const said = /\b(?:we|you|i) (?:had )?agreed (?:on |to |at )?\$\s?(\d[\d,]*(?:\.\d+)?)/i.exec(body)
    const v = said ? Number(said[1]!.replace(/,/g, '')) : null
    if (ctx.phase === 'agreed' && v !== null && ctx.agreedFee !== undefined && v !== ctx.agreedFee && !sig.signals.includes('change_terms') && /\bwrong\b|\bincorrect\b|\bfix\b|\bmistake\b|\bshould (?:be|say|read)\b|\bnot \$?\d|\bi owe\b|\bwe owe\b/i.test(body)) {
      reading.claimsFee = v
      if (reading.paidAmount === v) reading.paidAmount = null
      delete reading.terms.totalFee
    }
  }
  reading.disputesFigure = !!reading.claimsFee || /\b(?:i|we) said \$?\d[\d,.]*k?,? not \$?\d|\bsure (?:we|you|i) (?:said|agreed|quoted)\b|\b(?:we|you) (?:said|agreed(?: on| to)?|quoted) \$?\d[\d,.]*k?,? not\b/i.test(body)
  reading.noCommission = /\b(?:no|not|don't|do not|doesn't|does not|without|never|drop|disregard|forget|rejected?|declined?)\b[^.!?\n]{0,40}\b(?:commission|affiliate|rev(?:enue)?[- ]share)|\b(?:commission|affiliate)\b[^.!?\n]{0,30}\b(?:is|was|are) (?:not|off|out)\b|\bflat fee only\b/i.test(body) && !/\bcommission\b[^.!?\n]{0,20}\b(?:instead|rather than)|\bno\b[^.!?\n]{0,15}\bfee\b[^.!?\n]{0,20}\bcommission only/i.test(body)
  if (reading.noCommission && reading.terms.commissionPct && reading.terms.commissionPct.value > 0 && /\b(?:remove|drop|without|no|not|forget|take out|strip)\b[^.!?\n]{0,30}\b\d{1,2}\s?%/i.test(reading.terms.commissionPct.evidence)) reading.terms.commissionPct = { ...reading.terms.commissionPct, value: 0 }
  // "Video 1 is approved. Video 2 is still awaiting the revised cut": only the videos named are approved
  {
    const named = [...body.matchAll(/\b(?:video|vid|draft|cut|clip)s? ?#?(\d)\b(?: v\d)?(?: (?:draft|cut))?(?:\s*\([^)\n]{0,90}\))?[^.!?\n]{0,50}?(?<!\bnot )(?<!\bnot yet )\b(?:approved|cleared|good to go|signed off|is fine|looks great|can go live|may be posted|can be posted)\b/gi)].filter(m => !/\b(?:if|once|when|after|provided|as soon as|until|unless)\b[^.!?\n]*$/i.test(body.slice(0, m.index))).map(m => Number(m[1]))
    const allOf = /\b(?:all|both|every|each)\b[^.!?\n]{0,30}\b(?:videos?|drafts?|cuts?|clips?|of them)\b[^.!?\n]{0,30}\b(?:approved|cleared|good to go|signed off)\b|\b(?:everything|all) (?:is |are )?(?:now )?approved\b|\b(?:that(?:'s| is)|so) (?:all|everything) approved\b|\bthat'?s both (?:done|approved|signed off)\b/i.test(body)
    if (named.length && !allOf) reading.approvedOnly = [...new Set(named)]
    else if (!allOf && ctx.phase === 'agreed' && /\b(?:post|approve|approved|publish) (?:that|this) one\b|\bstill (?:waiting|wait|to see|need to see)\b[^.!?\n]{0,50}\b(?:one|video|vid|draft|cut)\b|\bthe (?:other|second|next)(?: (?:one|video|vid|draft|cut))?\b[^.!?\n]{0,50}\b(?:still|not yet|pending|to come|needs?|isn'?t)\b/i.test(body)) reading.approvedOnly = [0]
    if (named.length && !allOf && ctx.phase === 'agreed' && reading.signals.includes('content_approved') && !reading.signals.includes('revision_request')
      && /(?:^|\n)\s*(?:[-*•·]|\(?[a-h1-9][.)])?\s*(?:caption|hashtags?|audio|music|text|thumbnail|hook|intro|ending|cta|voice ?over)\s*:\s*(?:please|pls|can you|could you|swap|move|change|fix|replace|add|remove)\b|\b(?:please|pls) (?:swap|move|put|change|fix|replace|re-?order|add|remove)\b[^.!?\n]{0,80}(?:\b(?:caption|hashtags?|tag|text|audio|music|voice ?over)\b|#\w+)|\b(?:video|vid|draft|cut) #?\d[^.!?\n]{0,40}\bnot approved\b[^\n]{0,80}\b(?:changes?|add|fix|remove|redo)\b/i.test(body)) reading.signals.push('revision_request')
  }
  reading.standsFirm = body.split(/(?<=[.!?\n])\s+/).some(s => !/\?\s*$/.test(s) && !/\b(?:your|ur|her|maya'?s) (?:rate|price|fee|quote|offer)\b/i.test(s)
    && /\btake it or leave it\b|\bnon-?negotiable\b|\bnot (?:negotiable|up for (?:negotiation|discussion))\b|\b(?:that(?:'s| is)|this is|it(?:'s| is)) (?:our|my|the) (?:final|last|best|only) (?:offer|price|number|rate)\b|\b(?:can(?:'t|not)|won'?t|will not|unable to) (?:go|do|pay|offer|move) (?:any )?(?:higher|more|above that|further|up)\b|\b(?:our|the|my) (?:rate|budget|offer|price|number) (?:is|stays|remains) (?:fixed|firm|final|what it is)\b|\bas (?:high|far) as (?:we|i) (?:can )?go\b|\bno (?:room|wiggle room|flexibility) (?:on|in) (?:the |our )?(?:rate|budget|price|fee)\b/i.test(s))
  reading.keepOriginal = /\b(?:leave|keep)\b[^.!?\n]{0,30}\bas[- ]is\b|\b(?:leave|keep|stick|stay|proceed|go ahead|continue|back to)\b[^.!?\n]{0,60}\b(?:as (?:we )?(?:originally )?agreed|as (?:it )?was|the original|originally agreed|what we (?:had|agreed)|agreed terms)\b|\b(?:forget|drop|scrap|withdraw|never ?mind)\b[^.!?\n]{0,30}\b(?:change|extension|request|amendment|that|off|discount|reduction)\b|\bnot asking for\b[^.!?\n]{0,40}\bany ?more\b|\bno changes?\b(?! (?:to|in) (?:the |our )?(?:brief|script|video|draft)| (?:needed|required|from))|\bno extension\b|\b(?:stays?|remains?|leave it|keep it) (?:exactly )?as (?:originally |it was )?(?:agreed|signed)\b|\bnothing changes\b|\b(?:we are|we're|i am|i'm) declining\b|\bdeclin\w+ (?:the|that|your) (?:extension|add-?on|uplift|quote)\b|\b(?:keep|leave) it (?:at|as is|as it is|how it is)\b|\b(?:let'?s|we(?:'ll| will)|i(?:'ll| will)|we can|gonna|going to) (?:just )?(?:skip|pass on|hold off on|leave out|leave|drop|forget(?: about)?|do without) (?:the|that) (?:live(?: ?stream)?|livestream|extension|add-?on|extra (?:video|round|days)|rush|upgrade|extra|second video|third video|usage|spark ads?|whitelisting|exclusivity)\b(?! (?:from|in|out of) (?:the|our) (?:deal|agreement|contract))|\b(?:we(?:'ll| will)|let'?s) (?:just )?keep (?:all|both) (?:three|two|four|five|\d|of them|the videos|videos)\b|\b(?:we(?:'ll| will)|let'?s) (?:just )?(?:keep|leave) (?:everything|it all|things) (?:as (?:is|planned|it is|they are)|the same|unchanged)\b/i.test(body.replace(/[^.!?\n]*\b(?:everything|all|anything) else\b[^.!?\n]*|[^.!?\n]*\bthe rest (?:stays|remains|as)\b[^.!?\n]*|[^.!?\n]*\botherwise (?:as|unchanged|the same)\b[^.!?\n]*/gi, ' ').replace(/\bnothing else changes\b|\bno other changes?\b/gi, ' '))
  // "ok good to know, no change for now": on an agreed deal that turns an add-on down, however friendly the opening
  if (ctx.pendingWhatIf && ctx.phase === 'agreed' && !reading.keepOriginal && /\b(?:too (?:much|expensive|steep|high)|over (?:our )?budget|not worth)\b[^.!?\n]{0,40}[.,!]?\s*(?:so )?(?:let'?s |we(?:'ll| will) )?(?:leave it|skip it|pass|forget it|never ?mind)\b|^\W*(?:ok(?:ay)?,? )?(?:let'?s |we(?:'ll| will) )?(?:leave it|skip it|never ?mind|forget it)\b(?! (?:with|to)\b)|^\W*(?:ok(?:ay)?|fine|alright|understood|got it|thanks|no worries)?[,. ]*(?:then )?(?:let'?s |we(?:'ll| will| can) |they(?:'ll| will) |please )?(?:skip|drop|forget|leave(?: out| off)?|pass on|scrap|do without|go without) (?:the |that |this )?(?:exclusivity|usage(?: rights)?|spark(?: ads?)?|whitelisting|rights|add-?on|extra|change|idea)\b(?! (?:and|but) (?:add|include))|\b(?:they|we|client|the client) (?:don'?t|do not|doesn'?t|does not|won'?t) (?:want|need) (?:to pay for )?(?:it|that|the (?:exclusivity|usage(?: rights)?|spark(?: ads?)?|extra|add-?on))\b(?: after all| anymore)?\s*[.!]?\s*$/i.test(body)) reading.keepOriginal = true
  if (ctx.phase === 'agreed' && reading.signals.includes('content_approved') && /\b(?:is|are|went|gone|now|already) (?:live|up|posted|out)\b/i.test(body) && !/\bapprov\w*|\bsign(?:ed)? off\b|\bgood to (?:go|post)\b|\bgo ahead\b|\bpost (?:it|them|away)\b/i.test(body)) reading.signals = reading.signals.filter(x => x !== 'content_approved')
  if (ctx.pendingWhatIf && ctx.phase === 'agreed' && !reading.keepOriginal && reading.signals.includes('content_approved')
    && body.length < 160 && !/\b(?:videos?|drafts?|cuts?|content|clips?|edits?|post(?:ing|ed)?|live)\b/i.test(body)
    && /\b(?:go ahead|proceed|yes|do it|let'?s do|add (?:it|that|them|the|those)|book it|confirm)\b/i.test(body)) {
    reading.signals = reading.signals.filter(x => x !== 'content_approved')
    reading.affirms = true
  }
  if (reading.keepOriginal && ctx.phase === 'agreed') { reading.acceptedOption = null; reading.affirms = false; if (reading.intent === 'accept') reading.intent = 'other' }
  reading.goodNews = body.length < 600 && !/[?]/.test(body) && !reading.questions.length
    && /\b(?:doing|performing|performed|did|going|went|landed|converting) (?:really |so |super |very |incredibly |extremely )?(?:great|well|amazing|amazingly|brilliantly|fantastic|nicely)\b|\bwent viral\b|\b\d[\d,.]*\s?(?:k|m|million|thousand)?\+? (?:views|likes|orders|sales|clicks)\b|\b(?:team|client|founder|boss|everyone|we|i) (?:all |really |absolutely )?(?:loves?|loved|(?:is|are|am|was|were) (?:thrilled|delighted|so happy|very happy|really happy|over the moon))\b|\bsold out\b|\bsales (?:are|were|have been) (?:up|great|strong)\b|\bbest[- ]performing\b|\bgreat (?:results|numbers|response|feedback)\b/i.test(body)
    && !/\b(?:but|however|unfortunately|although|problem|issue|refund|disappoint\w*|not (?:great|well|good)|under-?perform\w*|concern\w*|please|can you|could you|need)\b/i.test(body)
  {
    const m = /(?:^|[.!?,;\n]\s*)(?:(?:ok|okay|k|fine|sure|yes|yeah|yep|alright|well)[,.]?\s+)?(\d{1,3})\s?(days?|weeks?|months?)\s+(?:is|are|works?|would (?:be|work)|will (?:do|work)|sounds?|should (?:be|work))\s+(?:fine|ok|okay|good|great|enough|plenty|perfect|alright|for us)\b/.exec(lower)
    const sentence = m ? lower.slice(lower.lastIndexOf('.', m.index + 1) + 1, m.index + m[0].length) : ''
    if (m && ctx.phase !== 'agreed' && !/usage|exclusiv|\bads?\b|spark|rights|licen|whitelist|\bnet\b|pay|turn ?around|deliver|post|ship|draft|revis/.test(sentence))
      reading.bareDuration = spanDays(Number(m[1]), m[2]!)
    // "Fine, 60 days then at your price", "let's stick with 60 days": back to a length, with no term named
    const back = /(?:^|[.!?,;\n]\s*)(?:(?:ok|okay|k|fine|sure|yes|yeah|yep|alright|well)[,.]?\s+)?(?:(?:let'?s |we(?:'ll| will| can)? |i(?:'ll| will| can)? )?(?:stick (?:with|to)|keep(?: it)?(?: at| to)?|go (?:back to|with)|stay (?:at|with)|settle (?:on|for)|leave it at)\s+)?(\d{1,3})\s?(days?|weeks?|months?)\s*(?:then|it is|after all|instead|is fine then)?\b/.exec(lower)
    if (!reading.bareDuration && back && ctx.phase !== 'agreed' && /\bthen\b|\bit is\b|\bafter all\b|\bstick (?:with|to)\b|\bkeep(?: it)?(?: at| to)?\b|\bgo back to\b|\bstay (?:at|with)\b|\bsettle (?:on|for)\b|\bleave it at\b/.test(back[0])
      && Object.keys(reading.terms).every(k => k === 'totalFee') && !/usage|exclusiv|\bads?\b|spark|rights|licen|whitelist|\bnet\b|pay|turn ?around|deliver|post|ship|draft|revis/.test(lower.slice(lower.lastIndexOf('.', back.index + 1) + 1, back.index + back[0].length)))
      reading.bareDuration = spanDays(Number(back[1]), back[2]!)
  }
  // "would you do a video for free product? we don't have much budget": product in place of a fee
  // ("we don't have a set budget yet" is a brand that has not decided, not one without money)
  if (!reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && ctx.phase !== 'agreed'
    && !/\b(?:set|fixed|firm|final|defined|exact|specific|approved|confirmed) budget\b|\bbudget (?:yet|set|in mind|figure|number)\b/.test(lower)
    && /\b(?:for|in exchange for|in return for) (?:a |some |the |our )?(?:free |gifted |complimentary )(?:products?|samples?|bars|box|stuff|goodies|merch)|product[- ]only|gifted (?:collab\w*|campaign|partnership|basis)|\b(?:no|zero|don'?t have (?:a|any|much)|do not have (?:a|any|much)|without (?:a|any)) (?:\w+ )?budget\b|\bunpaid\b|\bcan(?:'t|not) pay\b/.test(lower)) reading.productOnly = true
  // "would u be down to try some and post about it? we can send a box": product offered, no money named anywhere
  if (!reading.productOnly && ctx.phase !== 'agreed' && !ctx.lastProposal?.length && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax
    && !/[$€£]\s?\d|\b(?:budget|paid|pay|fee|rates?|compensat\w+|commission|price|charge|cost|quote)\b/i.test(body)
    && /\b(?:send|ship|mail|gift)(?:ing)? (?:you|u|her|maya|over) (?:a |an |some |our |the |one of our )?(?:\w+ ){0,2}(?:box|bottles?|jars?|samples?|products?|packs?|package|bundle|set|kit|goodies|stuff)\b|\bcan send (?:a |some |our )?(?:\w+ ){0,2}(?:box|bottles?|jars?|samples?|products?|package|bundle|kit)\b|\btry (?:some|it|them|our \w+)(?: out)? and (?:post|share|make|film|review|tell)\b/i.test(body)) {
    reading.productOnly = true
    reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos')
  }
  reading.proposes = /\b(?:we(?:'d| would| can| could|'re| are)? (?:like|love|want|offer|offering|pay|paying|do|thinking|planning|looking)|budget|offer(?:ing)?|propos\w+|quote|how much|what would|rate for|price for|book(?:ing)?|interested in|looking (?:for|to)|another|next (?:quarter|month|campaign|launch|season|year)|again|deliverables?|the ask is|compensation|the fee (?:would be|is)|we(?:'d| would) need|(?:i'?m|i am|this is) \w+ (?:from|at|with) \w+[^.\n]{0,40}\bwe (?:make|sell))\b/i.test(body)
  // "So now 30 days of usage makes it $100 cheaper??" complains about our price; it asks for nothing
  for (const k of ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const) {
    const ev = reading.terms[k]?.evidence.trim() ?? ''
    if (/\?\s*$/.test(ev) && /\b(?:cheaper|more expensive|pricier|costs? (?:less|more)|makes it \$?\d)\b/i.test(ev)) delete reading.terms[k]
  }
  // "I'll take that to Bram in the new year and we'll see. Not committing to anything today.": figures recapped, nothing offered
  if (ctx.phase !== 'agreed' && /\bnot committing\b|\bnot (?:deciding|agreeing to|confirming|signing off on) anything\b|\bno commitment (?:yet|today|for now)\b|\bi(?:'ll| will) take (?:that|this|it|these) to \w+\b[^.!?\n]{0,50}\b(?:we(?:'ll| will) see|new year|next (?:week|month|quarter|year))\b/i.test(body)) {
    reading.terms = {}
    reading.unresolved = []
    reading.feePerVideo = null
    reading.acceptedOption = null
    reading.affirms = false
    reading.intent = reading.questions.length ? 'question' : 'other'
    if (!reading.signals.includes('stall')) reading.signals.push('stall')
  }
  if ((ctx.complete || ctx.phase === 'agreed') && !reading.newWork) {
    const ext: { usageRightsDays?: number, sparkAdsDays?: number } = {}
    for (const m of body.matchAll(/\b(?:extend\w*|keep (?:running|using|boosting)|continue (?:running|using|boosting)|carry on (?:running|using)|boost(?:ing)?|whitelist(?:ing)?|run(?:ning)? (?:it|them|the ads?|ads)|promot(?:e|ing))\b([^.?!\n]{0,80}?)\b(?:by (?:another |an extra |a further )?(\d{1,3}|an?|one|two|three|four|five|six|nine|twelve) (days?|weeks?|months?)|(?:for )?(?:another|an extra|a further) (\d{1,3}|one|two|three|four|five|six|nine|twelve)? ?(?:more )?(days?|weeks?|months?)|(?:for|by) (\d{1,3}|one|two|three|four|five|six|nine|twelve) more (days?|weeks?|months?))\b/gi)) {
      const what = (m[1]!.toLowerCase().trim() || body.slice(Math.max(0, m.index! - 0), m.index! + m[0].length + 40).toLowerCase())
      const raw = (m[2] ?? m[4] ?? m[6] ?? 'one').toLowerCase()
      const unit = (m[3] ?? m[5] ?? m[7])!.toLowerCase()
      const EXT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, nine: 9, twelve: 12 }
      const n = (EXT_WORDS[raw] ?? Number(raw)) * (unit.startsWith('month') ? 30 : unit.startsWith('week') ? 7 : 1)
      if (!Number.isFinite(n) || n <= 0 || n > 365) continue
      if (/spark|whitelist|\bads?\b/.test(what) || /^(?:boost|whitelist|promot|run|keep boosting|continue boosting)/i.test(m[0])) ext.sparkAdsDays = n
      else if (/usage|rights|licen[cs]e/.test(what) || (/^(?:keep|continue|carry on)/i.test(m[0]) && /videos?|content|clips?|footage|\bit\b|\bthem\b/.test(what))) ext.usageRightsDays = n
    }
    if (Object.keys(ext).length && !/\b(?:new|more|another|additional) (?:\w+ )?videos?\b/i.test(body.replace(/\bno new videos?\b/gi, ' '))) {
      reading.extendsBy = ext
      reading.extendsAsks = /\bwhat would\b|\bhow much\b|\bcost\s*\?|\bprice\s*\?|\bwhat'?s the (?:extra |added |additional )?(?:cost|price)\b|\bwhat (?:does|will|is)\b[^.?!\n]{0,40}\bcost\b|\bprice (?:for|of|to)\b|\bwhat-?ifs?\b/i.test(body) && !/\bplease (?:extend|go ahead)\b|\bwe(?:'d| would) like to extend\b|\b(?:want|need) to extend\b|\bgo ahead (?:and|with)\b/i.test(body)
      if (reading.extendsAsks) reading.signals = reading.signals.filter(x => x !== 'change_terms')
      else if (ctx.phase === 'agreed' && !reading.signals.includes('change_terms') && !/\?/.test(body)) { reading.signals.push('change_terms'); reading.contested = reading.contested.filter(k => k !== 'change_terms') }
    }
  }
  // "Boots ship Monday, size 9 right?": a detail only the creator can confirm, asked in passing
  {
    const m = /[^.!?\n]*\b(?:sizes?|colou?rs?|shade|flavou?r|scent)\b[^.!?\n]{0,40}\b(?:right|correct|yes|ok(?:ay)?)\s*\?/i.exec(body)
    if (m && ctx.phase === 'agreed' && !reading.questions.some(q => q.text.includes(m[0].trim()) || m[0].includes(q.text))) reading.questions.push({ text: m[0].trim(), category: 'shipping' })
  }
  reading.gratitude = body.length < 500 && /\b(?:thank you|thanks|pleasure|appreciate|grateful)\b/i.test(body) && !/[?]/.test(body) && !/\d/.test(body) && !reading.questions.length && Object.keys(reading.terms).length === 0
  // a payment reported on an agreed deal is money sent, not a new price
  if (ctx.phase === 'agreed' && reading.signals.includes('payment_sent') && !reading.signals.includes('change_terms') && (reading.paidAmount !== null || reading.ledger.total !== null || reading.paidInFull)) {
    delete reading.terms.totalFee
    reading.feePerVideo = null
    reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
  }
  // "total fee 1000 instead of 1100" on an agreed deal asks for a change, whatever else the message says
  if (ctx.phase === 'agreed' && ctx.agreedFee !== undefined && reading.terms.totalFee && reading.terms.totalFee.value !== ctx.agreedFee && /\binstead of\b|\brather than\b|\b(?:reduce|lower|drop|cut|knock|discount)\b/i.test(body) && !reading.signals.includes('payment_sent') && !reading.signals.includes('change_terms')) { reading.signals.push('change_terms'); reading.contested = reading.contested.filter(k => k !== 'change_terms') }
  // questions about the invoice, receipt, tax or bank fees change nothing, whatever a second reader suspects
  if (ctx.phase === 'agreed' && reading.contested.includes('change_terms') && /\b(?:invoice|receipt|vat|tva|tax|bank|swift|transfer|purchase order|po\b)/i.test(body) && /\?/.test(body)
    && !/\b(?:chang\w+|increas\w+|reduc\w+|lower\w*|add(?:ing|ed)?|remov\w+|extend\w*|switch\w*|swap\w*|cancel\w*|drop\w*|fewer|shorter|longer|more (?:videos?|days|time)|less|renegotiat\w+|new (?:price|terms|fee))\b/i.test(body)) reading.contested = reading.contested.filter(k => k !== 'change_terms')
  // "please treat this as us asking you to change it": said outright, so there is nothing to doubt
  if (ctx.phase === 'agreed') {
    // "we'd like 210 days instead of 180": the term is the one last named before it
    if (!reading.terms.usageRightsDays && !reading.terms.sparkAdsDays && !reading.terms.exclusivityDays) {
      const m = /\b(\d{2,3}) days (?:instead of|rather than) (?:the )?(\d{2,3})\b/i.exec(body)
      if (m && m[1] !== m[2]) {
        const before = body.slice(0, m.index).toLowerCase()
        const at = ([['usageRightsDays', /usage|licen[cs]/g], ['sparkAdsDays', /spark|whitelist|\bads\b/g], ['exclusivityDays', /exclusiv/g]] as const).map(([k, re]) => [k, Math.max(-1, ...[...before.matchAll(re)].map(x => x.index))] as const).sort((a, b) => b[1] - a[1])
        if (at[0]![1] >= 0 && at[1]![1] < 0) {
          reading.terms[at[0]![0]] = { value: Number(m[1]), evidence: m[0], basis: 'explicit' }
          if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms')
          reading.contested = reading.contested.filter(k => k !== 'change_terms')
        }
      }
    }
    if ((reading.terms.usageRightsDays || reading.terms.sparkAdsDays || reading.terms.exclusivityDays || reading.terms.videos) && /\bfrom \d{1,3} (?:days?|videos?) to \d{1,3}\b|\b(?:that is|that's) the only change\b|\bone (?:small |minor )?change to what we agreed\b/i.test(body) && !reading.signals.includes('change_terms')) { reading.signals.push('change_terms'); reading.contested = reading.contested.filter(k => k !== 'change_terms') }
  }
  if (ctx.phase === 'agreed' && /\b(?:asking|ask) you to (?:change|amend|update|extend)\b|\bplease (?:change|amend|update|extend) (?:it|the (?:terms|agreement|contract|deal))\b/i.test(body)) { reading.contested = reading.contested.filter(k => k !== 'change_terms'); if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms') }
  if (ctx.phase === 'agreed' && !!reading.terms.totalFee && !!ctx.lastProposal?.some(p => p.fee === reading.terms.totalFee!.value) && /\b(?:we|i) accept\b|\bconfirmed\b|\baccepted\b|\bwe said yes\b/i.test(body)) reading.contested = reading.contested.filter(k => k !== 'change_terms')
  // "A: 2 videos with 60 days usage rights. B: 3 videos with 30 days usage and 30 days exclusivity": each is read on its own
  // "rates for: (a) 1 video, (b) 3 videos, (c) 3 videos + 60 days usage?": the same list written on one line
  const inlineMarks = [...raw.matchAll(/(?:^|[\s,;:])\(([a-dA-D])\)\s+(?=\S)/g)]
  const listedRaw = inlineMarks.length >= 2
    ? raw.replace(/[,;]?\s*(?:and\s+|or\s+)?\(([a-dA-D])\)\s+(?=\S)/g, (_m, l: string) => `\n${l.toUpperCase()}: `).split('\n').map((ln, i) => i === 0 ? ln : ln.replace(/(?:[?!]|\.(?=\s|$)).*$/, '').replace(/[,;]\s*$/, '')).join('\n')
    : raw
  if (ctx.phase !== 'agreed' && !reading.budgetMax && (/\b(?:quote|price|pricing|cost|compare|packages?|options?|how much|ways we could|which (?:one )?(?:works|would work|is best))\b|=\s*\?/i.test(raw) || (inlineMarks.length >= 2 && /\brates?\b|\bcharge\b|\bfees?\b/i.test(raw)))) {
    // a line may end in its price or in a blank to fill ("= $1,400", "= ?"), and may build on an earlier one ("B: A + Spark Ads for 30 days")
    const lines = [...listedRaw.matchAll(/^[ \t]*(?:(?:package|option|bundle|scenario)[ \t]+)?([A-D]|[1-4])[ \t]*[:.)\-][ \t]*(.{8,240})$/gmi)]
      .map(m => ({ label: m[1]!.toUpperCase(), text: m[2]!.replace(/\s*(?:=|:|-|–)\s*(?:\?+|tbc|tbd|[$€£]\s?[\d,.]+k?)\s*$/i, '').replace(/(?<=\b(?:videos?|vids?|reels?|tiktoks?|posts?))\s+(?:for\s+)?(?:\d(?:\.\d)?k|\d{3,5}|\d{1,2},\d{3}|(?:\w+ )?hundred)(?:\s+(?:flat|total|all[- ]in))?\s*$/i, '').trim() }))
      // "actually scrap c": an option the brand withdrew in the same email
      .filter(m => !new RegExp('\\b(?:scrap|forget|ignore|drop|skip|strike|never ?mind)\\s+(?:option\\s+)?' + m.label + '\\b', 'i').test(raw))
    const builds = (t: string) => /^([A-D])\s*(?:\+|plus|and|with)\s+/i.exec(t)
    const segs = lines.filter(m => (/\b(?:videos?|vids?|reels?|tiktoks?|posts?)\b/i.test(m.text) || !!builds(m.text)) && !/\?|\$|€|£/.test(m.text))
    const use = segs.filter(m => /[A-D]/.test(m.label)).length >= 2 ? segs.filter(m => /[A-D]/.test(m.label)) : []
    if (use.length >= 2 && use.length <= 4 && new Set(use.map(m => m.label)).size === use.length) {
      const byLabel = new Map<string, Partial<Record<TermKey, number>>>()
      const packs = use.map(m => {
        const on = builds(m.text)
        const base = on ? byLabel.get(on[1]!.toUpperCase()) : undefined
        if (on && !base) return null
        const r = readWithRules(on ? m.text.slice(on[0].length) : m.text, { ...ctx, lastProposal: null, knownVideos: null })
        const p: Partial<Record<TermKey, number>> = { ...(base ?? {}) }
        for (const k of ['videos', 'liveStreams', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const) if (r.terms[k]) p[k] = r.terms[k]!.value
        if (r.unresolved.some(u => ['videos', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'liveStreams'].includes(u.key))) return null
        byLabel.set(m.label, p)
        return p
      })
      if (packs.every(p => p && p.videos !== undefined)) {
        reading.packages = packs as Partial<Record<TermKey, number>>[]
        const keys = ['videos', 'liveStreams', 'usageRightsDays', 'sparkAdsDays', 'exclusivityDays']
        reading.unresolved = reading.unresolved.filter(u => !keys.includes(u.key))
        for (const k of [...keys, 'totalFee']) delete (reading.terms as Record<string, unknown>)[k]
        reading.feePerVideo = null
        if (reading.intent === 'other' || reading.intent === 'question') reading.intent = ctx.lastProposal ? 'counter' : 'offer'
      }
    }
  }
  // "what are your rates for 1 and 3 videos?": two sizes asked about, each priced
  if (ctx.phase !== 'agreed' && !reading.packages && !reading.budgetMax && !reading.terms.totalFee && !reading.feePerVideo) {
    const W: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
    const two = /\b(?:rates?|prices?|pricing|quotes?|costs?|charge|fees?|how much)\b[^.?!\n]{0,30}\bfor (?:both )?(?:a |an )?(\d|one|two|three|four|five|six)(?: (?:videos?|vids?|tiktoks?|posts?))?(?: and (?:for )?| or (?:for )?| vs\.? | versus )(\d|one|two|three|four|five|six) (?:videos?|vids?|tiktoks?|posts?)\b/i.exec(body)
    const a = two ? W[two[1]!.toLowerCase()] ?? +two[1]! : 0, b = two ? W[two[2]!.toLowerCase()] ?? +two[2]! : 0
    if (two && a > 0 && b > 0 && a !== b) {
      reading.packages = [{ videos: a }, { videos: b }]
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'videos')
      delete reading.terms.videos
      if (reading.intent === 'other' || reading.intent === 'question') reading.intent = ctx.lastProposal ? 'counter' : 'offer'
    }
  }
  // "$625? That's ridiculous. Another creator will do it for $200 and I'm about ready to go with him": not a yes
  if (reading.intent === 'accept' || reading.acceptedOption || reading.affirms) {
    const elsewhere = /\bgo(?:ing)? with (?:him|her|them|the other|that (?:guy|other|creator|one)|someone else|somebody else)\b|\b(?:another|other|different) (?:creator|influencer|guy|person)\b[^.!?\n]{0,80}\b(?:go(?:ing)? with|ready to go)\b/i.test(body)
    const scorn = /\b(?:ridiculous|insane|absurd|outrageous|a joke|you(?:'re| are) joking|no way|rip-?off|way too (?:much|high|steep)|daylight robbery|laughable)\b/i.test(body)
    const plainYes = /(?:^|[.!?\n]\s*)(?:ok(?:ay)?[,. ]+)?(?:yes|deal|agreed|fine|done|we accept|i accept|let'?s do it|you(?:'ve| have) got a deal)\b/i.test(body.replace(/[^.!?\n]*\b(?:ridiculous|insane|absurd|outrageous|joke|joking|no way|rip-?off)\b[^.!?\n]*[.!?\n]?/gi, ' '))
    if (elsewhere || (scorn && !plainYes)) {
      reading.acceptedOption = null
      reading.affirms = false
      const f = reading.terms.totalFee
      if (f && ctx.lastProposal?.some(p => p.fee === f.value) && /\?/.test(f.evidence)) delete reading.terms.totalFee
      reading.intent = Object.keys(reading.terms).length || reading.feePerVideo || reading.budgetMax ? 'counter' : reading.questions.length ? 'question' : 'other'
    }
  }
  {
    // "ugh might have to cancel, cash is tight" is a worry; "we are NOT cancelling" takes one back
    const hedged = /\b(?:might|may|could|probably|maybe|thinking (?:of|about)|considering|not sure (?:if|whether) (?:we|i)(?:'ll| will)?|tempted to)\b[^.!?\n]{0,25}\bcancel/i.test(body) && !/\b(?:we are|we're|i am|i'm|have decided to|going to|gonna|please) cancel/i.test(body)
    const retract = ctx.phase === 'agreed' && /\bnot cancel+(?:ing|ed)\b|\b(?:didn'?t|did not|never|haven'?t|have not) cancel|\bi said might\b|\b(?:the )?deal is (?:still )?on\b|\bnvm\b(?=[^.!?\n]{0,40}\b(?:cancel|deal)\b)|\bnever ?mind\b[^.!?\n]{0,40}\b(?:cancel|good|on)\b|\bkeep going\b|\bwe(?:'re| are| r) (?:still |all )?good\b|\bstill (?:want|keen|happy) to (?:go ahead|do (?:it|this)|proceed|continue)\b|\b(?:deal|campaign|collab|it|we(?:'re| are)?|everything)(?:'s| is| are)? back on\b(?! (?:this|it|the thread|email))|\bignore (?:that|my last)\b|\bpick (?:this|it|things|the (?:deal|campaign|collab\w*)) back up\b|\b(?:freeze|hold|pause)\b[^.!?\n]{0,20}\b(?:is|was|has been|got) lifted\b|\bun-?cancel|\breinstate|\b(?:resume|revive|restart)\b[^.!?\n]{0,30}\b(?:deal|campaign|collab\w*|this|it|where we left)\b|\b(?:go ahead|proceed|continue|do (?:this|it))\b[^.!?\n]{0,15}\bafter all\b|\bbudget\b[^.!?\n]{0,30}\b(?:is back|came back|was approved after all|has been reinstated)\b/i.test(body)
    // "deal's off... kidding lol" is a joke, not a cancellation
    const joke = /\b(?:kidding|jk|joking|just messing|only messing|that was a joke)\b/i.test(body) && /\b(?:deal(?:'s| is) off|cancel\w*|we(?:'re| are) out|pulling out|calling it off)\b/i.test(body)
    if (joke) {
      reading.signals = reading.signals.filter(s => s !== 'cancel' && s !== 'hostile')
      reading.contested = reading.contested.filter(s => s !== 'cancel')
      if (reading.intent === 'reject') reading.intent = Object.keys(reading.terms).length ? 'counter' : 'other'
    }
    if (hedged || retract) {
      reading.signals = reading.signals.filter(s => s !== 'cancel')
      reading.contested = reading.contested.filter(s => s !== 'cancel')
      if (reading.intent === 'reject') reading.intent = 'other'
      if (hedged && !retract) reading.mayCancel = true
      if (retract) { reading.retractsCancel = true; reading.affirms = false; reading.acceptedOption = null; if (reading.intent === 'accept') reading.intent = 'other' }
    }
    // an address sent on its own when the signer's email is wanted: "bex@crunchwellsnacks.com. same for invoices"
    const lead = /^\s*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\s*(?:[.,\n]|$)/.exec(body)
    if (ctx.phase === 'agreed' && lead && !reading.provides.signerEmail && !reading.provides.billingEmail) {
      reading.provides.signerEmail = lead[1]!
      if (/\bsame (?:one |address |email )?for (?:the )?(?:invoices?|billing|bills)\b/i.test(body)) reading.provides.billingEmail = lead[1]!
    }
  }
  if (ctx.phase === 'agreed') {
    // "the campaign is on hold for a week. To be clear: on hold, NOT cancelled"
    if (/\bon hold\b[^.!?\n]{0,40}\bnot cancel+ed\b|\bnot cancel+ed\b[^.!?\n]{0,40}\b(?:on hold|paused|delayed|postponed)\b|\b(?:campaign|project|launch|everything|this|things) (?:is|are|has been|will be) (?:on hold|paused|postponed|delayed|pushed back)\b[^.!?\n]{0,30}\b(?:for|by|until|till) (?:a|an|one|two|three|\d+|next|the|we|i|stock|further|now)\b/i.test(body) && !/\b(?:cancel+ing|we(?:'re| are) cancel+ing|have to cancel|need to cancel|call(?:ing)? it off)\b/i.test(body)) {
      reading.onHold = true
      reading.questions = reading.questions.map(q => q.category === 'availability' ? { ...q, category: 'other' as const } : q)
      reading.signals = reading.signals.filter(s => s !== 'cancel' && s !== 'stall')
      reading.contested = reading.contested.filter(s => s !== 'cancel')
      if (reading.intent === 'reject') reading.intent = 'other'
    }
    // "Can we change the balance to net 45?" on an agreed deal asks for a change, and gets an answer
    if (!reading.signals.includes('change_terms') && !reading.keepOriginal && Object.keys(reading.terms).length
      && /\b(?:can|could|may|might) (?:we|you|i)\b[^.!?\n]{0,20}\b(?:change|move|switch|push|amend|update|adjust|make)\b[^.!?\n]{0,60}\bto\b|\b(?:like|want|need|asked(?: \w+){0,4}) to (?:change|move|switch|amend)\b[^.!?\n]{0,60}\bto\b|\byes or no on\b|\bany (?:word|news|update|answer) on\b/i.test(body)) {
      reading.signals.push('change_terms')
      reading.contested = reading.contested.filter(s => s !== 'change_terms')
      reading.questions = reading.questions.filter(q => !/\b(?:change|move|switch|push|amend|update|adjust|make)\b[^?]{0,60}\bto\b/i.test(q.text))
    }
    // a brief set out as a document: labelled sections, do's and don'ts
    const heads = (raw.match(/(?:^|\n)\s*(?:CAMPAIGN|DELIVERABLES|DO|DON'?T|DONT|DOS|DON'?TS|APPROVALS?|HASHTAGS?|KEY MESSAGES?|TALKING POINTS|MUST[- ]HAVES?|CTA|TONE|BRIEF)\s*:/gi) ?? []).length
    if ((heads >= 2 || /\bbrief for\b[^.\n]{0,80}\b(?:below|attached|follows)\b/i.test(raw)) && !reading.signals.includes('cancel')) {
      if (!reading.signals.includes('brief_sent')) reading.signals.push('brief_sent')
      reading.signals = reading.signals.filter(s => s !== 'change_terms' && s !== 'revision_request')
      reading.contested = reading.contested.filter(s => s !== 'change_terms' && s !== 'cancel')
      reading.terms = {}
      reading.unresolved = []
      reading.feePerVideo = null
      if (reading.intent === 'reject' || reading.intent === 'counter') reading.intent = reading.questions.length ? 'question' : 'other'
    }
    // "where the deposit invoice is being sent" asks about an invoice; nothing has been paid
    if (reading.signals.includes('payment_sent') && /\binvoice (?:is|was|will be|should be) (?:being )?sent\b|\bwhere\b[^.!?\n]{0,40}\binvoice\b/i.test(body)
      && !readSignals(body.replace(/[^.!?\n]*\binvoice (?:is|was|will be|should be) (?:being )?sent\b[^.!?\n]*|[^.!?\n]*\bwhere\b[^.!?\n]{0,40}\binvoice\b[^.!?\n]*/gi, ' '), unquoted, 'agreed', true).signals.includes('payment_sent')) {
      reading.signals = reading.signals.filter(s => s !== 'payment_sent')
      reading.partialPayment = false
    }
  }
  if (ctx.phase === 'agreed') {
    const has = (k: string) => (reading.signals as string[]).includes(k)
    // "Revision request: please shorten the draft", "cut it down to 30-40 seconds and lose the intro", "I want a second revision: add ..."
    if (!has('revision_request') && /(?<!\bnot a )\brevision request\b|\b(?:cut|trim|get) it (?:down )?to (?:\d|under|about|around)|\bmake it shorter\b|\bshorten (?:it|the (?:draft|video|clip|cut))\b|\btoo long\b[^\n]{0,160}\b(?:cut|trim|shorten|lose|drop)\b|\b(?:lose|drop|remove|cut) the (?:\w+ )?(?:intro|opening|ending|outro|part|bit|section)\b|\bi (?:want|need|would like) (?:a|one|my|another|a second|one more) (?:\w+ )?revision\b|\basking for a revision\b/i.test(body) && !/\b(?:no|without|didn't need|did not need|zero|single) (?:a |any |single )?revisions?\b/i.test(body)) {
      reading.signals = [...reading.signals.filter(s => s !== 'content_approved' && s !== 'change_terms'), 'revision_request']
    }
    if (has('revision_request') && /\b(?:third|second|2nd|3rd|fourth) time\b|\bas i (?:said|wrote|asked)\b|\bare you (?:even )?reading\b|\bi(?:'m| am) asking for a revision\b|\bnot renegotiating\b|\bi (?:already|just) (?:asked|told|said)\b|\bstill waiting (?:for|on) (?:the|that|my) (?:revision|change|edit|fix)\b/i.test(body) && !/\b(?:second|another|one more|new|2nd|further|additional) (?:revision|round|change|edit)\b/i.test(body)) reading.repeatsRevision = true
    // "Brief, keep it simple: show ...", "That WAS the brief", "the brief has been sent"
    if (!has('brief_sent') && /(?:^|\n)\s*(?:the |our |creative )?brief\b[^:\n]{0,30}:\s*\S|\b(?:that|this) (?:was|is) the brief\b|\bthe brief has been sent\b|\bbrief is (?:attached|below|above|in (?:my|the) (?:last|previous|earlier) (?:email|message))\b|\b(?:attached|attaching|enclosed|here is|here's|please find) (?:is )?(?:the |our |a )?(?:creative |campaign |short )?brief\b|\btreat (?:that|this|it|the above|the below) as the brief\b|\bbrief\b[^.!?\n]{0,40}\b(?:it )?was in my (?:last|previous|earlier) (?:email|message|note)\b/i.test(raw)) reading.signals.push('brief_sent')
    // "add '$39 at edgecrafttools.com' as on-screen text": a price that belongs to the content is not a fee
    const f = reading.terms.totalFee
    if (f && ctx.agreedFee !== undefined && f.value < ctx.agreedFee * 0.5 && !/\b(?:fee|total|price for|rate|budget|we(?:'ll| will| can)? pay|offer|discount|instead of|per video|for (?:the|all|both|each) (?:video|videos|extension|add-?on|usage|spark|exclusivity)|extra|on top|more for)\b/i.test(f.evidence)) {
      delete reading.terms.totalFee
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
      if (!Object.keys(reading.terms).length && !/\b(?:terms|agreement|contract|deal|scope|deliverables)\b/i.test(body)) reading.signals = reading.signals.filter(s => s !== 'change_terms')
    }
    // a revision to a draft is about the content: "30-40 seconds" and "my one included revision" are not terms
    if (reading.signals.includes('revision_request') && !reading.signals.includes('change_terms')) { delete reading.terms.revisions; delete reading.terms.turnaroundDays }
    // "no extension; the deal stays exactly as agreed": a no to the add-on, whatever figures it repeats
    if (reading.keepOriginal) {
      reading.terms = {}
      reading.feePerVideo = null
      reading.unresolved = []
      reading.signals = reading.signals.filter(s => s !== 'change_terms')
    }
  }
  // "I can offer $300 for the extra 30 days, a new total of $2,950": a price for the add-on already on the table.
  // The "30 days" is the extension, not a new length, so the length we quoted stays.
  if (ctx.phase === 'agreed' && ctx.lastProposal && reading.terms.totalFee) {
    for (const k of ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const) {
      const f = reading.terms[k]
      if (f && /\b(?:extra|additional|another|further|more)\s+\d+\s*(?:days?|d)\b|\b\d+\s*(?:more|extra|additional) days\b|\bextension\b/i.test(f.evidence)) delete reading.terms[k]
    }
  }
  { const vq0 = reading.unresolved.find(u => u.key === 'videos' && u.candidates.length === 2 && u.candidates.includes(1)); if (vq0 && /\bone of (?:them|those|the (?:videos|two|three|four))\b/i.test(body) && !/\b(?:1|one) (?:video|vid)\b/i.test(body)) { const n = vq0.candidates.find(c => c !== 1)!; reading.unresolved = reading.unresolved.filter(u => u !== vq0); reading.terms.videos = { value: n, evidence: body.slice(0, 80), basis: 'explicit' } } }
  // "cut it to 2 videos", "2 videos instead of 3": the number they are moving to is the one they want
  const vq = reading.unresolved.find(u => u.key === 'videos' && u.candidates.length > 1)
  if (vq) {
    const NW = '(\\d|one|two|three|four|five|six|seven|eight)'
    const m = new RegExp(`\\b(?:cut|reduce|drop|trim|scale|go|bring|change|switch)\\s+(?:it|this|that|us|things)?\\s*(?:back |down )?to\\s+${NW}\\s+(?:videos?|vids?)\\b|\\b${NW}\\s+(?:videos?|vids?) instead of\\b|\\b${NW}\\s+(?:videos?|vids?)\\.? not ${NW}\\b`, 'i').exec(body)
    const n = m ? toNum((m[1] ?? m[2] ?? m[3])!.toLowerCase()) : NaN
    if (m && vq.candidates.includes(n)) { reading.unresolved = reading.unresolved.filter(u => u !== vq); reading.terms.videos = { value: n, evidence: m[0], basis: 'explicit' } }
  }
  // "we want 2 videos... and 3 videos, what is the price? (only to know)": the count they ask about in passing is not the order
  const vh = reading.unresolved.find(u => u.key === 'videos' && u.candidates.length > 1)
  if (vh) {
    const parts = body.split(/(?<=[.!?\n])\s+/)
    const word = (n: number) => ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][n] ?? String(n)
    const firm = vh.candidates.filter(n => parts.some(p => new RegExp(`\\b(?:${n}|${word(n)})\\s+(?:\\w+\\s)?(?:videos?|vids?)\\b`, 'i').test(p) && !/\?|only to know|just to know|(?:only|just) (?:curious|asking|a question|wondering)|what if|how much|what (?:is|would be|will be) the price|what price|\bnot \d/i.test(p)))
    const asked = vh.candidates.filter(n => !firm.includes(n))
    if (firm.length === 1 && asked.length >= 1 && /only to know|just to know|(?:only|just) (?:curious|asking|a question|wondering)|don't want \d|do not want \d|was only a question|not \d\b/i.test(body)) {
      reading.unresolved = reading.unresolved.filter(u => u !== vh)
      reading.terms.videos = { value: firm[0]!, evidence: body.slice(0, 80), basis: 'explicit' }
    }
  }
  // a forward of something written to another creator was not meant for us
  if (ctx.ourNames && /forwarded message|^-{3,}\s*forwarded/im.test(raw)) {
    const to = /^\s*To:\s*(.+)$/mi.exec(raw)?.[1]
    const above = raw.split(/^-{3,}\s*forwarded|^.*forwarded message/im)[0]!.replace(/^\s*(?:fw|fwd|re)\s*:.*$/gim, '').trim()
    if (to && !ctx.ourNames.some(n => to.toLowerCase().includes(n.toLowerCase())) && above.split(/\s+/).filter(Boolean).length < 6) reading.misaddressed = true
  }
  // "can you do 10% off": a figure, worked out from the one offer on the table
  const off = /\b(\d{1,2}) ?(?:%|percent) (?:off|less|discount)\b|\b(?:discount|reduction) of (\d{1,2}) ?(?:%|percent)/i.exec(body)
  // "20% off with code MAYA20" in a brief is the audience's discount, not one on our fee
  const offSentence = off ? (body.slice(0, off.index).split(/[.!?\n]/).pop() ?? '') + off[0] + (body.slice(off.index + off[0].length).split(/[.!?\n]/)[0] ?? '') : ''
  const offForAudience = /\b(?:codes?|coupons?|promo\w*|followers?|audience|viewers?|customers?|shoppers?|checkout|site-?wide|first orders?|their orders?|key messages?|talking points?|cta|call to action|link in bio|sale|launch offer|black friday|subscribers?)\b/i.test(offSentence) || /\b(?:brief|key messages?|talking points?|messaging)\b/i.test(body.slice(0, off?.index ?? 0))
  if (off && !offForAudience && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && ctx.lastProposal?.length === 1 && ctx.phase !== 'agreed' && !/upfront|up front|in advance/i.test(off.input.slice(Math.max(0, off.index - 60), off.index + 80))) {
    const pct = +(off[1] ?? off[2])!
    if (pct > 0 && pct <= 50) reading.terms.totalFee = { value: Math.round(ctx.lastProposal[0]!.fee * (100 - pct) / 100), evidence: off[0], basis: 'inferred' }
  }
  // "we were hoping for something around 400-500": a range named while haggling is an offer at its top
  if (ctx.lastProposal?.length && ctx.phase !== 'agreed' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')) {
    const m = /\b(?:around|about|closer to|between|hoping for|thinking(?: of| about)?|budget\w*|range(?: of| is)?|something like|more like|in the|roughly|approx\w*|maybe|say)\b[^.?!\n\d]{0,25}\$?\s?(\d{3}|\d,\d{3}|\d{4,5})\s?(?:-|–|—|to|and|or)\s?\$?\s?(\d{3}|\d,\d{3}|\d{4,5})\b(?!\s*(?:%|percent|videos?|vids?|days?|weeks?|months?|years?|views|followers|units|orders|k\b|each|per|a (?:video|vid|piece)|apiece))/i.exec(body)
    if (m) {
      const lo = Number(m[1]!.replace(/,/g, '')), hi = Number(m[2]!.replace(/,/g, ''))
      const top = Math.max(...ctx.lastProposal.map(p => p.fee))
      if (lo < hi && hi <= top * 1.2 && hi >= 100 && !(lo >= 1900 && hi <= 2100)) {
        reading.terms.totalFee = { value: hi, evidence: m[0], basis: 'explicit' }
        reading.acceptedOption = null; reading.affirms = false
        reading.intent = 'counter'
      }
    }
  }
  // "B sounds good, but my boss says 950 max": a yes with a figure beside it that nothing explains. It is not a clean
  // yes; the figure is put back to the brand as a question.
  if (ctx.lastProposal?.length && ctx.phase !== 'agreed' && (reading.acceptedOption !== null || reading.affirms || reading.intent === 'accept')
    && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')) {
    const lo = Math.min(...ctx.lastProposal.map(p => p.fee)) * 0.3, hi = Math.max(...ctx.lastProposal.map(p => p.fee)) * 1.2
    const ours = new Set(ctx.lastProposal.map(p => p.fee))
    const strays: { n: number, s: Sentence }[] = []
    for (const s of sentences) {
      for (const h of all(/(?<![\w$.,\/#-])(\d{1,2},\d{3}|\d{3,5})\b(?!\s*(?:%|percent|pct|videos?|vids?|days?|weeks?|months?|years?|tiktoks?|posts?|clips?|k\b|x\b|:|\/\d|,\d|\.\d|-\s?(?:day|week|month|video|year)|(?:st|nd|rd|th)\b|am\b|pm\b|off\b|less\b|cheaper\b|more\b|extra\b|followers|views|units|orders|words|characters|seconds?|secs?|minutes?|mins?))/, s.text)) {
        const n = Number(h.m[1]!.replace(/,/g, ''))
        if (n >= lo && n <= hi && !ours.has(n) && !/\b(?:knock|take|drop|shave|cut)\s+(?:\w+\s)?$/.test(s.text.slice(0, h.s))) strays.push({ n, s })
      }
    }
    const distinct = [...new Set(strays.map(x => x.n))]
    if (distinct.length === 1 && /\band (?:we|you)(?:'ve| have|'ll have| will have)?(?: got)? (?:a|yourself a) deal\b|\b(?:deal|done|sold|agreed|yes|in) (?:at|for|if (?:it(?:'s| is)|you (?:can )?(?:do|take|accept)))\b/i.test(strays[0]!.s.text)) {
      reading.terms.totalFee = { value: distinct[0]!, evidence: strays[0]!.s.orig, basis: 'explicit' }
      reading.affirms = false
      reading.acceptedOption = null
      if (reading.intent === 'accept') reading.intent = 'counter'
    } else if (distinct.length === 1) {
      reading.unresolved.push({ key: 'totalFee', kind: 'ambiguous', candidates: [distinct[0]!], evidence: strays[0]!.s.orig, stray: true })
      reading.affirms = false
      reading.acceptedOption = null
      if (reading.intent === 'accept') reading.intent = 'counter'
    }
  }
  // "is there a discount if we pay everything upfront?" asks about a discount; it does not change the payment terms
  const up = reading.terms.upfrontPct
  if (up && /\?/.test(up.evidence) && /discount|cheaper|money off|better (?:price|rate|deal)|lower (?:price|rate|fee)/i.test(up.evidence)) delete reading.terms.upfrontPct
  if (ctx.phase !== 'agreed') {
    // "3 TikToks plus you'd attend our launch event. Budget $4,000 all in": the figure pays for more than the videos,
    // so it is not an offer for the videos alone
    // (asked as a question beside the offer, "could you also come to our launch party?", it leaves the offer alone)
    const eventSaid = body.split(/(?<=[.!?\n])\s+/).find(x => EVENT_ASK.test(x))
    if (eventSaid && !/\?\s*$/.test(eventSaid.trim()) && !/\b(?:no need to|don'?t need to|not asking you to|without (?:you )?(?:attending|having to))\b/i.test(body)) {
      delete reading.terms.totalFee
      reading.feePerVideo = null
      reading.budgetMax = null
    }
    // "we need it live by this Friday - product arrives Wednesday": two days from arrival to posting
    if (!reading.terms.turnaroundDays) {
      const arr = /\b(?:arriv\w+|deliver\w+|gets? (?:to you|there|in)|lands?|reach\w* you|(?:be )?with you)\b[^.?!\n]{0,20}?\b(?:on |by |this |next )*(mon|tues|wednes|thurs|fri|satur|sun)day\b/i.exec(body)
      const live = /\b(?:live|posted|up|published|out|online)\b[^.?!\n]{0,12}?\b(?:by|on|before)\s(?:this |next |the coming )?(mon|tues|wednes|thurs|fri|satur|sun)day\b/i.exec(body)
      if (arr && live) {
        const gap = (WEEKDAY[live[1]!.toLowerCase()]! - WEEKDAY[arr[1]!.toLowerCase()]! + 7) % 7 || 7
        reading.terms.turnaroundDays = { value: gap, evidence: live[0], basis: 'inferred' }
      }
    }
    // "how much is the rush?", "$700 + rush, what's the total?": the rush is asked for with no number of days
    if (!reading.terms.turnaroundDays && /\bhow much\b[^.?!\n]{0,20}\brush\b|\brush (?:fee|rate|price|cost|charge|option|delivery|turnaround)\b|\+ ?(?:the )?rush\b|\b(?:with|plus|and|including|add) (?:the |a )?rush\b|\bwhat(?:'s| is| would be) the rush\b|\brush it\b|\bfastest (?:you can|possible|turnaround)\b|\bas (?:fast|soon|quickly) as (?:you can|possible)\b/i.test(body) && !NO_RUSH.test(body)) reading.rushAsk = true
    // "no rush on our side, standard timing is fine"
    if (!reading.terms.turnaroundDays && NO_RUSH.test(body)) reading.noRush = true
  }
  // "100% upfront for 5% off - can you do that?": full payment is offered only in trade for a lower fee
  {
    const trade = /\b(?:upfront|up front|up-front|in advance|in full)\b[^.!?\n]{0,30}\b(?:for|in exchange for|in return for|if (?:you|we get)|and you|gets? us|with)\b[^.!?\n]{0,25}\b(?:\d{1,2} ?(?:%|percent) (?:off|less|discount)|(?:a |some )?discount|(?:a )?lower (?:price|fee|rate)|money off)|\b(?:\d{1,2} ?(?:%|percent) (?:off|less|discount)|discount)\b[^.!?\n]{0,40}\b(?:for|if|in exchange for|in return for|when)\b[^.!?\n]{0,30}\b(?:upfront|up front|up-front|in advance|in full)\b/i.exec(body)
    if (trade && ctx.phase !== 'agreed' && !reading.terms.totalFee && !reading.feePerVideo) {
      delete reading.terms.upfrontPct
      if (!reading.questions.some(q => /upfront|up front|in advance|in full/i.test(q.text) && /discount|\boff\b/i.test(q.text))) reading.questions.push({ text: 'Is there a discount for paying in full upfront?', category: 'payment' })
      if (reading.intent === 'counter' && !Object.keys(reading.terms).length) reading.intent = 'question'
    }
  }
  // "We paid $700. Wait, no, $70. Typo.": a payment report that corrects itself is not recorded, and a person checks it
  if (ctx.phase === 'agreed' && reading.category === 'deal' && !reading.signals.includes('payment_sent') && !reading.signals.includes('change_terms')
    && /\b(?:paid|sent|wired|transferred|deposit|payment)\b/i.test(body) && /\b(?:wait|oops|correction|typo|scratch that|i mean|i meant|sorry,? (?:no|i meant))\b/i.test(body)
    && new Set((body.match(/\$\s?\d[\d,]*(?:\.\d\d)?/g) ?? []).map(x => x.replace(/[^\d.]/g, ''))).size >= 2) {
    delete reading.terms.totalFee
    reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
    if (!reading.questions.length) reading.questions.push({ text: body.trim().slice(0, 200), category: 'payment' })
  }
  // "The contract has a mistake: it says 3 videos.": the creator sends the agreement, so the creator hears about it
  if (ctx.phase === 'agreed' && reading.category === 'deal' && !reading.signals.includes('change_terms')) {
    const s = body.split(/(?<=[.!?\n])\s+/).find(x => /\b(?:contract|agreement|paperwork|docusign|document)\b[^.!?\n]{0,40}\b(?:mistake|error|typo|wrong|incorrect|doesn'?t match|does not match|says|states|lists|shows|has the wrong)\b|\b(?:mistake|error|typo|wrong \w+) in the (?:contract|agreement|paperwork|document)\b/i.test(x) && x.trim().length <= 240)
    if (s && !reading.questions.some(q => q.text.includes(s.trim().slice(0, 40)))) reading.questions.push({ text: s.trim(), category: 'contract' })
  }
  // "Deposit goes out Monday": a payment promised for later is acknowledged; nothing is recorded as paid
  if (ctx.phase === 'agreed' && reading.category === 'deal' && !reading.signals.includes('payment_sent') && !reading.signals.includes('change_terms') && !reading.signals.includes('cancel')) {
    const s = body.split(/(?<=[.!?\n])\s+/).find(x => PAY_PROMISE.test(x) && !/\?/.test(x) && !/\b(?:if|once|after|when|unless|until)\b/i.test(x) && x.trim().length <= 200)
    if (s && !reading.questions.some(q => q.text.includes(s.trim()))) reading.questions.push({ text: s.trim(), category: 'payment' })
  }
  // "yes to 2 videos, no to that price", "love it, but the price is too high": the price is refused and no figure is named.
  // That is never a yes, and the reply asks what they have in mind.
  // "Could you turn it around faster? 10 days." / "We'd need a rush. One week.": the bare time after a request for speed is the posting time
  if (ctx.phase !== 'agreed' && reading.category === 'deal' && !reading.terms.turnaroundDays && !reading.terms.netDays && !reading.terms.usageRightsDays && !reading.terms.sparkAdsDays && !reading.terms.exclusivityDays
    && !reading.unresolved.some(u => /Days$/.test(u.key))) {
    const m = /\b(?:faster|quicker|sooner|rush\w*|expedit\w*|turn(?: it| this| them)? ?around|speed (?:it|this|things) up)\b[^.!?\n]{0,40}[.!?]\s+(?:say|maybe|ideally|like|around|about|within|in)?\s*(?:(\d{1,2})|(a|one|two|three))[ -]?(days?|weeks?)\b[^.!?\n]{0,25}(?:[.!?]|$)/i.exec(body)
    const all = [...body.matchAll(/\b(?:\d{1,3}|a|one|two|three)[ -]?(?:days?|weeks?|months?)\b/gi)]
    if (m && all.length === 1) {
      const n = m[1] ? Number(m[1]) : ({ a: 1, one: 1, two: 2, three: 3 } as Record<string, number>)[m[2]!.toLowerCase()]!
      const value = n * (/^week/i.test(m[3]!) ? 7 : 1)
      if (value >= 1 && value <= 60) {
        reading.terms.turnaroundDays = { value, evidence: m[0].trim().slice(0, 160), basis: 'inferred' }
        reading.questions = reading.questions.filter(q => !/\b(?:faster|quicker|sooner|rush\w*|expedit\w*|turn(?: it| this| them)? ?around|speed)\b/i.test(q.text))
        if (reading.intent === 'question' || reading.intent === 'other') reading.intent = 'counter'
      }
    }
  }
  // "Fine, go ahead." before anything is signed, shipped or briefed approves no video: there is none yet
  if (ctx.phase === 'agreed' && ctx.workStarted === false && !ctx.amending && reading.signals.includes('content_approved')
    && !/\b(?:video|draft|content|cut|edit|clip|footage|post(?:ing)?|live|publish\w*|watch\w*|approv\w*|sign(?:ed)?[- ]off)\b/i.test(body)) {
    reading.signals = reading.signals.filter(x => x !== 'content_approved')
    if (!reading.signals.length && !reading.questions.length) reading.signals.push('thanks')
  }
  // answers to a priced change. "Can we do 60 days instead?" after a price for 90 days of usage is about the usage rights;
  // "Can you post it on Friday morning?": the date is recorded and checked with the creator; the question is not a second task
  if (reading.provides.postDate) { const pd = reading.provides.postDate.toLowerCase(); reading.questions = reading.questions.filter(q => !(q.text.toLowerCase().includes(pd) && /\bpost|\blive\b|\bpublish|\bschedule/i.test(q.text) && q.text.length < 90)) }
  // "we're going to hold off on spark ads for now" drops one part: a faint cancel reading from the trained reader does not hold the message
  if (ctx.phase !== 'agreed' && reading.contested.includes('cancel') && !reading.signals.includes('cancel') && (['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'] as const).some(k => reading.terms[k]?.value === 0)
    && !/\b(?:cancel\w*|call(?:ing)? (?:it|this) off|pull(?:ing)? out|withdraw\w*|walk(?:ing)? away|not (?:going to )?(?:proceed|move forward|go ahead))\b/i.test(body)) reading.contested = reading.contested.filter(k => k !== 'cancel')
  // Our last reply offered to price a right by duration ("tell me how long you would need"): a bare "3 months" answers it.
  if (ctx.rightAsked && reading.category === 'deal') {
    const dayTerms = ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'netDays', 'turnaroundDays'] as const
    const stated = [...new Set([...[...body.matchAll(/\b(\d{1,3})[ -]?days?\b/gi)].map(m => Number(m[1])), ...[...body.matchAll(/\b(\d{1,2})[ -]?months?\b/gi)].map(m => Number(m[1]) * 30), ...(/\b(?:a|one|1) year\b/i.test(body) ? [365] : [])])]
    if (stated.length === 1 && !dayTerms.some(k => reading.terms[k]) && !reading.unresolved.some(u => (dayTerms as readonly string[]).includes(u.key))
      && !/\b(?:within|in|after|every|ago|by|net|takes?|wait(?:ed)?)\s+(?:the next )?(?:\d{1,3}[ -]?(?:days?|months?)|a year)\b/i.test(body)
      && !/\b(?:pay(?:ment)?|invoice|post(?:ed|ing)?|deliver\w*|turnaround|exclusiv\w*|ship\w*|draft)\b/i.test(body)
      && (/\bhow much\b|\bwhat (?:would|does|is)\b|\bprice\b|\bcost\b|\bquote\b|\badd\b|\bwould (?:need|want|like)\b|\b(?:need|want)\b|\blet'?s (?:do|say|go with)\b|\bplease\b|\bshould (?:do|be enough)\b/i.test(body) || body.trim().split(/\s+/).length <= 6)) {
      reading.terms[ctx.rightAsked] = { value: stated[0]!, evidence: body.trim().slice(0, 160), basis: 'inferred' }
      reading.questions = reading.questions.filter(q => !/\b(?:\d{1,3}[ -]?(?:days?|months?)|year)\b/i.test(q.text))
      if (ctx.phase === 'agreed') { if (!reading.signals.includes('change_terms')) reading.signals.push('change_terms') }
      else if (reading.intent === 'other' || reading.intent === 'question' || reading.intent === 'inquiry') reading.intent = 'counter'
    }
  }
  // "no problem, go ahead" is a yes to the change, not an approval of a video nobody mentioned.
  if (ctx.amending && reading.category === 'deal') {
    const dayTerms = ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'netDays', 'turnaroundDays'] as const
    const days = [...body.matchAll(/\b(\d{1,3})[ -]?days?\b/gi)].map(m => Number(m[1]))
    const months = [...body.matchAll(/\b(\d{1,2})[ -]?months?\b/gi)].map(m => Number(m[1]) * 30)
    const stated = [...new Set([...days, ...months])]
    if (ctx.amendDaysKey && !dayTerms.some(k => reading.terms[k]) && !reading.unresolved.some(u => (dayTerms as readonly string[]).includes(u.key)) && (stated.length === 1 || (stated.length === 2 && /\binstead of\b|\brather than\b|\bnot\b/i.test(body)))
      && !/\b(?:within|in|after|for the next|every|ago|by)\s+\d{1,3}[ -]?(?:days?|months?)\b/i.test(body) && /\binstead\b|\brather\b|\bwhat about\b|\bhow about\b|\bmake it\b|\b(?:can|could) (?:we|you) do\b|\blet'?s (?:do|say|go with)\b|\bwould \d/i.test(body)) {
      const first = /\b(\d{1,3})[ -]?(days?|months?)\b/i.exec(body)!
      reading.terms[ctx.amendDaysKey] = { value: Number(first[1]) * (/^month/i.test(first[2]!) ? 30 : 1), evidence: body.trim().slice(0, 160), basis: 'inferred' }
      reading.signals = reading.signals.filter(x => x !== 'change_terms')
      reading.questions = reading.questions.filter(q => !/\b\d{1,3}[ -]?(?:days?|months?)\b/i.test(q.text))
      if (reading.intent === 'accept' || reading.intent === 'other' || reading.intent === 'question') reading.intent = 'counter'
      reading.acceptedOption = null
      reading.affirms = false
    }
    if (reading.signals.includes('content_approved') && !/\b(?:video|draft|content|cut|edit|clip|footage|post(?:ing)?|live|publish\w*|looks?|love|watch\w*|approv\w*|sign(?:ed)?[- ]off)\b/i.test(body)) {
      reading.signals = reading.signals.filter(x => x !== 'content_approved')
      if (reading.intent === 'other') reading.intent = 'accept'
    }
  }
  if ((ctx.phase !== 'agreed' || ctx.amending) && ctx.lastProposal?.length && reading.category === 'deal' && reading.intent !== 'reject' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')) {
    const P = String.raw`(?:price|pricing|fee|rate|rates|number|figure|quote|cost|amount|total)`
    const no = new RegExp(String.raw`\bno(?:t)? (?:to|on|at|for) (?:that|the|your|this) ${P}\b|\b${P}\b[^.!?\n]{0,15}\b(?:is|are|was|seems|looks|feels)\b[^.!?\n]{0,12}\b(?:a no\b|no-?go|too (?:high|much|steep|rich|expensive|pricey)|way (?:too|over|above)|out of (?:our |my )?(?:budget|range|reach)|over (?:our |my )?budget|not (?:workable|doable|going to work|possible)|a (?:bit|little|lot|tad) (?:high|much|steep|more))|\b${P} (?:doesn'?t|does not|won'?t|will not) work\b|\b(?:can'?t|cant|cannot|won'?t|unable to|not able to) (?:do|pay|afford|meet|approve|swing|stretch to|go (?:for|with)|make) (?:that|the|your|this) ${P}\b|\b(?:need|needs|want|looking for|hoping for) (?:a |an )?(?:better|lower|smaller|more reasonable) ${P}\b|\b(?:that(?:'s| is)|it(?:'s| is)|this is) (?:way |just |a (?:bit|little|lot|tad) |far |much |simply )?(?:too (?:expensive|much|high|steep|pricey)|more than we (?:can|planned|wanted|expected|budgeted|have))\b|\b(?:can|could) (?:you|u) do (?:any |a (?:bit|little) )?better\b|\b(?:any|some) (?:wiggle|wriggle) room\b`, 'i')
    const steep = /\b(?:that(?:'s| is)|this is|it(?:'s| is)|seems|looks|feels|sounds)\s+(?:(?:a (?:bit|little|tad|lot)|quite|pretty|way|really|very|too|kinda|kind of|rather|still|more)\s+)*(?:steep|pricey|expensive|too much|too high|high|a lot)\b(?! (?:quality|end|energy|standard|praise|of (?:work|effort|fun)))/i.test(body)
    // "That won't work for us", "we can't agree to that", "I don't think we can do $650": a no to the offer as it stands, with nothing put in its place
    const ourFee = ctx.lastProposal.some(o => new RegExp(String.raw`\$\s?${String(o.fee).replace(/\B(?=(\d{3})+(?!\d))/g, ',?')}\b`).test(body))
    if (/\b(?:won'?t|wont|doesn'?t|doesnt|does not|will not|isn'?t going to|is not going to|not going to|not gonna|ain'?t gonna) (?:really |quite )?work\b|\b(?:can'?t|cannot|can not|won'?t|unable to|not able to) (?:agree|accept|sign off on|approve|do that|make that work)\b|\bnot (?:acceptable|workable|doable)\b|\bno deal\b|\b(?:can'?t|cannot|won'?t|unable to|not able to) (?:go ahead|proceed|move forward|go|run) with (?:that|this|it|those|these)\b(?! (?:campaign|project|partnership|collab\w*|launch|year|quarter|month))|\b(?:neither|none|nothing)\b[^.!?\n]{0,30}\bworks?\b|\b(?:nobody|no one|none of us)\b[^.!?\n]{0,20}\bagreed\b|\bnot (?:happy|ok(?:ay)?|fine|good|comfortable|on board|sold) (?:with|on) (?:that|this|it|those|these)\b|(?:^|[.!?\n]\s*)yeah,? no\b|\bin theory,? but no\b|\bbut (?:we |i )?(?:can'?t|cannot|won'?t) do (?:it|that|this)\b|\b(?:not sure|unsure|doubt|don'?t think|do not think) (?:that|this|it) (?:works|will work|is going to work|can work)\b/i.test(body)
      || /^\W*(?:no|nope|nah)(?:,? (?:thanks|thank you|thx))?\W*$/im.test(body.replace(/^\W*(?:hi|hey|hello|dear)\b[^\n]{0,30}\n/i, ''))
      || (ctx.amending && !/\b(?:that|this|it) works\b|\bgo ahead\b|\bno (?:thanks|thank you) (?:needed|necessary|required)\b/i.test(body) && /\bno,? (?:thanks|thank you|thx)\b|^\W*(?:no|nope|nah)\W*$|\b(?:we(?:'ll| will)|i(?:'ll| will)|let'?s|gonna|going to) (?:pass|skip (?:it|that|this)|leave it)\b|\bnot worth it\b/im.test(body))
      || (ourFee && /n't\b|\bcant\b|\bwont\b|\bno way\b|\bdoubt\b|\bnot (?:going|gonna|paying|happening|happen|feasible|realistic|workable|possible|doable)\b|\bnever\b|\bunable\b|\bimpossible\b|\bcannot\b/i.test(body))) {
      // "A won't work but B works great" names the one they take: that is a choice, not a refusal of everything
      const chose = reading.acceptedOption !== null && reading.acceptedOption !== 'ANY'
      if (!chose && (!/\b(?:date|dates|timing|timeline|deadline|schedule|day|week|month|friday|monday|tuesday|wednesday|thursday|saturday|sunday|call|time|slot|address|link|file|attachment|login|code)\b/i.test(body) || ourFee)) {
        reading.pushback = true
        // the offer is refused, not the deal: nothing here says they are walking away
        if (!/\b(?:cancel\w*|withdraw\w*|pass\b|moving on|another (?:creator|direction|route)|call(?:ing)? it off|pull(?:ing)? (?:out|the plug)|walk(?:ing)? away|no longer|not (?:interested|a fit))\b/i.test(body)) { reading.signals = reading.signals.filter(x => x !== 'cancel'); reading.contested = reading.contested.filter(x => x !== 'cancel') }
        reading.acceptedOption = null
        reading.affirms = false
        if (reading.intent === 'accept') reading.intent = 'counter'
      }
    }
    if (ctx.phase !== 'agreed' && (steep || no.test(body.replace(/\btoo much (?:trouble|work|effort|hassle|to ask|bother|of a (?:pain|hassle|bother|problem))\b/gi, ' ')) || MEET_MIDDLE.test(body) || /\b(?:way|a lot|much|far|lots|quite a bit|well) (?:more|higher|above|over) (?:than )?(?:what )?(?:we|i)(?:'ve| have)? (?:paid|pay|budgeted|expected|had in mind|planned|thought|usually pay|normally pay|can (?:afford|do|pay|spend))\b|\bmore than (?:we|i) can (?:afford|pay|spend|do)\b/i.test(body))) {
      reading.priceObjection = true
      reading.acceptedOption = null
      reading.affirms = false
      if (reading.intent === 'accept') reading.intent = 'counter'
    }
  }
  // "what if I pay $300 now and $300 in 60 days": two instalments are one fee, with its own payment terms
  if (ctx.phase !== 'agreed' && reading.category === 'deal') {
    const m = /\$\s?(\d[\d,]*)\s+(?:now|today|upfront|up front|up-front|on signing|at signing|to start|first|as (?:a |the )?deposit|deposit)\b[^.?!$\n]{0,30}\$\s?(\d[\d,]*)\s+(?:in (\d{1,3}) days|net (\d{1,3})|later|after\b|on (?:delivery|completion|posting|approval)|once\b|when\b|at the end|upon\b|next month|in a month|a month later)/i.exec(body)
    // "$200 now and $200 after it does well" ties the second half to results: that is not a fee of $400
    if (m && (body.match(/\$\s?\d/g) ?? []).length === 2 && !/\b(?:does|do|did|goes|performs?|performing|sells?|sales|viral|views|results?|if it|if they|depending|works out)\b/i.test(body.slice(m.index + m[0].length - 6, m.index + m[0].length + 40))) {
      const a = Number(m[1]!.replace(/,/g, '')), b = Number(m[2]!.replace(/,/g, ''))
      const days = m[3] ?? m[4] ?? (/next month|in a month|a month later/i.test(m[0]) ? '30' : undefined)
      reading.terms.totalFee = { value: a + b, evidence: m[0], basis: 'inferred' }
      reading.terms.upfrontPct = { value: Math.round(a / (a + b) * 100), evidence: m[0], basis: 'inferred' }
      if (days) reading.terms.netDays = { value: Number(days), evidence: m[0], basis: 'explicit' }
      reading.feePerVideo = null
      reading.budgetMax = null
      reading.unexplainedMoney = []
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis' && u.key !== 'upfrontPct')
    }
  }
  // "Sounds good but can you add a second video?": the count goes up, so it is a new package to price, not a yes
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && reading.category === 'deal' && !reading.terms.videos && !reading.terms.totalFee && !reading.unresolved.some(u => u.key === 'videos')) {
    const m = /\b(?:add|include|get|do|have|make it|bump (?:it )?(?:up )?to|go (?:up )?to|squeeze in|fit in)\b[^.!?\n]{0,20}?\b(?:a |the |one )?(second|third|fourth|2nd|3rd|4th|another|one more|an extra|an additional|extra)\s+(?:video|vid|tiktok|post|clip)\b(?![^.!?\n]{0,40}\b(?:for free|free of charge|at no (?:extra )?(?:cost|charge)|for the same (?:price|fee|rate)|on the house|no extra|as a bonus|later|next (?:month|time|quarter)|down the line|in future|in the future))/i.exec(body)
    const known = ctx.knownVideos ?? Math.max(0, ...ctx.lastProposal.map(o => o.videos))
    if (m && known >= 1 && !/\bwhat (?:would|does|will)\b|\bhow much\b|\bcost\b|\bprice (?:of|for)\b/i.test(body)) {
      const w = m[1]!.toLowerCase()
      const n = /second|2nd/.test(w) ? 2 : /third|3rd/.test(w) ? 3 : /fourth|4th/.test(w) ? 4 : known + 1
      if (n === known + 1) {
        reading.terms.videos = { value: n, evidence: m[0].trim(), basis: 'explicit' }
        reading.affirms = false
        reading.acceptedOption = null
        if (reading.intent === 'accept' || reading.intent === 'question' || reading.intent === 'other') reading.intent = 'counter'
        reading.questions = reading.questions.filter(q => !q.text.includes(m[0].trim()))
        reading.signals = reading.signals.filter(x => x !== 'revision_request')
      }
    }
  }
  // "cofounder says yes to your price for 1 video": a yes to what we quoted, with the count repeated, is not a new proposal
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && reading.affirms && reading.terms.videos && Object.keys(reading.terms).length === 1 && reading.acceptedOption === null && !reading.unresolved.length
    && ctx.lastProposal.every(o => o.videos === reading.terms.videos!.value)
    && /\b(?:yes|yep|yeah|agree[ds]?|ok(?:ay)?|accept(?:s|ed|ing)?|fine|good|happy|go(?:ing)? ahead|deal) (?:to|on|with|at) (?:your|ur|the|that) (?:price|quote|rate|number|figure|offer|terms|fee)\b/i.test(body) && !/\bbut\b|\bif\b|\?/i.test(reading.terms.videos.evidence)) {
    delete reading.terms.videos
    reading.intent = 'accept'
    reading.acceptedOption = 'ANY'
    reading.proposes = false
  }
  // "we can give you 0.1% equity": shares in place of a fee
  if (reading.category === 'deal' && /\bequity\b|\bstock options?\b|\bshares? (?:in|of) (?:the|our) (?:company|business|startup)\b|\ba stake in\b/i.test(body) && !/\b(?:forget|drop|skip|scrap|never ?mind|without|no) (?:the |about the |any )?(?:equity|shares|stock)\b|\bbrand equity\b|\bprivate equity\b/i.test(body)) reading.equity = true
  // "what if we did $300 plus equity?": a figure floated with "did" or "said" is an offer of that figure
  if (ctx.phase !== 'agreed' && reading.category === 'deal' && reading.intent !== 'reject' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')) {
    const m = /\bwhat (?:about )?if (?:we|i) (?:did|said|made it|went (?:to|with|up to)|came (?:up )?to|offered)\s+\$\s?(\d{2,3}(?:,\d{3})?|\d{3,5})\b(?!\s?(?:%|k\b|\.\d|,\d| (?:now|upfront|up front|today|more|extra|off)\b))/i.exec(body)
    if (m && (body.match(/\$\s?\d/g) ?? []).length === 1) {
      reading.terms.totalFee = { value: Number(m[1]!.replace(/,/g, '')), evidence: m[0].trim(), basis: 'inferred' }
      if (reading.intent === 'other' || reading.intent === 'question' || reading.intent === 'inquiry') reading.intent = ctx.lastProposal?.length ? 'counter' : 'offer'
      reading.hypothetical = false
    }
  }
  // "We take 15% so your net would be $2,550": an agency states what reaches the creator, and that is the fee
  if (ctx.phase !== 'agreed' && reading.category === 'deal') {
    const m = /\byour (?:net|cut|share|take(?:-home)?|payout|portion|part|fee)(?: after (?:our|the) (?:fee|commission|cut))? (?:would be|will be|is|comes to|works out (?:to|at)|would come to|=)\s*\$\s?(\d[\d,]*)/i.exec(body)
    if (m && /\b(?:we|the agency|our agency) (?:take|takes|keep|keeps|retain|retains|charge|charges)\b|\bagency (?:fee|commission|cut)\b|\bour (?:fee|commission|cut) (?:is|of)\b/i.test(body)) {
      const net = Number(m[1]!.replace(/,/g, ''))
      const gross = reading.terms.totalFee?.value ?? reading.budgetMax?.value
      if (net > 0 && (gross === undefined || net < gross)) {
        reading.terms.totalFee = { value: net, evidence: m[0].trim(), basis: 'explicit' }
        reading.budgetMax = null
        reading.feePerVideo = null
        reading.unexplainedMoney = reading.unexplainedMoney.filter(v => v !== net && v !== gross)
        reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
        reading.agencyNet = true
      }
    }
  }
  // "can't go above $3,000. Could you do 2 videos for that instead?": the figure just named is the price of the new count
  if (ctx.phase !== 'agreed' && reading.category === 'deal' && !reading.terms.totalFee && reading.terms.videos && /\b(?:videos?|vids?|posts?|tiktoks?|clips?) for (?:that|this|the same)(?: (?:amount|price|budget|figure|fee|money))?\b|\bfor (?:that|this|the same) (?:amount|price|budget|figure|fee|money)\b/i.test(body)) {
    const fb = reading.unresolved.find(u => u.key === 'feeBasis' || u.key === 'totalFee')
    const figs = [...body.matchAll(/\$\s?(\d[\d,]*)(?!\s?%)/g)].map(x => Number(x[1]!.replace(/,/g, '')))
    const fig = figs.length === 1 ? figs[0]! : undefined
    if (fig !== undefined && fig >= 50 && (!fb || fb.candidates.includes(fig))) {
      reading.terms.totalFee = { value: fig, evidence: body.trim().slice(0, 160), basis: 'explicit' }
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'feeBasis' && u.key !== 'totalFee')
      reading.budgetMax = null
      reading.feePerVideo = null
      reading.unexplainedMoney = reading.unexplainedMoney.filter(v => v !== fig)
    }
  }
  // "we want to pay 50% on posting and 50% 30 days after": nothing is paid before the work, whatever the split
  {
    const m = /\b(\d{1,3})\s?(?:%|percent) (?:on|upon|at|after|once|when) (?:posting|post|delivery|go-?live|going live|completion|publication|publishing|approval|(?:the |each )?(?:video|content|post)s? (?:is|are|goes|go) (?:live|up|posted|approved|delivered))\b[^.!?\n]{0,12}\b(?:and|then|,)\s*(?:the )?(?:other |remaining |last |rest,? )?(\d{1,3})\s?(?:%|percent)\s*(?:within |in |net |after |due )?(\d{1,3})? ?(?:days?)?/i.exec(body)
    if (m && Number(m[1]) + Number(m[2]) === 100 && !/\b(?:upfront|up front|up-front|deposit|in advance|on signing|at signing|before (?:posting|filming|you start|work))\b/i.test(body)) {
      reading.terms.upfrontPct = { value: 0, evidence: m[0].trim(), basis: 'explicit' }
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'upfrontPct')
      if (m[3] && !reading.terms.netDays) reading.terms.netDays = { value: Number(m[3]), evidence: m[0].trim(), basis: 'explicit' }
    }
  }
  // "bet. 1000 for 2?": a bare figure for a count, typed without a dollar sign
  if (ctx.phase !== 'agreed' && reading.category === 'deal' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')) {
    const m = reading.intent === 'reject' ? null : /(?:^|[.!?,]\s+|\b(?:ok|okay|k|bet|fine|alright|how about|what about|hmm|so)\W+)(?<![\d$,.])(\d{3,5})\s+for\s+(?:the\s+|all\s+)?(\d|two|three|four|both)\b(?!\s*(?:days?|weeks?|months?|%|hours?|years?))/i.exec(body)
    if (m) {
      const n = /^\d$/.test(m[2]!) ? Number(m[2]) : ({ two: 2, both: 2, three: 3, four: 4 } as Record<string, number>)[m[2]!.toLowerCase()]!
      const known = ctx.knownVideos ?? Math.max(0, ...(ctx.lastProposal ?? []).map(o => o.videos))
      if (n >= 1 && n <= 10 && (reading.terms.videos === undefined || reading.terms.videos.value === n) && (m[2]!.toLowerCase() !== 'both' || known === 2 || known === 0)) {
        reading.terms.totalFee = { value: Number(m[1]), evidence: m[0].trim(), basis: 'inferred' }
        if (reading.terms.videos === undefined) reading.terms.videos = { value: n, evidence: m[0].trim(), basis: 'explicit' }
        if (reading.intent === 'other' || reading.intent === 'question' || reading.intent === 'accept') reading.intent = 'counter'
        reading.affirms = false
        reading.acceptedOption = null
      }
    }
  }
  // "Alright I'll do the $650 you said": a yes to a price of ours; if we have since gone lower, the lower one is the deal
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length === 1 && reading.category === 'deal' && !reading.terms.totalFee && !reading.feePerVideo && !reading.priceObjection && !reading.pending && !reading.hypothetical) {
    const m = /\b(?:i'?ll|we'?ll|i will|we will|i can|we can|let'?s|happy to|ok(?:ay)? to|fine to|i'?ll just|going to|gonna)\s+(?:do|take|go with|pay|accept|agree to)\s+(?:the |that |your )?\$\s?(\d[\d,]*)\s+(?:(?:that |as |like )?you (?:said|quoted|offered|mentioned|asked for|wanted|sent|proposed)|from (?:before|earlier)|you had)/i.exec(body)
    const v = m ? Number(m[1]!.replace(/,/g, '')) : 0
    if (m && v >= ctx.lastProposal[0]!.fee && !REJECT_CUE.test(lower)) {
      reading.affirms = true
      reading.acceptedOption = 'ANY'
      reading.intent = 'accept'
      reading.terms.totalFee = { value: v, evidence: m[0], basis: 'explicit' }
    }
  }
  // "we'd like to license one of your existing videos for our paid ads": no new work to price
  if (ctx.phase !== 'agreed' && /\b(?:licen[cs]e|licen[cs]ing|use|run|boost|whitelist|buy (?:the )?rights to|rights to)\b[^.?!\n]{0,40}\b(?:one of your |your |an? |the |that )(?:existing|old|older|previous|earlier|current|already[- ]posted|past|viral) (?:videos?|tiktoks?|posts?|content|clips?)\b|\b(?:the |that |your )?(?:video|tiktok|post|clip) (?:you|she|maya) (?:already |just |recently )?(?:made|posted|did|put up)\b[^.?!\n]{0,80}\b(?:licen[cs]\w+|\bads?\b|usage|rights|whitelist\w*|boost\w*)/i.test(body)) reading.existingContent = true
  // "I can go to $3,400 for C": a figure put against one of our lettered options
  if (ctx.phase !== 'agreed' && (ctx.lastProposal?.length ?? 0) > 1 && !reading.prefersOption && (reading.terms.totalFee || reading.feePerVideo || reading.budgetMax)) {
    const m = /\b(?:for|on|with|at|take|do|want|prefer|choose|pick) (?:option |package |bundle )?([A-D])\b(?![-'\u2019]|\s(?:lot|few|bit|while|couple|little|video|month|week|year|day)\b)/.exec(body)
    if (m && ctx.lastProposal!.some(p => p.label === m[1])) reading.prefersOption = m[1]!
  }
  // "We can approve $2,200 for option A if you can add a third video. Otherwise we'll go with option B.": an offer with a
  // condition, and the option they take if the answer is no. The offer is answered; the fallback stays on the table as quoted.
  if (ctx.phase !== 'agreed' && (ctx.lastProposal?.length ?? 0) > 1 && (reading.terms.totalFee || reading.feePerVideo)) {
    const fb = /\b(?:otherwise|if not|failing that|or else|if (?:that|this) (?:doesn'?t|does not|won'?t|can'?t) work)\b[^.!?\n]{0,40}\b(?:option|package) ([A-Da-d])\b/i.exec(body)
    const label = fb?.[1]!.toUpperCase()
    if (fb && label && ctx.lastProposal!.some(p => p.label === label) && /\bif (?:you|u|maya|she) (?:can|could|would|will|are able to|were to)\b|\bprovided (?:that )?you\b|\bas long as you\b/i.test(body.slice(0, fb.index))) {
      reading.fallbackOption = label
      reading.acceptedOption = null
      reading.affirms = false
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'option')
      reading.intent = 'counter'
      if (reading.prefersOption === label) reading.prefersOption = undefined
      const add = /\badd(?:ing)? (?:in |on )?(?:a |an |one )?(second|third|fourth|fifth|2nd|3rd|4th|5th|another|more|extra) (?:video|vid|tiktok|post)\b/i.exec(body.slice(0, fb.index))
      if (add && !reading.terms.videos) {
        const base = ctx.lastProposal!.find(p => p.label === reading.prefersOption)?.videos ?? Math.max(...ctx.lastProposal!.map(p => p.videos))
        const n = ({ second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5 } as Record<string, number>)[add[1]!.toLowerCase()] ?? base + 1
        reading.terms.videos = { value: n, evidence: add[0], basis: 'explicit' }
      }
    }
  }
  // "Option C is the one we want but it's above what I can sign off. What's the best you can do on C?": the option is
  // preferred, the price is not accepted
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && reading.category === 'deal' && reading.intent !== 'reject' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax
    && /\b(?:above|over|beyond|more than|past|outside|higher than) (?:what |the (?:most |max(?:imum)? )?(?:that )?)?(?:we|i|my \w+|our \w+)(?:'m| am| are|'re)? ?(?:can|could|able to|allowed to|authori[sz]ed to|have authority to) (?:sign off(?: on)?|approve|get approved|spend|justify|get sign-?off|get through|commit)\b|\b(?:what(?:'s| is)|is that) (?:the |your )?(?:best|lowest|least|cheapest) (?:you|u) (?:can|could|would|will) (?:do|go|offer|accept|take)\b|\b(?:what(?:'s| is)|is that|is this) your (?:best|lowest|final) (?:price|rate|offer|number|figure)\b|\b(?:any|some|is there) (?:flex|flexibility|wiggle room|room to move|movement) (?:on|in) (?:the |that |your )?(?:price|rate|fee|number|c\b|a\b|b\b)/i.test(body)) {
    if (reading.acceptedOption && reading.acceptedOption !== 'ANY') reading.prefersOption = reading.acceptedOption
    reading.priceObjection = true
    reading.questions = reading.questions.filter(q => !/\b(?:best|lowest|least|cheapest) (?:you|u) (?:can|could|would|will) (?:do|go|offer|accept|take)\b/i.test(q.text))
    reading.acceptedOption = null
    reading.affirms = false
    if (reading.intent === 'accept') reading.intent = 'counter'
  }
  // "what about just a story mention for 150?": an ask for another platform or format always gets its answer
  if (ctx.phase !== 'agreed' && reading.category === 'deal' && !reading.questions.some(q => offPlatform(q.text.toLowerCase()))) {
    const s = body.split(/(?<=[.!?\n])\s+/).find(x => offPlatform(x.toLowerCase()) && /\?|\bwhat about\b|\bhow about\b|\binstead\b|\bjust\b/i.test(x) && x.trim().length <= 200)
    if (s) reading.questions.push({ text: s.trim(), category: 'other' })
  }

  // the full signing details sent in answer to the one offer on the table, with no figure and no objection: that is the yes
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length === 1 && reading.category === 'deal' && !reading.affirms && reading.acceptedOption === null
    && reading.provides.signerEmail && reading.provides.signerName && reading.provides.legalName
    && Object.keys(reading.terms).length === 0 && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.length && !reading.priceObjection && !reading.conditionalYes && !reading.pending && !reading.notAgreed
    && !reading.signals.some(x => x === 'cancel' || x === 'stall' || x === 'hostile') && !REJECT_CUE.test(lower) && !PENDING.test(lower) && !/\bbut\b|\bbefore (?:we|i)\b|\bif (?:we|you)\b|\bnot (?:sure|yet|ready)\b/.test(lower)) {
    reading.affirms = true
    reading.acceptedOption = 'ANY'
    reading.intent = 'accept'
  }
  // "Hmm. And 2?" after a quote for one and for three: the price for that many videos is asked for
  if (ctx.phase !== 'agreed' && ctx.lastProposal?.length && !reading.terms.videos && !reading.terms.totalFee && !reading.unresolved.length) {
    const m = /^\W*(?:(?:hm+|ok(?:ay)?|right|i see|got it)[.,!]?\s*)?(?:and|what about|how about|and for|and what about)\s+(\d|one|two|three|four|five|six)\s*(?:videos?|vids?|tiktoks?)?\s*\?+\s*$/i.exec(body.trim())
    const n = m ? ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[m[1]!.toLowerCase()] ?? Number(m[1]) : 0
    if (n >= 1 && n <= 10) {
      reading.terms.videos = { value: n, evidence: body.trim(), basis: 'explicit' }
      reading.intent = 'counter'
      reading.questions = []
    }
  }
  // "could you share your rate and media kit?": two things asked for; the rate does not swallow the kit
  {
    const kit = reading.questions.find(q => q.category === 'rates' && /\b(?:media kit|press kit|portfolio|case stud\w+)\b/i.test(q.text))
    if (kit && !reading.questions.some(q => q.category === 'past_work')) reading.questions.push({ text: kit.text, category: 'past_work' })
  }
  // "our legal team has a few redlines: a kill fee clause, unlimited revisions, the client owns the raw footage": contract
  // points are the creator's to settle; none of them is taken as a change she has agreed to price
  if (ctx.phase === 'agreed' && /\bredlin\w+|\bkill fee\b|\b(?:indemni\w+|liabilit\w+|governing law|jurisdiction|non-?compete|moral rights|termination|morality|force majeure|arbitration|warrant\w+) (?:clause|language|provision|section|terms?)\b|\b(?:clause|provision|section) (?:\d|on|about|for|regarding)\b|\bowns? the (?:raw )?(?:footage|content|videos?|ip)\b|\b(?:legal|counsel|lawyers?)\b[^.!?\n]{0,40}\b(?:changes|edits|amendments|comments|markup|mark-up|revisions to the (?:contract|agreement))\b/i.test(body)
    && !reading.signals.includes('contract_signed')) {
    const s = body.split(/(?<=[.!?\n])\s+/).find(x => /\bredlin\w+|\bkill fee\b|\bclause\b|\bprovision\b|\bowns? the\b|\b(?:legal|counsel|lawyers?)\b/i.test(x)) ?? body
    if (!reading.questions.some(q => q.category === 'contract')) reading.questions.push({ text: s.trim().slice(0, 200), category: 'contract' })
    reading.contractPoints = true
    for (const k of ['revisions', 'netDays', 'upfrontPct', 'exclusivityDays', 'usageRightsDays', 'turnaroundDays'] as const) delete reading.terms[k]
    reading.unresolved = []
    reading.signals = reading.signals.filter(x => x !== 'change_terms' && x !== 'revision_request')
  }
  // "30 days is fine. so 500 + usage?": a length agreed to in one sentence, the right it belongs to named in the next
  if (!reading.terms.usageRightsDays && !reading.terms.sparkAdsDays && !reading.terms.exclusivityDays && !reading.terms.turnaroundDays && !reading.terms.netDays && /\busage\b/i.test(body) && !/\b(?:spark|whitelist\w*|exclusiv\w*|net)\b/i.test(body)) {
    const m = /(?:^|[.!?\n]\s*)(?:ok(?:ay)?,? |yeah,? |yes,? |sure,? )?(\d{1,3}) (days?|weeks?|months?) (?:is|are|works|would be|will be|should be|sounds) (?:fine|ok|okay|good|enough|plenty|perfect|great)\b/i.exec(body)
    if (m) reading.terms.usageRightsDays = { value: spanDays(Number(m[1]), m[2]!.toLowerCase()), evidence: m[0].trim(), basis: 'explicit' }
  }
  // "can you mention the 20% launch discount in the video?" before anything is agreed: there is no draft to revise, so it is a question
  if (ctx.phase !== 'agreed' && reading.signals.includes('revision_request')) {
    const asked = body.split(/(?<=[.!?\n])\s+/).filter(x => /\?\s*$/.test(x) && /\b(?:can|could|would|will) (?:you|u|she|maya)\b/i.test(x) && x.trim().length <= 200)
    if (asked.length) {
      reading.signals = reading.signals.filter(x => x !== 'revision_request')
      for (const a of asked) if (!reading.questions.some(q => q.text.includes(a.trim().slice(0, 30)))) reading.questions.push({ text: a.trim().replace(/^(?:and|also|so|but)\s+/i, ''), category: 'content_process' })
    }
  }
  // "Invoice received. We'll pay within 30 days as agreed.": a payment that is coming; it asks nothing
  if (ctx.phase === 'agreed' && !/\?/.test(body) && body.length < 400 && !/\b(?:won'?t|will not|not going to|can'?t|cannot|unable to|refus\w+|dispute|refund|unless|until you|only if|late|delay\w*)\b/i.test(body)
    && /\b(?:we(?:'ll| will| are going to| shall)|i(?:'ll| will)|finance (?:will|is going to)|accounts? (?:will|payable will)) (?:pay|process|settle|send (?:the |your )?(?:payment|balance|deposit)|get (?:it|this|that|you) paid|have (?:it|this|that) paid)\b|\b(?:payment|invoice|balance|deposit|funds?) (?:will|is going to|is scheduled to|is set to|goes|should) (?:go out|be (?:paid|processed|sent|settled|released|made|with you)|follow|arrive|land|reach you)\b/i.test(body)
    && !reading.signals.some(x => x === 'payment_sent' || x === 'change_terms' || x === 'cancel')) {
    reading.payPromise = true
    reading.questions = reading.questions.filter(q => /\?/.test(q.text) || !/\b(?:pay|payment|invoice|balance|deposit|funds?)\b/i.test(q.text))
  }
  // "We'll pay the balance, but minus $100 for the delay": a deduction is not theirs to decide, and never passes in silence
  if (ctx.phase === 'agreed') {
    const d = /\b(?:minus|less|deduct(?:ing|ed)?|withhold(?:ing)?|hold(?:ing)? back|knock(?:ing)? off|tak(?:e|ing) off|dock(?:ing)?)\s+(?:of\s+)?\$?\s?(\d[\d,]*(?:\.\d+)?)\s?(%)?(?!\s?(?:days?|videos?|weeks?))|\$\s?(\d[\d,]*(?:\.\d+)?)\s+(?:off|less|deducted|withheld)\b|\b(\d{1,2})\s?(%) (?:off|less|deduction|discount|penalty)\b/i.exec(body)
    if (d && /\b(?:pay|paid|paying|payment|balance|invoice|fee|final|remaining|total|price)\b/i.test(body)
      && /\b(?:delay\w*|late|lateness|wait\w*|issues?|problems?|mistakes?|errors?|quality|penalt\w+|compensat\w+|trouble|inconvenience|missed|slow|overdue|logo|re-?shoot|not happy|unhappy|disappoint\w*)\b/i.test(body)) {
      const amount = Number((d[1] ?? d[3] ?? d[4])!.replace(/,/g, ''))
      reading.deduction = { amount, pct: !!(d[2] ?? d[5]) }
      reading.payPromise = false
      if (reading.terms.totalFee?.value === amount) delete reading.terms.totalFee
      if (reading.budgetMax?.value === amount) reading.budgetMax = null
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
      reading.questions = reading.questions.filter(q => !q.text.includes(d[0]))
      reading.signals = reading.signals.filter(x => x !== 'change_terms' && x !== 'payment_sent')
    }
    // "It's been 3 weeks. We want our deposit back."
    if (!/\b(?:views|perform\w*|sales|convert\w*|the difference|overpaid|overpayment|by mistake|too much|twice|duplicate)\b/i.test(body) && !/\brefundable\b/i.test(body)
      && /\b(?:want|wants|need|needs|demand\w*|expect\w*|request\w*|requir\w+|give (?:us|me)|send (?:us|me)|get(?:ting)?)\b[^.?!\n]{0,40}\b(?:deposit|money|payment|funds?|\$\s?\d[\d,]*)\s+back\b|\b(?:want|wants|need|needs|demand\w*|expect\w*|request\w*|requir\w+|issue|process|asking for)\b[^.?!\n]{0,30}\b(?:a |an |full |our |the |my |immediate )*refund\b|\brefund (?:us|me|our|my|the (?:deposit|payment|money|fee))\b/i.test(body)) {
      reading.refundDemand = true
      reading.payPromise = false
    }
  }
  // "Final payment will go out end of month" next to other news: still a payment that is coming
  if (ctx.phase === 'agreed' && !reading.payPromise && !reading.deduction && !reading.refundDemand && PAY_PROMISE.test(body) && !reading.signals.some(x => x === 'payment_sent' || x === 'change_terms' || x === 'cancel')
    && !/\b(?:won'?t|will not|not going to|can'?t|cannot|unable to|refus\w+|dispute|refund|unless|until you|only if|\bif\b|when will|when does|when do)\b/i.test(body)) reading.payPromise = true
  // "Let's do 1 video now and if it performs we'll do the second one next month": one video is the ask, the rest is for later
  if (ctx.phase !== 'agreed' && !reading.terms.videos && (ctx.knownVideos ?? Math.max(0, ...(ctx.lastProposal ?? []).map(o => o.videos))) > 1) {
    const m = /\b(?:do|start with|begin with|try|go with|book|take|have)\s+(?:just |only )?(?:1|one|a single)\s+(?:video|vid|tiktok|clip)\b[^.!?\n]{0,25}\b(?:now|first|for now|to start|to begin|initially|as a (?:test|trial|pilot)|and (?:then|if|see)|then see)\b[^.!?\n]*/i.exec(body)
    if (m) {
      reading.terms.videos = { value: 1, evidence: m[0].trim(), basis: 'explicit' }
      reading.affirms = false
      reading.acceptedOption = null
      if (reading.intent === 'accept') reading.intent = 'counter'
    }
  }
  // requirements only the creator can meet or refuse, stated rather than asked: insurance, background checks, non-competes
  {
    const m = /[^.!?\n]*\b(?:(?:liability|indemnity|professional|e&o|errors and omissions) insurance|certificate of insurance|proof of insurance|background check|moral(?:ity|s) clause|non-?compete|indemnif\w+)\b[^.!?\n]*/i.exec(body)
    if (m && !reading.questions.some(q => q.text.includes(m[0].trim()))) reading.questions.push({ text: m[0].trim(), category: 'contract' })
  }
  // "I want it in writing that if the video gets under 50k views we get a refund": a guarantee asked for in a plain sentence
  {
    const m = /[^.!?\n]*\b(?:refund|money[- ]back|(?:don'?t|do not|won'?t) pay|pay (?:less|half|nothing)|free (?:re-?do|re-?shoot|make-?good))\b[^.!?\n]{0,60}\b(?:views|performs?|performance|sales|convert\w*|results?|flops?|traction)\b[^.!?\n]*|[^.!?\n]*\b(?:views|performs?|performance|sales|flops?)\b[^.!?\n]{0,60}\b(?:refund|money[- ]back|(?:don'?t|do not|won'?t) pay|pay (?:less|half|nothing))\b[^.!?\n]*/i.exec(body)
    if (m && !/\?/.test(m[0]) && !reading.questions.some(q => /refund|money[- ]back|guarantee/i.test(q.text))) {
      reading.questions.push({ text: m[0].trim(), category: 'other' })
      if (ctx.phase !== 'agreed') { reading.affirms = false; reading.acceptedOption = null; if (reading.intent === 'accept') reading.intent = 'question' }
    }
  }
  // "my colleague already agreed $1,000 with you on the phone": nothing is agreed outside this thread
  if (ctx.phase !== 'agreed' && /\b(?:agreed|confirmed|settled|accepted|said yes|shook on|promised)\b[^.!?\n]{0,60}\b(?:on the (?:phone|call)|by phone|over the phone|on a call|in (?:the|your|our) dms?|on (?:instagram|whatsapp|tiktok|zoom)|in person|verbally|at the (?:event|meeting))\b|\b(?:on the (?:phone|call)|by phone|over the phone|verbally|in person)\b[^.!?\n]{0,40}\b(?:agreed|confirmed|said yes|promised)\b/i.test(body)) {
    reading.claimsAgreed = true
    reading.affirms = false
    reading.acceptedOption = null
  }
  // "can you resend the terms so I have them in one place?"
  if (ctx.phase === 'agreed' && RECAP_Q.test(body)) reading.asksRecap = true
  // "I've sent our standard agreement instead of yours. Key points: net 90, we own all content, no phone accessory brands for 2 years"
  // "We agreed last month on 2 videos for $1,300 - the contract is signed. I'm taking over from Leah": a deal this thread has never seen
  if (ctx.phase !== 'agreed' && !ctx.lastProposal?.length && reading.category === 'deal'
    && /\bwe (?:already |had |have already )?agreed (?:(?:on |to )?(?:this |it |terms |everything )?)?(?:last (?:week|month|year|quarter)|(?:a few|some|two|three|several|a couple of) (?:weeks|months) ago|earlier this (?:month|year)|previously|back in \w+|in (?:january|february|march|april|may|june|july|august|september|october|november|december))\b|\b(?:contract|agreement) (?:is|was|has been|has already been|is already|was already) (?:fully |already )?(?:signed|executed|countersigned)\b/i.test(body)
    && !/\b(?:once|when|after|as soon as|until|if) (?:the |our |your )?(?:contract|agreement) (?:is|was|has been)\b|\?\s*$/i.test(body.split(/(?<=[.!?])\s+/).find(x => /\b(?:agreed|signed|executed)\b/i.test(x)) ?? '')) {
    reading.claimsAgreed = true
    reading.claimsPrior = true
    reading.affirms = false
    reading.acceptedOption = null
  }
  if (ctx.phase === 'agreed' && (reading.signals.includes('contract_sent') || /\b(?:our|the brand'?s|legal'?s) (?:own |standard |usual )?(?:influencer |creator |talent )?(?:agreement|contract|template|paperwork|terms|msa)\b/i.test(body))) {
    const beyond: string[] = []
    if (/\b(?:we|the brand|the company|client) (?:will )?(?:own|owns|retain|retains|keep|keeps)\b[^.!?\n]{0,30}\b(?:content|videos?|footage|rights|ip|intellectual property)\b|\bownership\b|\bwork[- ]for[- ]hire\b|\bbuy-?out\b|\bperpetu\w+|\bin perpetuity\b|\bassign(?:s|ment of)? (?:all |the )?(?:rights|ip|copyright)\b|\broyalty[- ]free\b|\bunlimited usage\b|\bworldwide,? (?:irrevocable|perpetual)\b|\birrevocable\b/i.test(body)) beyond.push('ownership of the content or open-ended usage')
    if (/\b(?:can'?t|cannot|may not|must not|not (?:allowed|permitted) to|agree not to|shall not|won'?t be able to) (?:work|partner|collaborate|post|promote)\b[^.!?\n]{0,60}\bfor (?:\d+|a|one|two|three|six|twelve|several) (?:years?|months?|weeks?)\b|\bnon-?compete\b|\bexclusiv\w+\b[^.!?\n]{0,40}\b(?:\d+|one|two|three) years?\b/i.test(body)) beyond.push('a non-compete')
    if (/\bindemni\w+|\bliquidated damages\b|\bpenalt(?:y|ies)\b|\bclaw-?back\b|\bmoral rights\b|\bterminat\w+ (?:at any time|for convenience|without (?:cause|notice))\b/i.test(body)) beyond.push('liability or termination clauses')
    if (beyond.length) {
      reading.contractBeyond = beyond
      if (!/\bbrief\b/i.test(body)) reading.signals = reading.signals.filter(s => s !== 'brief_sent')
    }
  }
  // "I can't find the contract Nora signed. Can you resend?": a copy of the agreement is asked for
  if (ctx.phase === 'agreed' && !reading.questions.some(q => q.category === 'contract')
    && /\b(?:re-?send|send (?:me |us )?(?:over )?(?:another|a(?:nother)? copy of|a fresh)|forward (?:me |us )?(?:a copy of )?)\s*(?:me |us )?(?:the |a |our |that )?(?:signed |final |countersigned )?(?:contract|agreement|paperwork|signed copy)\b|\b(?:can'?t|cannot|couldn'?t|unable to) (?:find|locate|see|open)\b[^.?!\n]{0,30}\b(?:contract|agreement|signed copy)\b[^?!\n]{0,60}\b(?:re-?send|send (?:it|a copy|another)|copy)\b/i.test(body))
    reading.questions.push({ text: 'Can you send the agreement again?', category: 'contract' })
  // "We're back! Campaign is on again. Can we pick up where we left off?": a pause is lifted
  if (ctx.phase === 'agreed' && /\b(?:campaign|project|launch|everything|collab|deal)(?:'s| is| has)? (?:back on|on again|back|live again|resum\w+|unpaused|been unpaused|been approved again)\b|\bwe(?:'re| are) back\b(?! (?:to|in|at|from|on (?:mon|tues|wednes|thurs|fri)))|\bpick (?:this |things |it )?(?:back )?up where we left off\b|\b(?:ready|like|want|good) to resume\b|\bresum(?:e|ing) the (?:campaign|project|collab)\b|\bpause (?:is|has been) lifted\b|\bno longer (?:on hold|paused)\b/i.test(body) && !/\bnot (?:back|resum)|\bwhen (?:we(?:'re| are) back|the campaign (?:is|resumes))|\bonce (?:we|the campaign)\b|\bif (?:we|the campaign)\b/i.test(body)) {
    reading.resumes = true
    reading.questions = reading.questions.filter(q => !/\bpick (?:this |things |it )?(?:back )?up\b|\bleft off\b|\bresume\b|\bcarry on\b|\bcontinue\b/i.test(q.text))
  }
  // "I'm leaving Pebble Pet on Friday. Not sure who's picking this up": a goodbye, with no one to greet yet
  if (!reading.newContact && /\b(?:i'?m|i am|i will be|i'll be) (?:leaving|moving on from|departing|finishing (?:up )?at)\b|\bmy last day\b|\bis my last (?:day|week)\b/i.test(body)) reading.leaving = true
  if (ctx.phase === 'agreed') {
    const sentences = body.split(/(?<=[.!?\n])\s+/)
    // "we don't want the second one. What do we owe you?": stopping partway is the creator's to settle
    const stop = sentences.find(x => PART_CANCEL.test(x))
    if (stop) {
      reading.questions = reading.questions.filter(q => !/\bowe\b/i.test(q.text) && !q.text.includes(stop.trim()))
      reading.questions.push({ text: stop.trim().slice(0, 200), category: 'contract' })
    }
    // "customs maybe need your phone number": a detail only the creator can give
    const phone = sentences.find(x => /\b(?:customs|courier|carrier|dhl|ups|fedex|ems|delivery|shipping|driver)\b[^.?!\n]{0,40}\b(?:phone|contact|mobile|telephone) (?:number|no\.?)\b|\b(?:phone|contact|mobile|telephone) (?:number|no\.?)\b[^.?!\n]{0,40}\b(?:customs|courier|carrier|dhl|ups|fedex|ems|delivery|shipping|driver)\b/i.test(x))
    if (phone && !reading.questions.some(q => /\b(?:phone|mobile|telephone|contact number)\b/i.test(q.text))) reading.questions.push({ text: phone.trim().slice(0, 200), category: 'shipping' })
    // "we changed the name of the product to TrailFit, please use that": an instruction for the content
    const told = sentences.find(x => !/\?/.test(x) && CONTENT_NOTE.test(x))
    if (told && !reading.questions.some(q => q.text.includes(told.trim()))) reading.questions.push({ text: told.trim().slice(0, 200), category: 'content_process' })
  }
  if (ctx.phase !== 'agreed') {
    const sentences = body.split(/(?<=[.!?\n])\s+/)
    const last = ctx.lastProposal ?? []
    // "$10 per 1,000 views, uncapped": a rate per view is not a fee per video
    if (reading.perfPay && /\$\s?\d[\d,.]*\s?(?:per|\/|for every|for each|a) (?:1,?000 |1k |thousand |\d+k? )?views?\b/i.test(body)) {
      reading.feePerVideo = null
      if (reading.terms.totalFee && /views?\b/i.test(reading.terms.totalFee.evidence ?? '')) delete reading.terms.totalFee
      if (!reading.terms.totalFee && reading.intent === 'counter') reading.intent = 'other'
    }
    // "can we pay in three instalments of $433?": a part payment is not the fee, and the schedule is a question
    const inst = /\b(?:in|over|across|into) (?:two|three|four|five|six|\d) (?:equal |monthly |separate )?(?:instal?ments|payments|parts|tranches|chunks)\b(?: of \$?\s?(\d[\d,]*))?/i.exec(body)
    if (inst) {
      const amount = inst[1] ? Number(inst[1].replace(/,/g, '')) : null
      if (amount !== null && reading.terms.totalFee?.value === amount) delete reading.terms.totalFee
      reading.affirms = false
      reading.acceptedOption = null
      if (reading.intent === 'accept' || (reading.intent === 'counter' && !Object.keys(reading.terms).length)) reading.intent = 'question'
      const s = sentences.find(x => x.includes(inst[0])) ?? inst[0]
      reading.questions = reading.questions.filter(q => !q.text.includes(inst[0]))
      reading.questions.push({ text: s.trim().slice(0, 200), category: 'payment' })
    }
    // "ok but only if you delete the videos after 30 days": a condition we cannot weigh goes to the creator
    if (!reading.conditionalYes && last.length && Object.keys(reading.terms).length === 0 && !reading.questions.length) {
      const s = sentences.find(x => ONLY_IF.test(x))
      if (s) {
        reading.conditionalYes = 'condition'
        reading.affirms = false
        reading.acceptedOption = null
        reading.questions.push({ text: s.trim().slice(0, 200), category: 'other' })
      }
    }
    // "I can do $1,300 CAD": our figure in another dollar is not our figure
    if (!reading.conditionalYes && last.length && /\$\s?\d[\d,]*(?:\.\d+)?\s?(?:cad|aud|nzd|sgd)\b|\b(?:cad|aud|nzd|sgd|c\$|a\$|ca\$|au\$)\s?\$?\d[\d,]*|\b\d[\d,]* (?:canadian|australian|new zealand|singapore) dollars\b/i.test(body)
      && (!reading.terms.totalFee || last.some(p => p.fee === reading.terms.totalFee!.value))) {
      reading.conditionalYes = 'currency'
      delete reading.terms.totalFee
      reading.feePerVideo = null
      reading.affirms = false
      reading.acceptedOption = null
      if (reading.intent === 'accept' || reading.intent === 'counter') reading.intent = 'other'
    }
    // "is that $1,300 each or for both?": a question about our figure, not a figure of theirs
    const eachOr = sentences.find(x => /\?/.test(x) && EACH_OR_ALL.test(x))
    if (eachOr && last.length) {
      if (reading.terms.totalFee && last.some(p => p.fee === reading.terms.totalFee!.value)) delete reading.terms.totalFee
      reading.feePerVideo = null
      reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis')
      if (!reading.terms.totalFee) {
        reading.affirms = false
        reading.acceptedOption = null
        reading.intent = 'question'
        reading.questions = reading.questions.filter(q => !EACH_OR_ALL.test(q.text))
        reading.questions.push({ text: eachOr.trim().slice(0, 200), category: 'rates' })
      }
    }
    // "make them 3 minutes each": a length well past a short video is the creator's call
    if (last.length) {
      const s = sentences.find(x => /\b(?:[2-9]|1\d)[- ]?min(?:ute)?s?\b[^.?!\n]{0,12}\b(?:each|long|per video)\b|\b(?:each|videos?|them)\b[^.?!\n]{0,20}\b(?:[2-9]|1\d)[- ]?min(?:ute)?s? (?:long|each|in length)\b/i.test(x))
      if (s && !reading.questions.some(q => /\bmin(?:ute)?s?\b/i.test(q.text))) reading.questions.push({ text: s.trim().slice(0, 200), category: 'content_process' })
    }
    // "$1,000 now and a $500 bonus if the videos hit 100k views": the base is the offer, the bonus is on top
    if (!reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax) {
      const m = /\$\s?(\d[\d,]*)(k\b)?(?: (?:now|upfront|up front|base|flat|guaranteed|fixed|as a base|base fee|flat fee))?,? (?:and|plus|\+|with) (?:a |an |another )?(?:extra |additional |further )?\$\s?\d[\d,]*k?\s(?:\w+\s){0,2}?(?:bonus|on top|more|extra)\b[^.?!\n]{0,60}\b(?:if|when|once|for every|per|should)\b/i.exec(body)
      const n = m ? Number(m[1]!.replace(/,/g, '')) * (m[2] ? 1000 : 1) : 0
      if (m && n >= 50) {
        reading.terms.totalFee = { value: n, evidence: m[0], basis: 'explicit' }
        if (reading.intent !== 'reject') reading.intent = 'counter'
        reading.affirms = false
        reading.acceptedOption = null
        const s = sentences.find(x => x.includes(m[0].slice(0, 12)))
        if (s && !reading.questions.some(q => BONUS_OFFER.test(q.text))) reading.questions.push({ text: s.trim().replace(/\?\s*$/, '.').slice(0, 200), category: 'other' })
      }
    }
    // "please sign the attached NDA before we send the brief": a document to sign is the creator's
    {
      const s = sentences.find(x => /\b(?:sign|signed|signing|complete|return|execute)\b[^.?!\n]{0,40}\b(?:nda|non-?disclosure)\b|\b(?:nda|non-?disclosure)\b[^.?!\n]{0,40}\b(?:sign|signed|attached|first|before|required)\b/i.test(x))
      if (s && !reading.questions.some(q => /\bnda\b|non-?disclosure/i.test(q.text))) reading.questions.push({ text: s.trim().slice(0, 200), category: 'contract' })
    }
    // "Approved on our side. I'm out of office until the 12th, my colleague Jon will sort the contract": a person wrote this
    if (reading.category === 'auto' && reading.affirms && !reading.categoryReasons.some(r => r.includes('bounce'))
      && /^\W*(?:approved|confirmed|agreed|we accept|i accept|accepted|deal|go ahead|all good|that works|works for (?:us|me))\b/i.test(body.trim())
      && /\bmy colleague\b|\bwill (?:sort|handle|take care of|look after|pick (?:it|this) up|send|finali[sz]e)\b/i.test(body)) {
      reading.category = 'deal'
      reading.categoryConfidence = 'low'
    }
  }
  // "another creator is quoting $900 for the same thing. can you match?": their figure is the ask
  if (ctx.phase !== 'agreed' && !reading.terms.totalFee && !reading.feePerVideo && !reading.budgetMax
    && /\b(?:can|could|will|would) (?:you|u|she|maya) (?:match|beat|do (?:it |that |this )?(?:for )?(?:the same|that))\b|\bmatch (?:that|it|them|this|their)\b|\bprice[- ]match\b/i.test(body)) {
    const m = /\b(?:another|other|different|second) (?:[\w-]+ ){0,2}(?:creator|influencer|tiktoker|account|quote|offer)s?\b[^$.!?\n]{0,60}\$\s?(\d[\d,]*(?:\.\d+)?)(k\b)?/i.exec(body)
    const n = m ? parseFloat(m[1]!.replace(/,/g, '')) * (m[2] ? 1000 : 1) : 0
    if (m && n >= 50) {
      reading.terms.totalFee = { value: n, evidence: m[0], basis: 'explicit' }
      if (reading.intent !== 'reject') reading.intent = 'counter'
      reading.affirms = false
      reading.acceptedOption = null
    }
  }
  return reading
}

function readDurations(sentences: Sentence[], reading: Reading): void {
  const found = new Map<DurField, { value: number, sent: Sentence, fresh: boolean }[]>()
  const note = (f: DurField, value: number, sent: Sentence, fresh = false) => found.set(f, [...(found.get(f) ?? []), { value, sent, fresh }])
  const mentioned = new Map<TermKey, Sentence>()

  for (const sent of sentences) {
    const t = sent.text
    // payment terms have their own forms
    const shipping = /\bships?\b|shipping|shipped|delivery (?:takes|time)/.test(t) && !/usage|exclusiv|spark|whitelist|rights/.test(t)
    for (const h of all(/\bnet[\s-]?(\d{1,3})\b/, t)) {
      if (/(?:instead of|rather than|\bfrom|\bnot|\bthan)\s*$/.test(t.slice(0, h.s)) || /^\s(?:becomes|goes to|down to|->)/.test(t.slice(h.e))) continue
      note('netDays', toNum(h.m[1]!), sent)
    }
    if (shipping) continue
    if (/\b(?:has|have|did)\b[^.?!]{0,30}\b(?:worked|partnered|collaborated|done)\b[^.?!]{0,60}\b(?:in|over|during) the (?:last|past)\b/.test(t)) continue
    const durs = scanDurations(t).filter(d => !all(/\bnet[\s-]?\d{1,3}\b/, t).some(n => d.s >= n.s && d.s < n.e + 6))
    const keys = DUR_KEYWORDS.flatMap(([field, re]) => all(re, t).map(h => ({ field, s: h.s, e: h.e })))
    const assigned = new Map<number, DurField>()
    for (let i = 0; i < durs.length; i++) {
      const d = durs[i]!
      if (/(?:\bfrom|instead of|rather than|\bnot|original(?:ly)?|previous(?:ly)?)\s+(?:the\s+)?$/.test(t.slice(0, d.s) + ' ')) continue
      // "and separately asked what 14 days would cost" reports a question; it asks for nothing now
      if (/\b(?:asked|asking|wondered|wondering) (?:what|how much)\s+$/.test(t.slice(0, d.s) + ' ') && /^\s*would cost\b/.test(t.slice(d.e))) continue
      let best: { field: DurField, dist: number } | null = null
      for (const k of keys) {
        if (d.value >= PERPETUAL && !['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'].includes(k.field)) continue
        const dist = gap(d.s, d.e, k.s, k.e, t)
        if (!best || dist < best.dist) best = { field: k.field, dist }
      }
      if (!best || best.dist > 90) continue
      assigned.set(i, best.field)
      const before = t.slice(Math.max(0, d.s - 30), d.s)
      const fresh = /\bto\s*$|\bnow\b|instead|\bextend\w*|\breduc\w*|\bshorten\w*|\bcut\b/.test(before)
      note(best.field, d.value, sent, fresh)
    }
    // "usage rights and whitelisting for 30 days": one duration, joined rights
    const rights = keys.filter(k => ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays'].includes(k.field))
    const have = new Set([...assigned.values()])
    for (const k of rights) {
      if (have.has(k.field)) continue
      if (NEGATED.test(t.slice(Math.max(0, k.s - 40), k.s))) continue
      // "90 days usage, Spark Ads again": asked for, with no length given
      if (/^(?:\s*ads?)?\s+again\b/.test(t.slice(k.e))) continue
      const partner = rights.find(o => o.field !== k.field && have.has(o.field) && /^(?:\s*rights?)?\s*(?:,|and|&|\+|\/|plus|as well as|along with)\s*(?:[\w-]+\s){0,3}$/.test(o.e <= k.s ? t.slice(o.e, k.s) : t.slice(k.e, o.s)))
      if (!partner) continue
      const idx = [...assigned.entries()].find(([, f]) => f === partner.field)![0]
      note(k.field, durs[idx]!.value, sent)
      have.add(k.field)
    }
    // rights asked for with no duration, or explicitly waived
    for (const [key, re] of MISSING_KEYWORDS) {
      for (const h of all(re, t)) {
        const before = t.slice(Math.max(0, h.s - 40), h.s)
        const negated = NEGATED.test(before) || /^non-?/.test(h.m[0])
          // "Exclusivity: none", "Usage - n/a": a line of a brief that says the right is not wanted
          || /^\s*(?:rights?\s*|access\s*)?[:=\u2013-]\s*(?:none|no\b|n\/a|na\b|not (?:required|needed|applicable|necessary)|nil\b|0\b|zero)/.test(t.slice(h.e, h.e + 30))
          // "leave exclusivity out then", "take the usage off"
          || (/\b(?:leav(?:e|ing)|tak(?:e|ing)|keep(?:ing)?|strip(?:ping)?|cut(?:ting)?)\s+(?:the\s+|that\s+|any\s+)?(?:[\w-]+\s)?$/.test(before) && /^\s*(?:rights?\s*|access\s*)?(?:out|off)\b/.test(t.slice(h.e, h.e + 20)))
          || (!sent.isQuestion && /^\s*(?:rights?\s*)?(?:(?:is|are|was|were)\s*(?:not|n't|no longer)|isn't|aren't|wasn't)\s+(?:a must(?:-?have)?|required|needed|necessary|essential|a requirement|a deal ?breaker|a priority|critical|mandatory|that important|important)\b|^\s*(?:rights?\s*)?(?:is|are)\s+(?:optional|(?:a |just a )?nice[- ]to[- ]have)\b|^\s*(?:rights?\s*)?can (?:go|be dropped|be removed|come out)\b/.test(t.slice(h.e)))
        // a refusal is recorded even when the same sentence quotes a duration back ("your quote has Spark Ads for 90 days and I said no Spark Ads")
        // "no changes to the usage rights", "not sure about exclusivity yet", "don't leave the Spark Ads out": the add-on stays
        const kept = /\bno (?:changes?|issues?|problems?|questions?|concerns?|objections?|complaints?) (?:to|with|on|about|regarding|around|from us on)\s+(?:the\s+|our\s+|your\s+)?(?:[\w-]+\s)?$|\bnot (?:sure|certain|decided) (?:about|on|if|whether)\b[^.!?]*$|\b(?:don'?t|do not|never|not going to|won'?t|rather not|no need to) (?:leave|take|drop|remove|cut|skip|strip|forget|touch|change|lose)\b[^.!?]*$/.test(t.slice(Math.max(0, h.s - 60), h.s))
          || /^\s*(?:rights?\s*|access\s*)?(?:stays?|remains?|as (?:quoted|is|agreed|offered))\b/.test(t.slice(h.e, h.e + 30))
        if (kept) continue
        if (have.has(key as DurField) && !(negated && ECHO.test(t))) continue
        if (negated) { note(key as DurField, 0, sent); have.add(key as DurField); continue }
        if (!sent.isQuestion && REQUEST_CUE.test(t.slice(0, h.s)) && !UNDECIDED.test(t) && !mentioned.has(key)) mentioned.set(key, sent)
      }
    }
    // payment timing written as a duration: "paid within 14 days of posting"
    if (/\bpay(?:ment|out)?s?\b|\bpaid\b|invoice/.test(t)) {
      for (const h of all(/(\d{1,3})[\s-]days?\s+(?:payment\s+)?terms/, t)) note('netDays', toNum(h.m[1]!), sent)
    }
  }

  for (const key of ['usageRightsDays', 'sparkAdsDays', 'exclusivityDays', 'turnaroundDays', 'netDays'] as const) {
    const hits = found.get(key) ?? []
    if (!hits.length) {
      const sent = mentioned.get(key)
      if (sent) reading.unresolved.push({ key, kind: 'missing', candidates: [], evidence: sent.orig })
      continue
    }
    // "your quote still lists Spark Ads for 90 days. I do NOT want Spark Ads.": the refusal is theirs, the 90 days is ours
    const refused = hits.some(h => h.value === 0) && hits.filter(h => h.value > 0).every(h => ECHO.test(h.sent.text))
    const values = uniq((refused ? hits.filter(h => h.value === 0) : hits).map(h => h.value))
    const stated = values.filter(v => v > 0)
    // "exclusivity is $750 for 30 days, too much, drop it. No exclusivity.": the waiver comes last and stands
    const lastZero = Math.max(-1, ...hits.filter(h => h.value === 0).map(h => h.sent.index))
    const lastSome = Math.max(-1, ...hits.filter(h => h.value > 0).map(h => h.sent.index))
    if (!refused && lastZero >= 0 && lastZero >= lastSome) {
      reading.terms[key] = { value: 0, evidence: hits.find(h => h.value === 0 && h.sent.index === lastZero)!.sent.orig, basis: 'explicit' }
      continue
    }
    if (stated.length <= 1) {
      reading.terms[key] = { value: stated[0] ?? 0, evidence: hits.find(h => h.value === (stated[0] ?? 0))!.sent.orig, basis: 'explicit' }
      continue
    }
    const fresh = uniq(hits.filter(h => h.fresh).map(h => h.value))
    if (fresh.length === 1) reading.terms[key] = { value: fresh[0]!, evidence: hits.find(h => h.fresh)!.sent.orig, basis: 'inferred' }
    else {
      // "a further 60 days, i.e. 90 days in total instead of 30": the total is the term
      const all = hits.map(h => h.sent.orig).join(' ')
      const tot = stated.filter(v => new RegExp(`\\b${v}\\s?days?(?: of [\\w ]{0,24})?,? (?:in total|total|altogether|overall)\\b|\\btotal of ${v}\\b|\\b${v}\\s?days?(?: in total| total)? instead of\\b`, 'i').test(all))
      if (tot.length === 1) reading.terms[key] = { value: tot[0]!, evidence: hits.find(h => h.value === tot[0])!.sent.orig, basis: 'explicit' }
      else reading.unresolved.push({ key, kind: 'conflict', candidates: stated, evidence: hits[0]!.sent.orig })
    }
  }
}

function readPercents(sentences: Sentence[], reading: Reading, lower: string): void {
  const commission: { value: number, sent: Sentence, old: boolean }[] = []
  const upfront: { value: number, sent: Sentence }[] = []
  for (const sent of sentences) {
    const t = sent.text
    for (const h of all(new RegExp(`(?<![\\w$.])(\\d{1,3}(?:\\.\\d+)?|${W})\\s?(?:%|percent|pct\\b)`), t)) {
      const value = toNum(h.m[1]!)
      const bw = t.slice(Math.max(0, h.s - 50), h.s)
      const aw = t.slice(h.e, h.e + 50)
      if (/^\s?(?:off\b|discount|coupon|code|savings)/.test(aw) || (/(?:save|discount|code|coupon|promo)[^%]{0,15}$/.test(bw) && !/^\s?(?:commission|of (?:each|every|all|net|gross)? ?sales?|on (?:all|every|each)? ?sales?|per sale)/.test(aw))) continue
      // "30% upfront instead of 50%": the second figure is what they are moving away from
      if (/(?:instead of|rather than|\bnot|down from|up from|\bfrom)\s+(?:the\s+|a\s+|any\s+)?$/.test(bw)) continue
      if (/^\s?(?:of (?:the |your )?(?:fee|payment|total|rate|amount|balance|budget|invoice)\s)?(?:on|upon|after|once|when)\s(?:delivery|completion|posting|post|approval|(?:the )?videos?|content|live|final|it)/.test(aw) && !/upfront|up front|up-front|deposit|in advance/.test(aw.slice(0, 20))) {
        // the balance half of a split; the upfront half is read on its own
        if (!/upfront|up front|up-front|deposit|advance|signing/.test(t)) upfront.push({ value: 100 - value, sent })
        continue
      }
      if (/upfront|up front|up-front|deposit|in advance|on signing|at signing|upon signing|before (?:posting|you post|content|the video)|to start|kick-?off|on booking|at booking|prior to|when you sign|on (?:contract )?signature|on contract|at contract|on signing/.test(aw.slice(0, 40)) || /(?:upfront|up front|up-front|deposit|advance)(?: payment)?(?: of| is| to| down to| at|:)?\s*$/.test(bw)) {
        // "is the 50% deposit fixed?" asks about our term; "can you waive the 50% upfront?" asks for none
        if (/\b(?:is|are) (?:the|your|that) [^?]{0,40}\b(?:fixed|negotiable|flexible|firm|required|mandatory|set in stone)\b/.test(t)) continue
        if (/\b(?:waive|drop|skip|remove|scrap|lose) (?:the|that|your) \d+\s?%/.test(t)) { upfront.push({ value: 0, sent }); continue }
        upfront.push({ value, sent })
        continue
      }
      if (/commission|affiliate|rev(?:enue)?[- ]share|of (?:each |every |all |net |gross )?sales?|on (?:all |every |each )?sales?|per sale|\bcomm\b|kickback|open collab|target(?:ed)? collab|shop rate/.test(t) && !/engagement|conversion|growth|increase|margin|of (?:our|the|your) (?:audience|customers|followers|viewers)/.test(bw.slice(-25) + aw.slice(0, 25))) {
        const old = /(?:\bfrom|standard|normal(?:ly)?|usual(?:ly)?|typical(?:ly)?|public|open[- ](?:collab|plan)|default|regular|base|other (?:shops|brands|sellers|stores)|instead of|rather than|up from|was|current(?:ly)?)\s+(?:[\w-]+\s){0,3}(?:is\s|of\s|at\s|:\s?)?$/.test(bw)
          || /bonus|if (?:you|the|your)|tier|after \d|once you|top performer/.test(bw + aw)
        commission.push({ value, sent, old })
      }
    }
    // "if the upfront comes down from 50% to 30%"
    const fromTo = /(?:upfront|up front|up-front|deposit|advance)\b[^.!?]{0,40}\bfrom \d{1,3}\s?% (?:down |up )?to (\d{1,3})\s?%/.exec(t)
    if (fromTo) { upfront.push({ value: Number(fromTo[1]), sent }); continue }
    if (/your terms|you (?:asked|mentioned|proposed|said|wanted)|you're asking/.test(t) && /upfront|up front|advance/.test(t) && !/\d\s?%/.test(t)) continue
    if (/\bhalf\b[^.]{0,25}(?:upfront|up front|up-front|in advance|now|on signing|before|when you sign|at signing|to start)|50\s?\/\s?50|(?:upfront|up front|deposit)[^.]{0,15}\bhalf\b/.test(t)) upfront.push({ value: 50, sent })
    else if (/(?:full(?:y)?|100%|entire|all)\s(?:payment\s|amount\s|fee\s)?(?:paid\s)?(?:upfront|up front|up-front|in advance)|paid in full (?:upfront|before|in advance|on signing)|(?:whole (?:thing|amount|fee)|everything|all of it|the lot) (?:upfront|up front|in advance)/.test(t) && !/\bthe (?:full|whole|entire) (?:upfront|up front|deposit)\b|\btotal paid\b/.test(t)) upfront.push({ value: 100, sent })
    else if (/\b(?:no|without (?:a|any)|skip the|waive the|drop the) (?:deposit|upfront payment|advance payment)\b/.test(t) && !/\?\s*$/.test(t)) upfront.push({ value: 0, sent })
    else if (/(?:in full|full payment|full amount|entire (?:fee|amount|payment)|\bfull \$?\d[\d,.]*k?)\s(?:\w+\s){0,3}?(?:after|upon|on|once|when)\s|\b(?:no|without (?:a|any)|skip the|waive the|drop the) (?:deposit|upfront payment|advance)\b|\bpay(?:ment)? (?:on|at) (?:go-?live|delivery|completion)\b|(?:payment|paid|pay(?: you)?|payout)\s(?:is\s|will be\s|comes\s|made\s|sent\s|released\s|issued\s)?(?:\w+\s)?(?:after|upon|once)\s(?:posting|the (?:video|content|post)s? (?:is|are|goes?|go) live|completion|delivery|content is live|approval|it goes live|you post|the campaign)/.test(t)
      && !/within|net\s?\d|once it (?:lands|arrives|clears|reaches)|as paid in full/.test(t)) upfront.push({ value: 0, sent })
  }
  const live = commission.filter(c => !c.old)
  const cVals = uniq((live.length ? live : commission.filter(c => !/bonus|tier/.test(c.sent.text))).map(c => c.value))
  // "ok fine, cash it is": the commission idea is withdrawn
  if (!cVals.length && /\bcash it is\b|\bcash only\b|\bno commission\b|(?:forget|drop|skip|scrap) (?:the )?commission|flat fee only|just (?:a )?flat fee/.test(sentences.map(x => x.text).join(' '))) reading.terms.commissionPct = { value: 0, evidence: '', basis: 'explicit' }
  if (cVals.length === 1) reading.terms.commissionPct = { value: cVals[0]!, evidence: commission.find(c => c.value === cVals[0])!.sent.orig, basis: 'explicit' }
  else if (cVals.length > 1) reading.unresolved.push({ key: 'commissionPct', kind: 'conflict', candidates: cVals, evidence: commission[0]!.sent.orig })
  // a stated percentage outranks a turn of phrase ("30% upfront ... pay more after delivery")
  const exact = upfront.filter(u => /\d\s?(?:%|percent)/.test(u.sent.text) && u.value > 0 && u.value < 100)
  const uVals = uniq((uniq(exact.map(u => u.value)).length === 1 ? exact : upfront).map(u => u.value))
  if (uVals.length === 1) reading.terms.upfrontPct = { value: uVals[0]!, evidence: upfront[0]!.sent.orig, basis: 'explicit' }
  else if (uVals.length > 1) reading.unresolved.push({ key: 'upfrontPct', kind: 'conflict', candidates: uVals, evidence: upfront[0]!.sent.orig })
  void lower
}

function readMoney(sentences: Sentence[], reading: Reading, ctx: ReadContext, gifted: boolean, lower: string, echoes: number[]): void {
  const mentions = sentences.flatMap(scanMoney)
  const videos = reading.terms.videos?.value ?? ctx.knownVideos
  const lives = reading.terms.liveStreams?.value ?? null
  const deliverables = (videos ?? 0) + (lives ?? 0)

  // product value: only when they are giving product to the creator
  const product = uniq(mentions.filter(m => m.role === 'product').map(m => m.value))
  const withGift = uniq(mentions.filter(m => m.role === 'product' && GIFTED.test(m.sent.text)).map(m => m.value))
  const productValue = withGift.length === 1 ? withGift[0]! : product.length === 1 && !withGift.length ? product[0]! : null
  if (gifted && productValue !== null) {
    reading.terms.productValue = { value: productValue, evidence: mentions.find(m => m.role === 'product' && m.value === productValue)!.sent.orig, basis: withGift.length ? 'explicit' : 'inferred' }
  }

  // after agreement, money named while talking about invoices, bank transfers, the deposit or the balance is
  // bookkeeping on the agreed fee, not a new offer
  if (ctx.phase === 'agreed') {
    for (const m of mentions) {
      if (m.role !== 'fee') continue
      const st = m.sent.text
      if (/\b(?:invoices?|bank|swift|wire|transfer\w*|deposit|upfront|up front|balance|remaining|remainder|outstanding|receipt|reference|owed?|owing)\b/.test(st)
        && !/\b(?:sent|paid|pay(?:ing|s)?|went out|gone out|wired|transferred|settled|released|pushed|cleared|remitted)\b/.test(st)
        && !/\b(?:chang\w+|increas\w+|rais\w+|lower\w*|reduc\w+|discount|new (?:price|fee|total|rate)|budget|can you do|could you do|would you do|we (?:can|could) (?:do|pay|offer)|add(?:ing)?|more videos?|another video|renegotiat\w+)\b/.test(st)) m.role = 'ignore'
    }
  }
  const ourFees = new Set((ctx.lastProposal ?? []).map(p => p.fee))
  for (const m of mentions) if (m.role === 'optionRef') m.role = ourFees.has(m.value) ? 'echo' : 'fee'
  // one of our own prices inside a question about what it covers is a reference to our offer, not theirs
  for (const m of mentions) if (m.role === 'fee' && ourFees.has(m.value) && m.sent.isQuestion && /\b(?:includes?|included|covers?|comes? with|whether|does (?:that|the|this|it)|(?:your |the )?(?:best|lowest|final|firmest)\b|firm\b|negotiable|flexib\w+|any (?:room|wiggle room|movement)|set in stone)\b/.test(m.sent.text)) m.role = 'echo'
  let fees = mentions.filter(m => m.role === 'fee')
  // a number that only repeats one of our own prices is a reference, not an offer, when they also give their own
  if (ctx.lastProposal && fees.length > 1) {
    const ours = new Set(ctx.lastProposal.map(p => p.fee))
    const own = fees.filter(m => !ours.has(m.value))
    if (own.length) fees = own
  }
  if (ctx.lastProposal) {
    const ours = new Set(ctx.lastProposal.map(p => p.fee))
    fees = fees.filter(m => !(ours.has(m.value) && /more than|beyond|too (?:high|much|steep|expensive)|can't|cannot|won't|over (?:our|the|what)|above|out of|not (?:able|possible|doable|in|going|gonna|paying|happening|happen|feasible|realistic|workable)|unfortunately|is over\b|n't\b|\bcant\b|\bwont\b|\bno way\b|\bdoubt\b|\bnever\b|\bunable\b|\bimpossible\b/.test(m.sent.text)))
  }
  echoes.push(...mentions.filter(m => m.role === 'echo').map(m => m.value))
  reading.misquote = ourFees.size > 0 && mentions.some(m => m.role === 'echo' && !ourFees.has(m.value) && /\byou (?:quoted|said|offered|proposed)\b|\byour (?:quote|price|offer|proposal) (?:of|was|is)\b/.test(m.sent.text))
  const retainer = mentions.find(m => m.role === 'retainer')
  if (retainer && !fees.length) {
    const term = /(?:for|over|across)\s+(?:the\s+|a\s+)?(?:next\s+|first\s+|period of\s+)?(\d{1,2}|two|three|four|five|six|twelve)[\s-]months?|(\d{1,2}|two|three|four|five|six|twelve)[\s-]month\b/.exec(lower)
    const monthly = /^\s?(?:\/\s?|per\s|a\s|each\s)(?:month|mo\b)/.test(retainer.sent.text.slice(retainer.e))
    if (term && monthly) reading.terms.totalFee = { value: retainer.value * toNum((term[1] ?? term[2])!), evidence: retainer.sent.orig, basis: 'inferred' }
    else reading.unresolved.push({ key: 'totalFee', kind: 'ambiguous', candidates: [retainer.value], evidence: retainer.sent.orig })
    return
  }
  if (!fees.length) return

  const ranges = fees.filter(m => m.hi !== null)
  if (ranges.length) {
    const hi = Math.max(...ranges.map(r => r.hi!))
    const r = ranges[0]!
    const per = r.basis === 'perVideo'
    if (!per || videos) {
      reading.budgetMax = { value: per ? hi * videos! : hi, evidence: r.sent.orig, basis: per || r.basis !== 'unknown' || deliverables <= 1 ? 'explicit' : 'inferred' }
    } else {
      reading.unresolved.push({ key: 'totalFee', kind: 'range', candidates: [r.value, hi], evidence: r.sent.orig })
    }
    fees = fees.filter(m => m.hi === null)
    if (!fees.length) return
  }

  // if they revise within the message, the revised number is the offer
  const fresh = fees.filter(m => m.fresh)
  if (fresh.length && uniq(fees.map(m => m.value)).length > 1 && uniq(fresh.map(m => m.value)).length === 1) {
    const keep = fees.filter(m => m.value === fresh[0]!.value || m.basis !== fresh[0]!.basis)
    reading.unexplainedMoney.push(...uniq(fees.filter(m => !keep.includes(m)).map(m => m.value)))
    fees = keep
  }

  // "our maximum is 2,000 ... proposal: ... for 1,900": the ceiling frames the offer, and the offer is the lower figure
  {
    const cap = fees.filter(m => m.budget)
    const offer = fees.filter(m => !m.budget)
    if (cap.length === 1 && offer.length && uniq(offer.map(m => m.value)).length === 1 && offer[0]!.value < cap[0]!.value && (offer[0]!.basis === cap[0]!.basis || offer[0]!.basis === 'unknown' || cap[0]!.basis === 'unknown' || cap[0]!.basis === 'total' || cap[0]!.basis === 'totalLabel') && offer[0]!.basis !== 'perVideo' && /\b(?:propos\w+|offer\w*|for|at)\b[^.?!]{0,40}$/.test(offer[0]!.sent.text.slice(0, offer[0]!.s))) fees = offer
  }
  const perVideo = uniq(fees.filter(m => m.basis === 'perVideo').map(m => m.value))
  const perLive = uniq(fees.filter(m => m.basis === 'perLive').map(m => m.value))
  const totals = uniq(fees.filter(m => m.basis === 'total' || m.basis === 'totalLabel').map(m => m.value))
  const unknown = uniq(fees.filter(m => m.basis === 'unknown').map(m => m.value))
  const ev = (v: number) => (fees.find(m => m.value === v) ?? fees[0]!).sent.orig
  const conflict = (candidatesIn: number[]) => {
    let candidates = candidatesIn
    // "= $350 more ($2,900 total vs $2,550)? Can you do it for $300, i.e. new total $2,850": the one called the new total is the offer
    const named = uniq(fees.filter(m => candidates.includes(m.value) && /\bnew total\s*(?:of|is|would be|will be|:|=)?\s*\$?\s?$/.test(m.sent.text.slice(0, m.s))).map(m => m.value))
    if (named.length === 1) { reading.terms.totalFee = { value: named[0]!, evidence: ev(named[0]!), basis: 'explicit' }; return }
    const deltas = new Set(fees.filter(m => /\b(?:the extra|an extra|the missing|the additional|gone up by|went up by|up by|down by|a difference of|the difference of|an increase of|increase of|short by)\s*\$?\s?$/.test(m.sent.text.slice(0, m.s))).map(m => m.value))
    const real = candidates.filter(v => !deltas.has(v))
    if (deltas.size && real.length === 1) { reading.terms.totalFee = { value: real[0]!, evidence: ev(real[0]!), basis: 'explicit' }; return }
    if (deltas.size && real.length > 1) candidates = real
    reading.unresolved.push({ key: 'totalFee', kind: 'conflict', candidates, evidence: ev(candidates[0]!) })
  }
  const setTotal = (value: number, evidence: string, basis: 'explicit' | 'inferred') => {
    reading.terms.totalFee = { value, evidence, basis }
    const b = fees.find(m => m.budget)
    if (b) reading.budgetMax = { value: b.basis === 'perVideo' && videos ? b.value * videos : value, evidence: b.sent.orig, basis }
  }

  if (perVideo.length > 1 || perLive.length > 1 || totals.length > 1) return conflict([...perVideo, ...perLive, ...totals])

  if (perVideo.length === 1 || perLive.length === 1) {
    const pv = perVideo[0]
    const pl = perLive[0]
    if (pv !== undefined) reading.feePerVideo = { value: pv, evidence: ev(pv), basis: 'explicit' }
    const computable = (pv === undefined || videos) && (pl === undefined || lives)
    const computed = computable ? (pv ?? 0) * (videos ?? 0) + (pl ?? 0) * (lives ?? 0) : null
    const stated = totals[0] ?? (unknown.length === 1 ? unknown[0] : undefined)
    if (unknown.length > 1) return conflict([...perVideo, ...unknown])
    if (computed === null) {
      if (totals.length === 1) {
        setTotal(totals[0]!, ev(totals[0]!), 'explicit')
        const n = pv ? totals[0]! / pv : 0
        if (pl === undefined && !reading.terms.videos && Number.isInteger(n) && n >= 1 && n <= 20) reading.terms.videos = { value: n, evidence: ev(pv!), basis: 'inferred' }
      }
      return
    }
    if (stated !== undefined && stated !== computed) {
      // a per-unit rate next to a different total: one of them is not what we think
      if (stated === pv || stated === pl) return setTotal(computed, ev(stated), 'explicit')
      return conflict([computed, stated])
    }
    return setTotal(computed, ev((pv ?? pl)!), 'explicit')
  }

  if (totals.length === 1) {
    const others = unknown.filter(v => v !== totals[0])
    if (others.length) reading.unexplainedMoney.push(...others)
    const label = fees.find(m => m.value === totals[0])!.basis === 'totalLabel'
    return setTotal(totals[0]!, ev(totals[0]!), label && deliverables > 1 ? 'inferred' : 'explicit')
  }

  if (unknown.length > 1) return conflict(unknown)
  if (unknown.length === 1) {
    const v = unknown[0]!
    const sameSize = (ctx.lastProposal ?? []).filter(p => p.videos === deliverables)
    const ourMax = ctx.lastProposal?.length ? Math.max(...(sameSize.length ? sameSize : ctx.lastProposal).map(p => p.fee)) : null
    // they are bargaining us down: a figure that would beat our own price if it were per video is the total
    if (deliverables > 1 && ourMax !== null && v * deliverables > ourMax) return setTotal(v, ev(v), 'inferred')
    if (deliverables > 1 && /\btogether\b|\bnot (?:for )?each\b|\bnot per\b|\baltogether\b|\ball[- ]in\b|\bfor (?:both|all|the (?:two|three|four|pair|lot|whole))\b|\bin total\b/i.test(ev(v))) return setTotal(v, ev(v), 'explicit')
    // "our budget is $1500" for two videos: a budget is what they have for the whole thing
    if (deliverables > 1 && /\bbudget\b/i.test(ev(v)) && !/\bper\b|\beach\b|\bapiece\b|\/\s?(?:video|vid|post)|\ba (?:video|vid|piece|post|clip)\b/i.test(ev(v))) return setTotal(v, ev(v), 'inferred')
    if (deliverables > 1) {
      reading.unresolved.push({ key: 'feeBasis', kind: 'ambiguous', candidates: [v, v * deliverables], evidence: ev(v) })
      return
    }
    // one deliverable: per-video and total are the same thing. No count yet: read as the total, to be confirmed.
    return setTotal(v, ev(v), deliverables === 1 ? 'explicit' : 'inferred')
  }
}

const ASK_CUE = /still (?:need|waiting on|waiting for|missing) (?:a |the |that |your |her |maya's )?(?:shipping |mailing )?address|(?:could|can|would|will) you (?:please |also |kindly )?(?:send|share|tell|provide|let|confirm|forward)|please (?:send|share|provide|confirm|forward|let (?:me|us) know)|(?:send|share|forward) (?:me|us|over|across|through) (?:your|a|the|some)|let (?:me|us) know (?:your|what|how|if|whether|which)|(?:i|we)(?:'d| would) (?:need|like|love) to (?:know|see|understand|get)|(?:i|we) (?:need|require)(?: to (?:know|see))? your|curious (?:about|what|how|if)|wondering (?:about|what|how|if|whether)/

/** "Are you a bot?" is always answered, and answered truthfully. */
export const BOT_Q = /\b(?:a |an )?(?:bot|robot|chat ?bot|chatgpt|gpt|\bai\b|a\.i\.|automated|auto-?reply|auto-?responder|machine|real (?:person|human)|actual (?:person|human)|human)\b/

function readQuestions(sentences: Sentence[], reading: Reading, agreed = false): void {
  const seen = new Set<QuestionCategory>()
  let inList = false
  const texts = new Set<string>()
  // "how many revisions do we get, and is the deposit refundable?" asks two things
  const parts: Sentence[] = []
  for (const s of sentences) {
    const split = s.isQuestion ? s.orig.split(/[,;]?\s+(?:and|also|plus)\s+(?=(?:is|are|can|could|do|does|did|will|would|what|when|how|who|which|should)\s)/i) : [s.orig]
    if (split.length > 1 && split.every(p => p.trim().split(/\s+/).length >= 3)) for (const p of split) parts.push({ ...s, orig: p.trim() })
    else parts.push(s)
  }
  for (const p of parts) if (p.isQuestion) p.orig = p.orig.replace(/^\s*\((?:\d|[a-h])\)\s+/i, '').replace(/^[^:?]{0,30}\b(?:still open|unanswered|outstanding|again)\s*:\s*(?=\S)/i, '')
  let lastPlain = ''
  for (const s of parts) {
    const t = s.orig.toLowerCase()
    const bullet = /^\s*(?:[-*•·]|\d+[.)])\s/.test(s.orig)
    const asks = ASK_CUE.test(t)
    // "does she do lives or no" is a question with or without the mark
    const plainQuestion = /^(?:and |also |so |but )?(?:does|do|can|could|would|will|is|are) (?:she|maya|you|u)\b.*\b(?:or no|or not|yes or no)\W*$/.test(t.trim())
      || /^(?:and |also |so |but )?(?:does|do|can|could|would|will|is|are) (?:she|maya|you|u|we|it|that|there)\b.*\b(?:or is (?:that|it) (?:extra|(?:a |an )?(?:diff\w*|separate|another|extra|new) \w+)|or what)\W*$/.test(t.trim())
      || /^(?:and |also |so |but )?is (?:that|this) (?:our|the|my|a|one of)\b.*\brevision/.test(t.trim())
      || (/^(?:and |also |so |but |ok |okay )*(?:whats|what's|what is|where should|where do|where can|how much|how many|how long|when will|when do|when does|when can|whens|when's|when is|when are|wheres|where's|where is|where do|where to|who do|who should|which platform|what would|what wld|what will|what does|what do|how does|how do|when would|when wld|when could|when should)\b/.test(t.trim()) && t.trim().length <= 110)
      || /(?:^|, )(?:and |also |so |but |no,? |nah,? )?(?:i was |i am |i'm |im |was |we were |we are )?(?:just |only )?(?:asking|wondering) (?:if|whether)\b/.test(t.trim())
      || /\bi (?:also )?asked (?:if|whether|when|about|how|what)\b/.test(t)
      || (/\b(?:wants?|needs?|would like|is asking|are asking|asked me|keen) to know (?:if|whether|when|how|what|who)\b|\b(?:is|are) asking (?:if|whether)\b/.test(t) && !/\$\s?\d/.test(t) && t.trim().length <= 200)
      || /\b(?:i|we) (?:also )?asked\b[^.?!]{0,40}\b(?:is (?:it|that|this)|are (?:they|these|those)|if|whether|when|what|how|who|which)\b/.test(t)
      || /\bis (?:that|this|it) per (?:video|vid)\b/.test(t)
      || (/^(?:and |also |so |but |ok |okay |k |oh |btw )*(?:can|could|does|do|will|would|is|are|did|has|have) (?:maya|she|we|you|i|it|there)\b/.test(t.trim()) && t.trim().length <= 140 && !/\$|\b\d{3,}\b/.test(t))
      || /\b(?:when do|when will|when are) (?:the )?drafts?\b|\baddress (?:pls|please|plz)\b|\b(?:still )?(?:need|dunno|don'?t know|no idea) (?:the |when |where )[^.?!]{0,30}\b(?:address|drafts?)\b/.test(t)
    if (!s.isQuestion && !plainQuestion) {
      // "Here the data for the agreement: Legal name: ..." hands details over; it asks nothing
      if (/\b(?:legal name|company name|signer|signatory|billing e-?mail|signer e-?mail)\s*(?:is\b|:)/i.test(s.orig)) { lastPlain = s.orig; continue }
      const listed = inList && bullet
      if (!bullet) inList = asks && /:\s*$/.test(s.orig)
      // "Please confirm these dates are OK.", "Kindly advise who pays the duty": a request for an answer, whatever it is about
      const polite = /^\s*(?:[-*•·]\s*|\d+[.)]\s*|\(?[a-h]\)\s*)?(?:(?:so |and |also )?(?:please|kindly|pls) (?:also )?(?:confirm|tell (?:me|us)|advise|let (?:me|us) know|clarify|explain)|(?:could|can|would) you (?:please |kindly )?(?:confirm|tell (?:me|us)|advise|clarify))\b/i.test(s.orig)
      // a bonus on top, or extra posts on another platform, offered in a plain sentence: it gets an answer like a question would
      if ((BONUS_OFFER.test(s.orig) || offPlatform(t) || SHIP_DELAY.test(t) || (!agreed && DEADLINE_STATED.test(t) && !/\b(?:check|confirm|speak|talk|discuss|run (?:it|this|that)|get (?:sign[- ]?off|approval|an answer))\b[^.!?\n]{0,30}\b(?:with|by|past|from)\b/.test(t))) && t.trim().length <= 260 && !reading.questions.some(q => q.text.includes(s.orig))) {
        reading.questions.push({ text: s.orig, category: 'other' })
        lastPlain = s.orig
        continue
      }
      // "finance asked for a breakdown of the fee": a request passed on in a plain sentence
      if (!agreed && /\b(?:ask(?:ed|ing|s)?|need(?:s|ed)?|want(?:s|ed)?|require(?:s|d)?|request(?:ed|ing|s)?) (?:for |to see |us for |me for )?(?:a |an |the )?(?:\w+ )?(?:breakdown|itemi[sz]ed (?:quote|invoice|list)|line items?)\b/i.test(s.orig) && !/\$\s?\d/.test(s.orig) && s.orig.length <= 200 && !reading.questions.some(q => q.text.includes(s.orig))) {
        reading.questions.push({ text: s.orig, category: 'rates' })
        lastPlain = s.orig
        continue
      }
      if (/\b(?:needs?|requires?|is asking for|are asking for|wants?|will need|has asked for|have asked for|asked for|waiting (?:on|for))\b[^.?!]{0,25}\b(?:a |an |the |your )?(?:signed |completed |filled[- ](?:in|out) )?(?:w-?9|w-?8 ?\w*|tax form|vendor (?:form|registration|onboarding form)|supplier form|1099 (?:info|details|form))\b/i.test(s.orig) && !/\b(?:do|does|will|would) (?:you|we)\b[^.?!]{0,20}\bneed\b/i.test(s.orig) && !reading.questions.some(q => q.text.includes(s.orig))) {
        reading.questions.push({ text: s.orig, category: 'payment' })
        lastPlain = s.orig
        continue
      }
      // "please send a receipt showing $2,550.00 received, and a W-9 for the payee": paperwork asked for without a question mark
      if (/\b(?:please|kindly|pls|can you|could you|need you to)\b[^.?!]{0,20}\b(?:send|provide|share|issue|forward|email)\b[^.?!]{0,80}\b(?:receipt|paid invoice|w-?9|tax form|vendor form)\b/i.test(s.orig) && !reading.questions.some(q => q.text.includes(s.orig))) {
        const parts = /\bw-?9\b|tax form|vendor form/i.test(s.orig) && /\breceipt\b|paid invoice/i.test(s.orig) ? [s.orig.replace(/,? and (?:a |the )?(?:w-?9|tax form|vendor form)[^.?!]*/i, ''), 'A W-9 for the payee'] : [s.orig]
        for (const text of parts) reading.questions.push({ text, category: 'payment' })
        lastPlain = s.orig
        continue
      }
      if (polite && !listed && (!asks || !Q_CATEGORIES.some(([, re]) => re.test(t))) && !/\bconfirm (?:and|so|then)\b|\b(?:confirm|advise) (?:receipt|when received)\b/i.test(t) && !/\$\s?\d/.test(t) && t.trim().split(/\s+/).length >= 5 && !reading.questions.some(q => q.text.includes(s.orig))) {
        const refers = /\b(?:these|those|this|that|it)\b/.test(t) && lastPlain && lastPlain.length <= 200
        const cat = Q_CATEGORIES.find(([, re]) => re.test(t.replace(/\S+@\S+/g, ' ')))?.[0] ?? 'other'
        reading.questions.push({ text: refers ? `${lastPlain} ${s.orig}` : s.orig, category: cat })
      }
      lastPlain = s.orig
      if (!asks && !listed) continue
      const cats = Q_CATEGORIES.filter(([, re]) => re.test(t)).map(([c]) => c).filter(c => c !== 'contract' || /\bnda\b|terms/.test(t))
      for (const category of cats.slice(0, listed ? 3 : 2)) {
        if (seen.has(category) || /\$\s?\d/.test(t)) continue
        seen.add(category)
        reading.questions.push({ text: s.orig, category })
      }
      continue
    }
    inList = false
    if (PLEASANTRY.test(t)) continue
    const hasMoney = /\$\s?\d|\d\s?(?:usd|dollars|%)|\b\d{2}\s?\/\s?\d{2}\b/.test(t) || /\b\d(?:\.\d{1,2})?k\b(?!\s?(?:followers|views|subs))/.test(t) || /\b\d{3,}\b/.test(t.replace(/\b\d{3,}\s?(?:k\b|followers|views|subs|orders)/g, ''))
    const reportAsk = /\b(?:screenshots?|analytics|insights|results|numbers|report\w*)\b/.test(t) && /\b(?:after|post-?campaign|\d+[- ]day|once (?:it|they|the \w+) (?:is|are|go|goes) live|you mentioned|you promised|send (?:us|me|over)|could we get|can we get|share)\b/.test(t) && !/\b(?:media kit|before we|recent|average|typical|usual)\b/.test(t)
    const category = reportAsk ? 'other' : /how long (?:would|will|should|are|is|do) (?:the|each|a|her|your) (?:videos?|clips?|tiktoks?)\b/.test(t) ? 'content_process' : /how many (?:people|viewers) (?:\w+ ){0,2}watch|\bviewers\b/.test(t) ? 'stats' : /how many followers|follower count|size of (?:her|your|the) (?:audience|following)/.test(t) ? 'stats' : /who (?:signs|will sign|is signing)|legal name/.test(t) ? 'contract' : Q_CATEGORIES.find(([, re]) => re.test(t.replace(/\S+@\S+/g, ' ')))?.[0] ?? 'other'
    const aboutRevisions = /revisions?|rounds? of (?:edits|changes)/.test(t) && /includ|come with|cover/.test(t)
    // "what if we commit to a second campaign in June - would that get us to $2,400?": a promise of later work offered for a lower price now
    if (!agreed && /\b(?:commit\w*|sign(?:ing)? up|guarantee\w*|promis\w+) (?:to |you )?(?:a |an |another |more |\d |two |three )?(?:second |2nd |more |further |future |follow-?up |repeat )?(?:campaigns?|deals?|collab\w*|bookings?)\b/.test(t) && /\b(?:would|could|does|can|will) (?:that|it|this|you)\b|\bdiscount|\bbetter (?:rate|price)\b/.test(t)) { reading.questions.push({ text: s.orig, category: 'rates' }); continue }
    // "Can we get a receipt?": paperwork for a payment, asked for in a few words
    if (/\b(?:receipt|paid invoice|proof of payment|payment confirmation)\b/.test(t) && /^\W*(?:and |also |so |ok |okay )*(?:can|could|would|will|may|do|is it possible)\b/.test(t.trim()) && !reading.questions.some(q => q.text === s.orig)) { reading.questions.push({ text: s.orig, category: 'payment' }); seen.add('payment'); continue }
    // "is the 50% deposit negotiable?" asks about our term; it is a question for the creator, not an offer
    if (/\b(?:deposit|upfront|up front)\b[^?]*\b(?:negotiable|flexible|fixed|firm|required|mandatory|set in stone)\b/.test(t)) { reading.questions.push({ text: s.orig, category: 'payment' }); continue }
    // "Has the $787.50 deposit arrived?" asks whether money came in; only the creator can say
    if (/\b(?:has|have|did|can you confirm|could you confirm)\b[^?]{0,50}\b(?:deposit|payment|transfer|wire|money|funds)\b[^?]{0,30}\b(?:arrived?|landed|come through|came through|been received|received|reached|shown up|show up|cleared|gone through|go through)\b/.test(t)) { reading.questions.push({ text: s.orig, category: 'payment' }); seen.add('payment'); continue }
    const charge = /\b(?:portion|split|breakdown)\b[^?]{0,60}\$|\byes or no\b|\b(?:being|be|get|getting|been) charged\b|\bcharging (?:me|us)\b|\bis there (?:a|an|any) (?:\w+ )?discount\b|\bnegotiable\b|\b(?:offer|give|do|have) (?:a |an |any )?(?:\w+ )?discount\b|\bdiscount (?:for|if)\b/.test(t)
    const whatFor = /\bwhat (?:do|would|will|does) (?:we|i|u|you|that|it|one|the brand) (?:actually |really |even )?(?:get|receive|include|cover)\b|\bwhat(?:'?s| is) (?:actually )?included\b/.test(t)
    if (/\b(?:duet|stitch|green ?screen|voice ?over|unboxing|grwm|get ready with me|tutorial|skit|testimonial|trending (?:sound|audio)|slideshow|photo ?dump|asmr|pov)\b/.test(t) && /^\W*(?:and |also |so |but |actually,? |ok |okay )*(?:can|could|would|will|is it possible)\b/.test(t.trim()) && !/\$\s?\d/.test(t)) { reading.questions.push({ text: s.orig, category: 'content_process' }); continue }
    const audienceOffer = /\b(?:mention|include|say|plug|promote|call out)\b[^?]{0,40}\b(?:discount|promo|coupon|sale|launch offer)\b[^?]{0,40}\b(?:in|on|during) (?:the |your |each )?(?:video|videos|caption|content|post)/.test(t)
    if (hasMoney && !charge && !audienceOffer && !offPlatform(t) && category !== 'shipping' && category !== 'payment' && !aboutRevisions && !whatFor && !/\b(?:tax(?:es)?|vat|gst)\b[^?]{0,30}\b(?:on top|extra|added|included|includ\w+)\b|\b(?:includ\w+|plus|excl\w*|on top)\b[^?]{0,20}\b(?:tax(?:es)?|vat|gst)\b/.test(t)) continue
    if (category === 'other' && CHASE_Q.test(t)) continue
    // "not totally sure what yet, maybe a couple of videos??" floats an idea; it asks nothing
    // "maybe stuff for ads later??" floats paid ads: it is told how that works
    if (/\b(?:maybe|perhaps|possibly)\b[^?]{0,40}\?+\s*$/.test(t) && /\bads?\b|\bboost/.test(t) && !/\d/.test(t)) { reading.questions.push({ text: s.orig, category: 'usage_rights' }); continue }
    if (category === 'other' && /\b(?:maybe|perhaps|possibly)\b[^?]{0,40}\?+\s*$/.test(t) && !/^(?:and |so |but |also )*(?:(?:what|when|how|who|which|where)\b|(?:can|could|do|does|is|are|will|would|should) (?:you|u|she|maya|we|it|that|this|there)\b)/.test(t.trim())) continue
    // a row of a table with a blank to fill ("Now: 2 videos | 30 days usage | ?") is part of the offer, not a question
    if ((s.orig.match(/\|/g) ?? []).length >= 2) continue
    // exasperation, not a question: "do you people actually want the deal or not?"
    if (/\bnot what i asked\b|^\W*(?:and |so )?is there or not\W*$|^\W*(?:and )?did (?:you|u) (?:even )?(?:see|read|get) (?:that |what )?(?:i|my|we)\b/.test(t.trim())) continue
    if (category === 'other' && /\bor not\?|\bor what\?|are you (?:even |still |actually )?(?:there|serious|interested|listening|reading)|(?:is )?any(?:one|body) (?:there|home)|^\W*(?:hello|seriously|really)\W*$/.test(t)) continue
    // "Could you answer those, please?" points at something else and carries nothing itself
    if (t.split(/\s+/).length <= 7 && /\b(?:those|these|them)\b/.test(t) && !/\b(?:videos?|rates?|terms|dates?)\b/.test(t)) continue
    // "Our CEO wants to see the script before you film. Is that possible?": the question is the sentence before it
    if (/^\W*(?:and |so |but )?(?:is|would) (?:that|this|it) (?:be )?(?:possible|doable|feasible|an option|something (?:you|u) (?:can|could) do)\W*$/.test(t.trim()) && lastPlain && lastPlain.length <= 200
      && !/\d|usage|exclusiv|spark|whitelist|rights|discount|budget|price|rate|\bfee\b|\bpay/i.test(lastPlain) && !texts.has(lastPlain)) {
      texts.add(lastPlain)
      const cat = Q_CATEGORIES.find(([, re]) => re.test(lastPlain.toLowerCase()))?.[0] ?? 'other'
      reading.questions.push({ text: `${lastPlain} ${s.orig}`, category: cat })
      continue
    }
    // not a question at all, or one with nothing in it to answer ("Which is it?", "Would we need it?")
    const words = t.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, '').trim().split(/\s+/)
    const startsAsQuestion = /^(?:do|does|did|is|are|was|were|can|could|would|will|should|shall|have|has|may|might)$/.test(words[0] ?? '')
    const pointsElsewhere = /\b(?:it|that|this|those|these|them|so)\b/.test(t)
    // "wait, does that include tax?", "is that per video??": short, and "that" is our quote
    const aboutQuote = /\b(?:that|it|this|the (?:price|fee|quote|rate|total|number))\b/.test(t) && /\b(?:tax(?:es)?|vat|gst|per (?:video|vid|post|tiktok)|each|in total|total|for (?:both|all|everything|the (?:two|pair|lot)))\b/.test(t)
      || /\b(?:does|do|is|are|will|would)\b[^?]{0,12}\b(?:that|it|this|the (?:price|fee|quote|rate|total|number|offer|package))\b[^?]{0,10}\b(?:includ\w+|cover\w*|come with)\b/.test(t)
    // "video is english or japanese subtitle possible?": a question in a second language often has no question word
    const softAsk = /\b(?:possible|ok(?:ay)?|allowed|alright|available)\s*\?+\s*$/.test(t) && words.length >= 5 && !/\$\s?\d|\b\d{3,}\b/.test(t) && !/\b(?:maybe|perhaps|possibly)\b/.test(t)
    const howItWorks = /\bhow (?:does|do|would|will) (?:this|it|that|things|the (?:whole )?(?:process|thing))\b[^?]{0,20}\bwork\b(?! for (?:you|u)\b)|\bwhat(?:'?s| is| are) the (?:process|next steps?)\b|\bwhat happens next\b/.test(t)
    if (category === 'other' && !BOT_Q.test(t) && !aboutQuote && !whatFor && !softAsk && !howItWorks && ((!INTERROGATIVE.test(t) && !(startsAsQuestion && words.length >= 4 && !pointsElsewhere) && !charge) || words.length <= 3 || (words.length <= 4 && pointsElsewhere))) continue
    // a date to go live by is taken up as a date, not as an open question
    if ((category === 'other' || category === 'availability') && /\b(?:live|posted|up|out|published|online)\b[^?]{0,30}\b(?:by|before|on)\b[^?]{0,25}(?:\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|end of)/.test(t) && category === 'other') continue
    const topical = /\brepost\w*|\bre-?shar\w+|\b(?:share|post|use|put) (?:it|them|the (?:video|content|clip)s?) (?:\w+ )?on our\b|\b(?:mention|include|say|plug|promote|call out)\b[^?]{0,40}\b(?:discount|promo|coupon|sale|launch offer)\b[^?]{0,40}\b(?:in|on|during) (?:the |your |each )?(?:video|videos|caption|content|post)|\bfor the price of\b|\bstor(?:y|ies) (?:mention|shout-?out|feature|tag|post|set)s?\b|\b(?:buy|get) (?:one|two|\d) get (?:one|\d)\b|\b(?:throw|add) in (?:a|an|one|another|an extra)\b[^?]{0,30}\b(?:free|no (?:extra )?(?:cost|charge))\b|\braw (?:footage|files|clips)\b|\bunedited (?:footage|files|clips)\b|\b(?:bundle|bulk|volume|package|multi-?video) (?:discount|deal|rate|pricing|price)\b|\bdiscount\b[^?]{0,40}\b(?:if|for|when) (?:we |i )?(?:commit\w*|book\w*|do|did|take|took|order\w*|sign\w*|go with|went with)\b|\bugc\b[^?]{0,40}\b(?:only|not posted|without posting)\b|\b(?:discount|promo|coupon|affiliate) code\b|\bthe code [a-z]*\d+\b|\bcompetitors?\b|\bcompeting (?:brands?|products?)\b|\bright (?:e-?mail|e-?mail address|address|contact|person|place|inbox)\b|\b(?:absolute|bare|very) minimum\b|\bminimum (?:you|u|she|maya)(?:'d| would| could| can)?\b|\brock[- ]bottom\b|\blowest (?:you|u|she|maya)\b|\bwhat(?:'s| is) the lowest\b/.test(t)
    if (!topical && !aboutQuote && !whatFor && !howItWorks && NEGOTIATION_Q.test(t) && !reportAsk && (category === 'other' || category === 'usage_rights' || category === 'availability' || category === 'content_process' || category === 'contract')) {
      if (category === 'other' || !/^(?:what|when|how|where|which|who|do you have|can you (?:share|send|tell)|could you (?:share|send|tell))/.test(t.trim())) continue
    }
    // the same topic asked twice in different words is two questions; the same words twice is one
    const norm = t.replace(/[^a-z0-9]+/g, ' ').trim()
    if (texts.has(norm)) continue
    if (category !== 'other' && seen.has(category) && !bullet && !/^(?:do|does|did|is|are|was|were|can|could|would|will|should|what|when|how|who|which|where)\b/.test(words.find(w => !/^(?:and|also|so|but|oh|ok|okay)$/.test(w)) ?? '')) continue
    texts.add(norm)
    seen.add(category)
    const q: Question = { text: s.orig.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, ''), category }
    reading.questions.push(q)
    // "can you send your rates and recent stats?" asks two things
    if (category === 'rates' && !seen.has('stats') && /\b(?:stats|statistics|analytics|insights|engagement|average views|avg views|media ?kit|demographics|numbers)\b/.test(t)) { seen.add('stats'); reading.questions.push({ text: s.orig, category: 'stats' }) }
    // "average views and a rough audience breakdown?" asks two things
    if (category === 'stats' && !seen.has('audience') && /audience|demograph|\bage\b|gender|countr|located/.test(t)) { seen.add('audience'); reading.questions.push({ text: s.orig, category: 'audience' }) }
  }
}

// "ok deal, but both have to go live the week of March 10": what follows the "but" is a posting date and nothing else
function postDateOnly(lower: string): boolean {
  const tail = lower.replace(/^[^;.!?\n]*?\b(?:but|if|as long as|provided|only)\b/, '')
  return tail !== lower && /\b(?:post(?:ed|ing)?|go(?:es|ing)? live|live|publish\w*)\b[^.!?\n]{0,50}\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/.test(tail)
    && !/\$|\b(?:price|fee|rate|budget|pay\w*|usage|rights|exclusiv\w*|revisions?|free|videos?|\d{3,})\b/.test(tail)
}

function readIntent(body: string, reading: Reading, ctx: ReadContext, echoes: number[]): void {
  const lower = body.toLowerCase().replace(DENIED, m => ' '.repeat(m.length))
  reading.notAgreed = NOT_AGREED.test(body.toLowerCase())
  reading.misaddressed = ctx.ourNames !== undefined && (() => { const m = /^\s*([A-Z][a-z]{2,14}),\s+(?:can|could|would|will|did|do|please|pls|have)\b/.exec(body); return !!m && !ctx.ourNames!.some(n => n.toLowerCase() === m[1]!.toLowerCase()) && !/^(?:Hello|Thanks|Sorry|Okay|Also|Well|Great|Sure|Yes|Listen|Look|Hey|Dear|Again|Honestly|Quick|Just|Team)$/.test(m[1]!) })()
  reading.productProblem = /\b(?:damaged|broken|spoiled|leaking|leaked|(?<!\b(?:maya|she|he|you|u|they|team|totally|absolutely|really) )crushed(?! it\b)|smashed|defective|wrong (?:item|product|flavou?r|size)|arrived (?:open|empty|late and)|went missing|(?<!in case (?:it|they|that|this) )(?<!(?:agreement|contract|invoice|e-?mail|reply|message|paperwork|copy)\b[^.!?\n]{0,25})got lost|lost in (?:transit|the (?:post|mail))|(?<!(?:agreement|contract|invoice|e-?mail|reply|message|paperwork|copy)\b[^.!?\n]{0,25})never arrived|not usable)\b/.test(lower) && !/\bif (?:it|the|anything)\b[^.]{0,30}(?:damaged|broken)/.test(lower)
  // "nothing is broken I hope" is a wish, not a report
  if (reading.productProblem && /\b(?:nothing|not|isn't|wasn't|hope(?:fully)?) (?:\w+ ){0,3}(?:damaged|broken|crushed|smashed|leaking)\b|\b(?:damaged|broken|crushed|smashed)\b[^.!?\n]{0,15}\bi hope\b/i.test(body) && !/\b(?:arrived|came|is|was|were|got) (?:\w+ )?(?:damaged|broken|crushed|smashed)\b(?![^.!?\n]{0,15}\bi hope)/i.test(body.replace(/\b(?:nothing|not) (?:is |was )?(?:damaged|broken|crushed|smashed)\b/gi, ''))) reading.productProblem = false
  reading.parks = /\b(?:park|shelve|hold off on|pause|forget|drop|scrap)\b[^.!?\n]{0,30}\b(?:summer|winter|spring|autumn|fall|that|this|idea|it|the second|the new|next|january|february|march|april|may|june|july|august|september|october|november|december)\b|\bnot ready to commit\b|(?:only|just) an idea\b|\b(?:there is |there's )?no (?:second|new|other) deal\b|\bcome back to you (?:in|when|once|after)\b|\b(?:did not|didn't|never) (?:agree|confirm|accept)(?:ed)? (?:to )?(?:\d|six|five|four|three|a (?:second|new)|that|any)|(?:don't|do not|dont) send (?:an?|the|any) (?:agreement|contract)(?! (?:until|before|unless|without))|\bcancel that\b|\bcome back (?:to (?:you|this) )?(?:in|after) (?:the )?(?:new year|january|a few (?:weeks|months)|q[1-4]|spring|summer|autumn|fall|winter)\b|\bnot agreeing to anything\b/.test(lower)
  reading.newWork = /\b(?:another|a new|new|again|next|second|2nd|more|repeat|one more|follow-?up|round two)\b[^.?!\n]{0,40}\b(?:videos?|collab\w*|campaigns?|one|round|deal|partnership|content|booking|project)\b|\bround (?:2|two|ii)\b|\b(?:wants?|want|do|book|run) (?:more|it again|another)\b[^.?!\n]{0,60}\b(?:this time|videos?)\b|\b\d+ videos? this time\b|\bwork (?:together|with (?:you|maya)) again\b|\bbook (?:you|maya|her) again\b/.test(lower) && !/\bone more (?:tweak|change|edit|revision|fix|thing|question)\b/.test(lower)
  // "would you be up for a Q2 campaign, maybe 4 videos?": work for a later season, whatever else the message reports
  if ((ctx.phase === 'agreed' || ctx.complete) && /\b(?:(?:a|another|the|our|for) )?(?:q[1-4]|spring|summer|fall|autumn|winter|holiday|christmas|new year|next (?:quarter|year|season)|20\d\d)\b[^.?!\n]{0,20}\b(?:campaigns?|collab\w*|push|launch|project|partnership|round)\b|\b(?:campaigns?|collab\w*|project|partnership|round)\b[^.?!\n]{0,25}\b(?:in|for|during) (?:q[1-4]|(?:the )?(?:spring|summer|fall|autumn|winter|holidays?|new year)|next (?:quarter|year|season))\b/i.test(body)
    && !/\b(?:this|the current|our current|the present) (?:campaign|collab\w*|project|deal)\b[^.?!\n]{0,30}\b(?:move|push|shift|delay|postpone)/i.test(body)) { reading.newWork = true; reading.newWorkLater = true }
  if ((ctx.phase === 'agreed' || ctx.complete) && !reading.terms.videos && !reading.terms.totalFee && !reading.feePerVideo
    && /\b(?:would|will|are|could|might) you be (?:up|open|interested|keen|down|available|game)\b[^.?!\n]{0,50}\b(?:again|another|more|next|future|spring|summer|fall|autumn|winter|new year|q[1-4]|long[- ]term|ongoing|regular)\b|\b(?:do|doing|work(?:ing)?|collab\w*|partner\w*|team(?:ing)? up) (?:this |it |together |with (?:you|us) )?again\b[^.!\n]{0,60}\?|\b(?:can|could|shall|should) we do (?:another|a second|more) (?:campaigns?|collab\w*|round|one|videos?)\b|\b(?:love|like|keen|want) to (?:work|do|collab\w*|partner)\b[^.?!\n]{0,40}\b(?:again|more (?:together|with you)|in (?:the )?future|long[- ]term)\b/i.test(body)
    && !/\b(?:redo|re-?shoot|re-?film|do (?:it|this|the (?:video|intro|take)) again (?:with|but|and (?:fix|change)))\b/i.test(body)) reading.againAsk = true
  if (ctx.complete) {
    // "is Maya available in Q2, would the same rate apply?" asks; it books nothing
    const asksOnly = /\b(?:is|are|we(?:'re| are)) (?:planning|considering|thinking|exploring|looking at)\b|\blikely\b|\bindicative\b|\bwould the same (?:rate|price|fee|terms)\b|\bis \w+ available\b|\bif (?:it is |it's |that is |the \w+ (?:\w+ )?is )?approved\b|\bballpark\b|\bin principle\b|\bwould (?:she|he|they|\w+) be (?:open|up|interested)\b/i.test(body)
    const takesBack = /\b(?:have not|haven't|did not|didn't) (?:made?|make) an offer\b|\b(?:do not|don't|please do not) prepare an? (?:agreement|contract)\b|\bnot requesting a quote\b|\bstop sending (?:me |us )?(?:options|quotes|offers)\b|\bnothing is confirmed\b|\basked about availability\b|\b(?:do not|don't|dont) send (?:an?|the|any) (?:agreement|contract)\b|\bnot ready to commit\b|\b(?:only|just) an idea\b/i.test(body)
    const firm = /\b(?:please (?:quote|book|send (?:a|the) quote)|we(?:'d| would) like to book|let'?s (?:do|book|go)|go ahead (?:with|and book)|we want to book)\b/i.test(body)
    // a new campaign after a finished one states its own scope: "this time 1 video and 1 live stream"
    if (ctx.complete && reading.newWork && !reading.terms.videos && !reading.unresolved.some(u => u.key === 'videos')) {
      const nv = /\b(\d{1,2}|one|two|three|four|five|six) (?:more |new |short |further )?(?:videos?|vids?|tiktoks?|reels?)\b/i.exec(body)
      const n = nv ? ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[nv[1]!.toLowerCase()] ?? Number(nv[1]) : 0
      if (nv && n > 0) reading.terms.videos = { value: n, evidence: nv[0], basis: 'explicit' }
    }
    const wantsQuote = /\bwhat would (?:it|that) cost\b|\b(?:have|get|send (?:me|us)) a quote\b|\bquote (?:in|for)\b|\bhow much would\b|\bwhat(?:'?s| is) (?:the|your) (?:price|rate|fee)\b/i.test(body) && (!!reading.terms.videos || !!reading.terms.liveStreams)
    if (ctx.complete && wantsQuote && reading.signals.includes('content_approved') && /\bapproved (?:on|at|from|by) (?:our|my|the \w+) (?:side|end)\b|\bbudget\b[^.?!\n]{0,20}\bapproved\b/i.test(body)) { reading.signals = reading.signals.filter(x => x !== 'content_approved'); reading.newWork = true }
    if ((takesBack || (reading.newWork && asksOnly && !wantsQuote)) && !firm) {
      reading.enquiry = true
      reading.newWork = false
      reading.terms = {}
      reading.unresolved = []
      reading.feePerVideo = null
      reading.budgetMax = null
      reading.acceptedOption = null
      reading.affirms = false
      reading.signals = reading.signals.filter(s => s !== 'change_terms' && s !== 'unsubscribe')
      reading.contested = reading.contested.filter(s => s !== 'change_terms' && s !== 'unsubscribe' && s !== 'cancel')
      if (takesBack) reading.parks = true
      reading.intent = reading.questions.length ? 'question' : 'other'
    }
  }
  // after a finished deal, "I'd do a second video" asks for one new video
  if (ctx.complete && reading.newWork && !reading.terms.videos && !reading.unresolved.some(u => u.key === 'videos')) {
    const one = /[^.!?\n]*\b(?:a second|a 2nd|another|one more|a new|a follow-?up|a repeat) (?:\w+ )?video\b[^.!?\n]*/i.exec(body)
    if (one) {
      reading.terms.videos = { value: 1, evidence: one[0].trim(), basis: 'explicit' }
      reading.signals = reading.signals.filter(s => s !== 'change_terms')
    }
  }
  if (ctx.complete && !reading.newWork && /\bsame (?:\w+ ){0,3}as (?:before|last time)\b|\breturning[- ]customer\b|\breuse the (?:earlier|previous|old|last|same|first) (?:agreement|contract)\b|\b(?:second|new|next) campaign\b/.test(lower) && (reading.terms.videos || reading.unresolved.some(u => u.key === 'videos'))) reading.newWork = true
  // "we'd like to book the same again for June. Same terms?"
  if ((ctx.phase === 'agreed' || ctx.complete) && (!reading.terms.videos || reading.terms.videos.value === ctx.agreedVideos) && !reading.terms.totalFee && !reading.feePerVideo && !reading.signals.includes('change_terms') && !reading.signals.includes('revision_request')
    && /\b(?:book|do|run|repeat|order|have|take) (?:all )?(?:the same|that|this|it all)(?: (?:thing|package|deal|campaign|set-?up))?(?: all over)? again\b|\b(?:the )?same again\b(?!\s*(?:error|problem|issue|mistake))|\b(?:want|like|love|keen|happy|hope|hoping|wish|plan|planning) (?:to )?(?:do|work|collaborate|partner|book|cooperate)(?: (?:it|this|that|together|with you|with maya))? again\b|\b(?:want|like|love|keen|happy|up) (?:to |for )?(?:do(?:ing)? |book(?:ing)? |shoot(?:ing)? |film(?:ing)? )?another (?:one|round|video|campaign|collab)\b[^.!?\n]{0,30}(?:\?|$)/im.test(body) && !/\banother (?:one|video)\b[^.!?\n]{0,20}\b(?:on top|as well|in addition|added)\b/i.test(body)) {
    if (ctx.complete && ctx.agreedVideos) {
      reading.newWork = true
      reading.sameAsBefore = true
      reading.terms.videos = { value: ctx.agreedVideos, evidence: 'the same again', basis: 'explicit' }
    } else reading.againAsk = true
  }
  reading.pending = PENDING.test(lower.replace(/\b(?:i|we) (?:said|wrote|told you)\s*["“][^"”\n]{0,80}["”]/g, ' '))
  {
    // a posting schedule: "4 videos over two months", "one every two weeks", "the last within 60 days"
    const num = (w: string) => ({ a: 1, an: 1, one: 1, two: 2, 'a couple of': 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10, twelve: 12 } as Record<string, number>)[w] ?? Number(w)
    const N = '(\\d+|an?|one|two|a couple of|three|four|five|six|eight|ten|twelve)'
    const unit = (u: string) => /^month/.test(u) ? 30 : /^week/.test(u) ? 7 : 1
    const sched = lower.replace(/[^.!?\n]*\b(?:usage|rights|whitelist\w*|spark|exclusiv\w*|licen[cs]e\w*|net \d+|invoice|payment)\b[^.!?\n]*/g, m => /\b(?:posted|spread|spaced|staggered|one every|last (?:one|video|post)?)\b|\bvideos? (?:over|across)\b/.test(m) ? m.replace(/\b(?:usage|rights|licen[cs]e\w*)[^,;(]*?\d+ days?/g, ' ') : ' ')
    const last = new RegExp(`\\blast (?:one |video |post |of them )?(?:\\w+ ){0,3}within ${N} (days?|weeks?|months?)`).exec(sched)
    const over = new RegExp(`\\b(?:videos?|posts?|them|posted|post(?:ing)?|spread|spaced|staggered|rolled out|released|go(?:ing)? (?:up|live)) (?:out )?(?:over|across) (?:the (?:next|course of) |about |roughly |around )?${N} (weeks?|months?)\\b`).exec(sched)
    const every = new RegExp(`\\bone (?:video |post )?(?:roughly |about |around )?(?:every|per|an?) (?:(other) )?(?:${N} )?(week|month|fortnight)s?\\b`).exec(sched)
    if (last) reading.spreadDays = num(last[1]!) * unit(last[2]!)
    else if (over) reading.spreadDays = num(over[1]!) * unit(over[2]!)
    if (every) reading.spreadEvery = (every[1] ? 2 : 1) * (every[2] ? num(every[2]) : 1) * (every[3] === 'fortnight' ? 14 : unit(every[3]!))
  }
  reading.splitDifference = /\bsplit the diff\w*|\bmeet (?:me |us |you )?(?:in the middle|half-?way)\b(?! (?:at|on) \$?\d)|\bhalf-?way\?/.test(lower)
  reading.apology = body.length < 160 && /\b(?:sorry|apologi[sz]e|apologies|my bad)\b/.test(lower) && !/[?\d]/.test(body) && !/\bbut\b|\b(?:can(?:'t|not)|won't|unable|have to|need to|pass|cancel)\b/.test(lower)
  // "wait i didn't say yes yet lol. but ok deal": what follows the complaint is the answer
  const na = NOT_AGREED.exec(lower)
  let yesAfter = false
  if (na) {
    const rest = lower.slice(na.index + na[0].length)
    if (/\bok(?:ay)? deal\b|(?:^|[.!,;]\s*|\bbut\s+)(?:deal|yes|yep|yeah)\b|\b(?:let'?s do it|go ahead|(?:i|we) (?:agree|confirm|accept))\b/.test(rest) && !/\bno deal\b/.test(rest)) { reading.notAgreed = false; yesAfter = true }
  }
  // "i said 450 not 500": our own figure in a complaint is not their offer
  if (reading.notAgreed && reading.terms.totalFee && ctx.lastProposal?.some(p => p.fee === reading.terms.totalFee!.value)) delete reading.terms.totalFee
  const hasFee = !!reading.terms.totalFee || !!reading.feePerVideo || !!reading.budgetMax
    || reading.unresolved.some(u => u.key === 'totalFee' || u.key === 'feeBasis')
  const hasTerms = hasFee || Object.keys(reading.terms).length > 0 || reading.unresolved.length > 0 || GIFTED.test(lower)

  // which of our options do they pick?
  let option: ProposalRef | null = null
  if (ctx.lastProposal?.length) {
    const labels = ctx.lastProposal.map(p => p.label)
    const picked = new Set<string>()
    // a yes that hangs only on a posting date is read as the yes it is: the date goes to the creator
    const yesText = postDateOnly(lower) ? lower.replace(/,?\s*\b(?:but|as long as|provided(?: that)?)\b/, '. and') : lower
    const refused = new Set<string>()
    const clauses = body.split(/[.;!?\n]|,|\bbut\b|\bthough\b|\bhowever\b|\balthough\b/i)
    for (const orig of clauses) {
      const clause = orig.toLowerCase()
      const named = all(/\b(?:option|package|choice|plan|tier)\s*#?\s*([abcd]|[1234]|one|two|three|four)\b|\b(first|second|third|fourth|1st|2nd|3rd|4th)\s+(?:option|package|one|choice)\b/, clause).map(h => (h.m[1] ?? h.m[2])!)
      // a bare letter only counts when it is written as a capital
      const bare = all(/\b(?:go(?:ing)? with|go for|choose|chose|pick|take|prefer|select|do|want|like)\s+([ABCD])\b(?![-'\w])|(?:^|\s)([ABCD])\s+(?:works|is (?:good|great|perfect|fine|the)|sounds (?:good|great)|please|at \$)|^\s*([ABCD])\s*$|(?:^|[\s,.])(?:ok(?:ay)?|k|sure|yes|yeah|yep|alright|fine|cool|great)[,.!]?\s+([ABCD])(?:\s+(?:then|pls|please|it is|for us|for me))?\s*[.!]*\s*$|(?:^|\s)([ABCD])\s+(?:then|it is|for us|pls)\b/, orig).map(h => (h.m[1] ?? h.m[2] ?? h.m[3] ?? h.m[4] ?? h.m[5])!.toLowerCase())
      for (const token of [...named, ...bare]) {
        const label = labels[OPTION_INDEX[token]!]
        if (!label) continue
        if (NEGATIVE_CLAUSE.test(clause) && !yesIn(clause)) refused.add(label)
        // naming an option is a choice only when something says so: a yes somewhere, a choosing verb, or a bare "Option B please"
        else if (bare.includes(token) || yesIn(lower) || PICK_VERB.test(clause) || clause.trim().split(/\s+/).length <= 5) picked.add(label)
      }
    }
    for (const r of refused) picked.delete(r)
    if (picked.size === 1) reading.acceptedOption = [...picked][0]!
    else if (picked.size > 1) reading.unresolved.push({ key: 'option', kind: 'ambiguous', candidates: [], evidence: '' })
    else if (!refused.size && yesIn(yesText) && !REJECT_CUE.test(lower) && !/\bbut\b[^.]{0,80}(?:\$|\d)|too (?:high|much|expensive)|over (?:our )?budget|can't do|cannot do/.test(yesText)) {
      reading.acceptedOption = 'ANY'
    }
    // "that looks right, but I must check with my director before I can confirm" is not a yes
    if (PENDING.test(lower) && !yesAfter) { if (reading.acceptedOption && reading.acceptedOption !== 'ANY' && reading.questions.length) reading.prefersOption = reading.acceptedOption; reading.acceptedOption = null }
    if (reading.notAgreed) reading.acceptedOption = null
    if (yesAfter && !reading.acceptedOption && !refused.size) reading.acceptedOption = 'ANY'
    // a yes next to a figure that is not ours is not a yes to our price
    // (street numbers, postcodes, phone and order numbers are not figures: "Agreed. Ship to 455 Oak Ave, Austin TX 78701." is a yes)
    if (reading.acceptedOption !== null) {
      const ours = new Set<number>([...ctx.lastProposal.map(p => p.fee), ...echoes])
      const plain = maskDistractions(lower)
      const stray = all(/(?<![\w$.,:\/#-])\$?\s?(\d{3,5}|\d,\d{3})(?![\w%.,:\/-]|\s?(?:days?|views|followers|subs|percent|%|grams?|g\b|cal))/, plain)
        .filter(h => !/\b[a-z]{2},?\s+$/.test(plain.slice(0, h.s)) || h.m[1]!.length !== 5)
        .filter(h => !/\b(?:po|p\.o\.|purchase order|order|ref|reference|invoice|tracking|number|no\.?|ext\.?|zip|postcode|post code)\s*(?:is|:|#)?\s*$/.test(plain.slice(0, h.s)))
        .map(h => toNum(h.m[1]!)).filter(v => !ours.has(v) && !(v >= 2020 && v <= 2035))
      if (stray.length && !hasFee) reading.acceptedOption = null
    }
    reading.affirms = !refused.size && (yesAfter || !PENDING.test(lower)) && !REJECT_CUE.test(lower) && yesIn(yesText)
    {
      // "works for us if you throw in a third video for free", "yes, and you'll also do a giveaway": the yes hangs on
      // something that is not in the offer. It is not a yes to the offer as it stands.
      const extra = /\b(?:giveaway|give-away|contest|raffle|sweepstakes?)\b|\b(?:bonus|extra|additional|another|third|fourth|fifth|second|one more) (?:video|vid|post|clip|tiktok|live)\b[^.!?\n]{0,30}\b(?:for free|free of charge|free\b|at no (?:extra |additional )?(?:cost|charge)|on the house|thrown in|included|as a bonus|same price)|\bthrow(?:n|ing)? in\b|\b(?:for free|free of charge|at no (?:extra |additional )?(?:cost|charge)|on the house)\b(?![^.!?\n]{0,20}\b(?:products?|samples?|shipping|delivery)\b)/.test(lower)
        && !/\b(?:free|complimentary) (?:products?|samples?|shipping|delivery|gift)\b|\bsend(?:ing)? (?:you|over|out)\b[^.!?\n]{0,40}\bfor free\b/.test(lower)
        && !/\b(?:no|without|forget(?: about)?(?: the)?|skip(?: the)?|drop(?: the)?|never ?mind(?: the)?|scrap(?: the)?|minus(?: the)?|don'?t need(?: the| a)?|not needed|leave out(?: the)?)\s+(?:the\s+|a\s+|any\s+)?(?:giveaway|give-away|contest|raffle|sweepstakes?|extra|bonus|third|fourth|free)\b/.test(lower)
      const except = YES_EXCEPT.test(lower) && !postDateOnly(lower)
      const foreign = /(?:\b(?:cad|aud|nzd|eur|gbp|sgd|chf|inr|mxn|sek|nok|dkk)\b|[€£]|\bc\$|\ba\$|\beuros?\b|\bpounds?\b|\bcanadian\b|\baustralian\b)/.test(lower) && /\d{3}/.test(lower)
        // "let's do it - but invoice in EUR please": the same yes, hanging on a currency we do not bill in
        || /\b(?:invoic\w+|bill\w*|pay\w*|paid|payment|quot\w+|pric\w+|settl\w+|charg\w+|contract) (?:us |you |it |this |that |everything |be |is |must be |has to be |needs to be )?(?:in|into) (?:eur|euros?|gbp|pounds?|sterling|cad|aud|nzd|chf|sek|nok|dkk|inr|mxn|sgd|canadian dollars|australian dollars|our (?:local )?currency|local currency)\b/.test(lower)
      // "ok deal, but both have to go live the week of March 10": the yes hangs only on a posting date, which is read and
      // put to the creator; it is still a yes to the offer
      const dateOnly = postDateOnly(lower)
      const hangs = HANGS.test(lower) && !dateOnly
      const nothingRead = Object.keys(reading.terms).length === 0 && !reading.feePerVideo && !reading.budgetMax && !reading.unresolved.length
      if ((reading.acceptedOption !== null || reading.affirms) && (extra || (hangs && nothingRead) || (except && !extra) || foreign) && ctx.phase !== 'agreed') {
        reading.conditionalYes = extra ? 'extra' : foreign && !hangs && !except ? 'currency' : 'condition'
        reading.acceptedOption = null
        reading.affirms = false
        if (reading.conditionalYes === 'currency') { delete reading.terms.totalFee; reading.feePerVideo = null; reading.unresolved = reading.unresolved.filter(u => u.key !== 'totalFee' && u.key !== 'feeBasis') }
        // a condition we cannot weigh goes to the creator; the reply says it is being checked
        if (!extra && reading.conditionalYes !== 'currency') {
          const s = body.split(/(?<=[.!?\n])\s+/).find(x => HANGS.test(x) || YES_EXCEPT.test(x.toLowerCase()))
          if (s && !reading.questions.some(q => q.text.includes(s.trim()))) reading.questions.push({ text: s.trim().slice(0, 200), category: 'other' })
        }
      }
    }
    // "If the dates are in, I confirm" and "two things are not right" are not a yes
    if (/\bif\b[^.!?\n]{0,70},?\s*(?:then )?(?:i|we)(?:'ll| will| can)? (?:confirm|accept|agree|sign|approve)\b|\b(?:two|three|a few|some|couple of|several|\d) things? (?:are|is) (?:not|still not) (?:right|ok(?:ay)?|correct)\b|\bi did not confirm\b/i.test(lower)) { reading.affirms = false; reading.acceptedOption = null }
    option = ctx.lastProposal.find(p => p.label === reading.acceptedOption) ?? (reading.acceptedOption === 'ANY' && ctx.lastProposal.length === 1 ? ctx.lastProposal[0]! : null)
    // restating the chosen option's own price is confirmation, not a new number
    if (option && !hasFee && echoes.includes(option.fee)) reading.terms.totalFee = { value: option.fee, evidence: '', basis: 'explicit' }
  }

  if (reading.scam.length) { reading.intent = 'other'; return }
  const keys = Object.keys(reading.terms) as TermKey[]
  const differs = keys.some(k => {
    const v = reading.terms[k]!.value
    if (!option) return true
    if (k === 'videos') return v !== option.videos
    if (k === 'totalFee') return v !== option.fee
    return true
  })
  const substantive = differs || (hasFee && !reading.terms.totalFee) || reading.unresolved.some(u => u.key !== 'option')
  if (reading.acceptedOption === 'ANY' && differs) reading.acceptedOption = null
  // "if we can't get closer I'm going with another creator" is a threat, not a no
  const rj = lower.replace(/[^.!?\n]*\b(?:if|unless|otherwise|or else)\b[^.!?\n]*/g, ' ')
    // "I cannot proceed without an answer on each" sets a condition; it does not end the deal
    .replace(/[^.!?\n]*\b(?:proceed|move forward|continue|sign|go ahead|go further|take (?:this|it) (?:further|forward))\s+(?:\w+\s+){0,2}?(?:without|until|before|while|when)\b[^.!?\n]*/g, ' ')
  const strongReject = /withdraw\w*|have to (?:pass|decline)|going to (?:have to )?pass|we(?:'ll| will) pass|(?:another|different) direction|go(?:ing)? with (?:another|someone)|(?:choose|chose|chosen) (?:an)?other|paused (?:all|the|this|our)|no longer|not (?:be )?moving forward|(?:will|can) ?not continue|won't continue/.test(rj)
  if (strongReject && !reading.acceptedOption && !/how about|what if|could you do|can you do|instead|counter/.test(lower)) {
    reading.intent = 'reject'
    reading.terms = {}
    reading.feePerVideo = null
    reading.budgetMax = null
    reading.unresolved = []
    return
  }
  if (reading.acceptedOption && !substantive) { reading.intent = 'accept'; return }
  if (REJECT_CUE.test(rj) && !hasFee && !reading.acceptedOption) { reading.intent = 'reject'; return }
  if (ctx.lastProposal) {
    reading.intent = substantive ? 'counter' : reading.questions.length ? 'question' : reading.acceptedOption ? 'accept' : 'other'
    return
  }
  reading.intent = hasTerms ? 'offer' : 'inquiry'
}
