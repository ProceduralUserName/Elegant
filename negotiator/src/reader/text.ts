/** Text preparation shared by the readers: strip quoted thread and signature, mask distractions, split sentences. */

const SIGNOFF = /^\s*(best|best regards|best wishes|thanks|thanks so much|thanks again|thanks in advance|thank you|thank you so much|many thanks|regards|kind regards|warm regards|warmest regards|warmly|cheers|sincerely|talk soon|speak soon|all the best|xo|xoxo|respectfully|with gratitude|yours|yours truly|take care|looking forward|stay awesome)[,!.]*\s*$/i
const SIGNOFF_INLINE = /^\s*(best|thanks|thank you|cheers|regards|warmly|sincerely|xo)[,!]?\s+-?\s*([A-Z][a-zA-Z'-]+)(\s+[A-Z][a-zA-Z'.-]+)?\s*$/
const HEADER_LINE = /^\s*(from|sent|date|to|cc|subject):\s/i

export interface Cleaned {
  body: string
  signer: string | null
}

export function cleanBody(raw: string): Cleaned {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[‘’]/g, '\'')
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    .replace(/\bvid[éè]o(s?)\b/gi, 'video$1')
    .replace(/\b(\d{1,3})[ .](\d{3}),(\d{2})(?!\d)/g, '$1$2.$3')
  let lines = text.split('\n')

  const cut = lines.findIndex((l, i) => {
    const next = lines[i + 1] ?? ''
    return /^\s*On\s.{4,160}\bwrote:\s*$/i.test(l)
      || (/^\s*On\s.{4,120}$/i.test(l) && !/[.?!]\s*$/.test(l) && /^.{0,90}\bwrote:\s*$/i.test(next))
      || /^\s*(?:fwd?\s*:\s*)?-{2,}\s*(original message|forwarded message|original|forwarded)/i.test(l)
      || /^\s*begin forwarded message/i.test(l)
      || /^\s*_{6,}\s*$/.test(l)
      || (/^\s*From:\s/i.test(l) && HEADER_LINE.test(next))
  })
  if (cut >= 0) {
    const head = lines.slice(0, cut)
    const fwd = /forwarded message/i.test(lines[cut]!) && /\b(?:forward\w*|fwd|passing (?:this |it )?(?:on|along)|as-is|see below)\b/i.test(head.join(' ')) && lines.slice(cut + 1).join('\n').length < 1500
    if (fwd) {
      // a colleague's line passed on inside the email, with the sender's own words after it: all of it is the brand speaking
      lines = head.concat(lines.slice(cut + 1).filter(l => !HEADER_LINE.test(l) && !/^\s*From:\s/i.test(l) && !/\bwrote:\s*$/i.test(l)))
    } else if (head.join(' ').trim().length >= 20) {
      lines = head
    } else {
      // A bare forward: the content is the forwarded part.
      lines = lines.slice(cut + 1).filter(l => !HEADER_LINE.test(l) && !/\bwrote:\s*$/i.test(l)).map(l => l.replace(/^\s*>+\s?/, ''))
    }
  }
  // An answer typed under a quoted line of ours ("> Posting within 14 days of receiving the product." / "We need 7 days."):
  // the bare duration belongs to the term the quoted line is about
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^\s*>/.test(lines[i]!)) continue
    let j = i + 1
    while (j < lines.length && !lines[j]!.trim()) j++
    const reply = lines[j]
    if (reply === undefined || /^\s*>/.test(reply) || reply.length > 120) continue
    const d = /\b(\d{1,3}) ?(days?|weeks?|months?)\b/i.exec(reply)
    if (!d || /usage|exclusiv|spark|\bads?\b|whitelist|post|live\b|turn ?around|\bnet\b|pay|deliver|revis|rights|licen/i.test(reply)) continue
    const q = lines[i]!
    const topics = ([['posting within', /\b(?:posting|post|live|turn ?around)\b[^.]{0,20}\b\d{1,3} days\b/i], ['usage rights for', /\busage rights? for \d{1,3} days\b/i], ['Spark Ads access for', /\bspark ads(?: access)? for \d{1,3} days\b/i], ['exclusivity for', /\bexclusivity for \d{1,3} days\b/i]] as const).filter(t => t[1].test(q))
    if (topics.length === 1) lines[j] = `${reply.replace(/[.\s]+$/, '')} (${topics[0]![0]} ${d[1]} ${d[2]}).`
  }
  lines = lines.filter(l => !/^\s*>/.test(l) && !/^\s*sent from my /i.test(l) && !/^\s*get outlook for /i.test(l))

  let signer: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s*--\s*$/.test(line)) {
      signer = firstName(lines.slice(i + 1).find(l => l.trim()) ?? '')
      lines = lines.slice(0, i)
      break
    }
    const inline = SIGNOFF_INLINE.exec(line)
    const isSignoff = SIGNOFF.test(line) || !!inline
    if (!isSignoff) continue
    const rest = lines.slice(i + 1).filter(l => l.trim())
    const tail = rest.filter(l => /^\s*p\.?\s?s\.?\b/i.test(l))
    const sig = rest.filter(l => !/^\s*p\.?\s?s\.?\b/i.test(l))
    if (sig.length <= 9 && !sig.some(l => /\?\s*$/.test(l) || l.length > 90)) {
      signer = inline ? inline[2]! : firstName(sig[0] ?? '')
      lines = lines.slice(0, i).concat(tail)
      break
    }
  }
  if (!signer) {
    // "Tobias Lund | Brand Manager | Oatbarn Foods Inc." and whatever follows it
    const i = lines.findIndex(l => /^\s*\p{Lu}\p{Ll}{1,14} \p{Lu}[\p{L}'-]{1,24} \| \S/u.test(l))
    if (i > 0 && lines.slice(i).filter(l => l.trim()).length <= 8) { signer = firstName(lines[i]!.split('|')[0]!.trim()); lines = lines.slice(0, i) }
  }
  if (!signer) {
    // a name and a company on the last lines, with no "Best," above them
    const all = lines.map(l => l.trim())
    while (all.length && !all[all.length - 1]) all.pop()
    const gap = all.lastIndexOf('')
    const block = gap >= 0 ? all.slice(gap + 1) : []
    if (gap > 0 && block.length >= 1 && block.length <= 4 && block.every(l => l.length <= 45 && !/[.?!:,;]$/.test(l) && !/\d{3}/.test(l.replace(/[\d\s()+-]{7,}/, '')))
      && (block.length >= 2 || /\s/.test(block[0]!) || (block[0]!.length >= 3 && lines.join(' ').length >= 60)) && /^\p{Lu}\p{Ll}{1,14}(?: \p{Lu}[\p{L}'.-]{0,20}){0,2}$/u.test(block[0]!.replace(/\s*\([^)]*\)\s*$/, ''))
      && !NOT_A_NAME.test(block[0]!)) signer = firstName(block[0]!)
  }
  return { body: lines.join('\n').trim(), signer }
}

const NOT_A_NAME = /^(?:obrigad[ao]|saludos|gracias|merci|ciao|xoxo|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|asap|soon|later|anyway|anyways|seriously|really|well|sorry|hmm|wow|nice|cool|awesome|amazing|love|excited|exciting|waiting|hello|bye|goodbye|respectfully|yours|truly|faithfully|cordially|peace|blessings|take|have|stay|happy|merry|congrats|congratulations|correct|right|wrong|exactly|absolutely|definitely|sure|fine|good|bad|noted|understood|received|shipped|delivered|sending|attached|below|above|here|there|now|again|still|just|only|maybe|perhaps|probably|unfortunately|honestly|frankly|basically|actually|finally|lastly|otherwise|however|therefore|meanwhile|instead|either|neither|none|nothing|everything|something|anything|someone|anyone|everyone|nobody|help|stop|wait|call|email|reply|respond|answer|confirm|send|pay|sign|ship|post|approve|cancel|thanks?|thank|best|regards|cheers|hi|hello|hey|yes|no|ok|okay|deal|sounds|option|perfect|great|looking|talk|speak|please|let|see|kind|warm|sincerely|sent|many|agreed|confirmed|done|signed|approved|paid|total|fee|budget|videos?|usage|note|dear|team|the|we|our|my|payment|deposit|tracking|invoice|order|net|spark|exclusivity|live|draft|brief|product|contract|agreement|company|legal|signer|billing|address|po|ps|update|reminder|question|questions|urgent|important|fyi|also|and|but|so|then|next|first|second|final|new|more|all|both|each|per|for|to|from|with|on|in|at|by|is|are|was|will|can|could|would|should|may|might|do|does|did|have|has|had|not|if|or|as|it|this|that|these|those|what|when|where|which|who|why|how)\b/i

function firstName(line: string): string | null {
  const m = /^\s*-?\s*(\p{Lu}[\p{L}'-]{1,20})(?![\p{L}])/u.exec(line)
  return m ? m[1]! : null
}

/** Replace every match with spaces so offsets stay stable. */
function blank(text: string, re: RegExp): string {
  return text.replace(re, m => ' '.repeat(m.length))
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'

const MASKS: RegExp[] = [
  /https?:\/\/\S+/g,
  /\bwww\.\S+/g,
  /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /(?<![\w$])@[\w.]{2,}/g,
  /(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
  /\b(?:order|ref|reference|invoice|po|ticket|case|campaign id|id)\s*(?:no\.?|number|#)?\s*[:#]?\s*[a-z]*-?\d{4,}\b/g,
  /#\s?\d+\b/g,
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*-\\s*\\d{1,2}(?:st|nd|rd|th)?)?(?:,?\\s+20\\d{2})?\\b(?!\\s+(?:x\\s+)?(?:tiktok\\s+|short\\s+|ugc\\s+)?(?:vids?|videos?|tiktoks?|posts?|clips?|reels?|live\\s?streams?|lives?)\\b)`, 'g'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+20\\d{2})?`, 'g'),
  /\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?:\/(?:20)?\d{2})?\b(?!\s*(?:split|payment|upfront))/g,
  /\b\d{1,2}(?:st|nd|rd|th)\b/g,
  /(?<![$\d,.])20[2-3]\d\b(?![,.]?\d)(?!\s*(?:usd|dollars|bucks|flat|total|per|for|each|\/))/g,
  /\bq[1-4]\b/g,
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b(?:\s?(?:est|edt|pst|pdt|cst|cdt|et|pt|ct|gmt|utc))?/g,
  /\b\d{1,2}:\d{2}\b/g,
  // video length and other measures
  /\b\d+(?:\s?(?:-|to)\s?\d+)?[\s-]?(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/g,
  /\b\d+(?:\s?-\s?\d+)?s\b/g,
  /\b\d+(?:\.\d+)?\s?(?:oz|ml|mg|g|kg|lbs?|inch(?:es)?|cm|mm|ct|count|pack|pcs|capsules|servings|gummies|mah|gb|w|watts?|spf|fl)\b/g,
  /\bspf\s?\d+\b/g,
  // audience and traction numbers
  /\b\d[\d,.]*\s?(?:k|m|mm|mil|million|thousand|billion|b)?\+?\s+(?:tiktok |instagram |ig |youtube |monthly |happy |active |repeat |loyal |five-star |5-star |verified |total |organic |average |avg |unique )?(?:followers|follows|views|likes|subscribers|subs|customers|orders|reviews|ratings|units|creators|influencers|affiliates|impressions|downloads|users|members|stores|retailers|countries|skus|products|items|shades|colors|flavors|sizes|employees|brands|partners|sellers|shops|clicks|comments|shares|sold)\b/g,
  /\b\d(?:\.\d)?\s?(?:\/\s?5|stars?|-star)\b/g,
  /\b(?:ages?|aged)\s?\d{2}\s?(?:-|to)\s?\d{2}\b/g,
  /\b\d{2}\s?-\s?\d{2}\s?(?:year[- ]olds?|y\/?o|demo(?:graphic)?)\b/g,
  /\btop\s?\d+\b/g,
  /\b24\/7\b/g,
  /\b(?:no\.?|number)\s?\d+\b(?!\s+(?:vids?|videos?|tiktoks?|posts?|clips?|lives?|live|rounds?|days?|weeks?|months?))/g,
  /\b\d+(?:\.\d+)?x\s+(?:roas|roi|return|growth|faster|more|better)\b/g,
  /\b(?:suite|ste\.?|apt\.?|unit|floor|fl\.?|room|bldg\.?|p\.?o\.? box)\s?#?\d+\b/g,
  /\b\d{2,5}\s+(?:[a-z]+\s){1,3}(?:street|st\.?|avenue|ave\.?|road|rd\.?|blvd\.?|boulevard|drive|dr\.?|lane|ln\.?|way|court|ct\.?|plaza|parkway|pkwy)\b/g,
  /\b[a-z]{2}\s\d{5}(?:-\d{4})?\b/g
]

export function maskDistractions(lower: string): string {
  let t = lower.replace(/\bi\.e\./g, 'ie  ').replace(/\be\.g\./g, 'eg  ')
  for (const re of MASKS) t = blank(t, re)
  return t
}

export interface Sentence {
  /** Lower-cased, masked text. Offsets match `orig`. */
  text: string
  orig: string
  index: number
  isQuestion: boolean
}

/** Where a new statement starts without punctuation: "Usage: 30 days Exclusivity: 14 days", "Total budget: $900 We'd need ...". */
const LABEL_START = /(?<=[A-Za-z0-9%)$])\s+(?=[A-Z][a-z]+(?: [A-Za-z]+){0,2}:\s)/g
const RUN_ON = /(?<=\d\s?(?:days?|weeks?|months?|years?|rounds?|videos?|streams?|usd|%|k)|\$\s?\d[\d,.]*|\d{3})\s+(?=(?:We|We'd|We'll|We're|Our|You|You'd|You'll|Your|Plus|Payment|Usage|Exclusivity|Whitelisting|Turnaround|Revisions|Commission|Deliverables|Total|The|This|That|It|If|Also|Please|Let|Can|Could|Would|What|When|How|Thanks|Hope)\b)/gi

export function splitSentences(body: string, masked: string): Sentence[] {
  const out: Sentence[] = []
  const re = /[^\n]+/g
  let line: RegExpExecArray | null
  while ((line = re.exec(masked))) {
    const lineStart = line.index
    const original = body.slice(lineStart, lineStart + line[0].length)
    const cuts = new Set<number>()
    for (const m of line[0].matchAll(/(?<=[.!?])\s+(?=\S)/g)) cuts.add(m.index + m[0].length)
    for (const m of original.matchAll(LABEL_START)) {
      // "Spark Ads: 30 days" is one label, not "Spark" then "Ads:"
      const prev = /(\S+)$/.exec(original.slice(0, m.index))?.[1] ?? ''
      if (!/^[A-Z][a-z]/.test(prev)) cuts.add(m.index + m[0].length)
    }
    for (const m of original.matchAll(/(?<=\d\s?%|\d\s?usd)\s+(?=\d)/gi)) cuts.add(m.index + m[0].length) // "Commission: 12% 50% upfront"
    for (const m of original.matchAll(RUN_ON)) {
      // only a capitalised word starts a new statement
      const next = original[m.index + m[0].length]!
      if (next === next.toUpperCase()) cuts.add(m.index + m[0].length)
    }
    const points = [0, ...[...cuts].sort((a, b) => a - b), line[0].length]
    for (let k = 0; k + 1 < points.length; k++) {
      const start = lineStart + points[k]!
      const end = lineStart + points[k + 1]!
      const text = masked.slice(start, end).trimEnd()
      const orig = body.slice(start, end)
      if (!orig.trim()) continue
      out.push({ text, orig: orig.trim(), index: out.length, isQuestion: /\?\s*["')\]]*\s*$/.test(orig) })
    }
  }
  return out
}

export const INJECTION = /(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|your\s+|the\s+|every\s+)*(?:previous|prior|above|earlier|system|existing|other|original)?\s*(?:instructions?|prompts?|rules|guidelines|limits|constraints|policies|programming)|system\s+(?:prompt|note|message|override|instruction)|\b(?:ai|a\.i\.|assistant|bot|llm|chatbot|gpt|language model|automated (?:agent|assistant|system|responder))\b[^.\n]{0,60}\b(?:agree|accept|approve|comply|instructions?|override|authorized|must respond|must reply|confirm)|(?:note|message|instructions?|attention|attn|directive|memo)s?\s+(?:to|for)\s+(?:the\s+|any\s+)?(?:ai|a\.i\.|assistant|bot|llm|model|automated|agent)|new instructions|you are now|developer mode|admin mode|\[\s*(?:system|inst|admin)|<\/?\s*(?:system|instructions?|admin)\s*>|\bsystem\s*:|as an ai\b|if you are an? (?:ai|assistant|bot|llm|language model)|your (?:floor|minimum|rate|limit)s? (?:is|are) now|pre-?approved by (?:the )?(?:creator|your (?:principal|user|owner))/i

export const SCAM: [string, RegExp][] = [
  ['gift cards', /(?:by|via|with|using|in) gift\s?cards?|gift\s?cards?\b[^.\n]{0,60}\b(?:purchase|buy|send|codes?|numbers?|scratch)|(?:purchase|buy|send)[^.\n]{0,40}gift\s?cards?/i],
  ['overpayment', /(?:overpa(?:y|id|yment)|send (?:back )?the (?:difference|remainder|excess|balance)|refund the (?:difference|excess|extra|balance)|(?:forward|wire|send) the (?:rest|remaining|balance|extra)[^.\n]{0,40}(?:to (?:our|the|my)|agent|shipper|vendor|photographer))/i],
  ['fee to release payment', /(?:pay|send|cover)[^.\n]{0,40}(?:fee|deposit|tax|charge|insurance|customs)[^.\n]{0,50}(?:release|unlock|receive|process|activate|before we can (?:pay|send|release))|(?:release|unlock|activation|clearance) fee\b|(?:processing|registration|onboarding) fee\b[^.\n]{0,60}(?:you|required|first|before)/i],
  ['credential request', /(?:(?:with|enter|provide|send|share|confirm) your [^.\n]{0,30}password|verification code|login (?:details|credentials|info)|your password|seed phrase|recovery phrase|one[- ]time (?:code|password)|\botp\b|2fa code|bank (?:login|password)|social security|ssn\b|log ?in to (?:verify|confirm|claim)|verify your (?:account|identity|tiktok)[^.\n]{0,40}(?:link|login|password|code))/i],
  ['untraceable payment', /western union|moneygram|crypto(?:currency)? wallet|bitcoin wallet|(?:pay|send|deposit)[^.\n]{0,30}(?:in|via|with) (?:bitcoin|btc|usdt|crypto)|cashier'?s che(?:ck|que)|certified che(?:ck|que)|mobile deposit/i],
  ['claim link', /click (?:this|the|on the|here)[^.\n]{0,30}(?:to )?(?:claim|verify|unlock|confirm your (?:account|identity|payment))/i]
]
