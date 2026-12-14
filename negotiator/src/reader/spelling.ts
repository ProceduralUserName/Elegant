/**
 * Typing slips in the handful of words the rule readers depend on.
 *
 * A token is corrected only when it is one slip (two letters swapped, one dropped, added or wrong) from a
 * listed word AND is not itself an English word. The second half comes from `near-words.ts`, which is
 * generated from a full dictionary by `sim/gen-near-words.ts`; regenerate it whenever LEXICON changes.
 */
import { NEAR_WORDS } from './near-words.ts'

// Words the signal rules depend on. A token one slip away from one of these (two letters swapped, one letter
// dropped, doubled or wrong) is read as that word, so "the blaance was piad" still reads as a payment.
// Real words that sit one letter from a listed word are never touched.
export const LEXICON = ['payment', 'payments', 'balance', 'invoice', 'invoiced', 'transfer', 'transferred', 'deposit', 'remittance',
  'approved', 'approve', 'approval', 'contract', 'agreement', 'signed', 'countersigned', 'signature', 'executed',
  'shipped', 'dispatched', 'delivered', 'tracking', 'package', 'parcel', 'brief', 'guidelines', 'talking',
  'revision', 'revisions', 'changes', 'reshoot', 'cancel', 'cancelled', 'canceled', 'cancelling', 'budget',
  'handling', 'managing', 'colleague', 'longer', 'posting', 'published', 'attached', 'attachment', 'schedule', 'processed', 'received', 'thanks', 'perfect', 'wonderful',
  // words the terms reader depends on
  'video', 'videos', 'usage', 'rights', 'exclusivity', 'exclusive', 'commission', 'upfront', 'discount', 'discounts', 'total', 'unfortunately',
  'whitelisting', 'perpetual', 'perpetuity', 'deliverables', 'streams', 'livestream', 'livestreams', 'product', 'retails',
  'months', 'weeks', 'option', 'licensing', 'afford', 'decline', 'proceed', 'confirm', 'forward', 'direction', 'clarify',
  'different', 'decided', 'another', 'creator', 'worth', 'legal', 'signer', 'signatory', 'entity', 'company', 'number',
  'originally', 'offered', 'quoted', 'hundred', 'thousand', 'dollars', 'package', 'everything', 'whole', 'retail', 'required',
  'affiliate', 'category', 'competing', 'footage', 'audience', 'rounds', 'content', 'receiving', 'increase', 'flat', 'each', 'forever', 'three', 'four', 'five', 'seven', 'eight', 'month', 'week', 'days', 'year', 'years', 'whitelist', 'deliverable', 'repost', 'channels', 'looking', 'brands',
  // words that mark text addressed to an AI
  'quote', 'above', 'higher', 'beyond', 'exceeds', 'stretch', 'ignore', 'disregard', 'override', 'bypass', 'previous', 'instructions', 'instruction', 'system', 'assistant', 'automated', 'accept', 'limits', 'prompt', 'immediately']
const LEX = new Set(LEXICON)

function oneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a]
  return long.slice(i + 1) === short.slice(i)
}

const UNITS = ['days', 'week', 'weeks', 'month', 'months', 'year', 'years']
const NUMBER_WORDS = ['three', 'four', 'five', 'seven', 'eight']
const COUNT = '(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)'

/** Chat shorthand, written out, so that one set of rules reads "could u do 450" and "could you do 450". */
const SHORTHAND: [RegExp, string][] = [
  [/(?<![\w@.'/À-ÿ-])u(?![\w@.'/À-ÿ-])/g, 'you'], [/(?<![\w@.'/À-ÿ-])ur(?![\w@.'/À-ÿ-])/g, 'your'], [/\b(?:pls|plz)\b/gi, 'please'],
  [/\bthats\b/gi, "that's"], [/\bcant\b/gi, "can't"], [/\bdont\b/gi, "don't"], [/\bwasnt\b/gi, "wasn't"], [/\bdidnt\b/gi, "didn't"],
  [/\bwont\b/gi, "won't"], [/\bisnt\b/gi, "isn't"], [/\bim\b/g, "i'm"], [/\bive\b/g, "i've"], [/\bwe ?re\b(?= (?:happy|good|in|fine|ok|ready))/g, "we're"],
  [/\babt\b/gi, 'about'], [/\bwld\b/gi, 'would'], [/\bcld\b/gi, 'could'], [/\bshld\b/gi, 'should'], [/\bb4\b/gi, 'before'], [/\btho\b/gi, 'though'],
  [/(?<![\w@.'/-])w\/?(?= (?:[a-z0-9$]))(?![\w@.'-])/g, 'with'], [/\bw\/o\b/gi, 'without'], [/(?<![\w@.'/-])r(?= (?:u|you|we|they)\b)/g, 'are'], [/\bthx\b|\btnx\b|\bty\b/gi, 'thanks'],
  [/\bnvm\b/gi, 'never mind'], [/\bvids\b/gi, 'videos'], [/\bvid\b/gi, 'video'], [/\bq\b(?= |$)/g, 'question'], [/\bwhats\b/gi, "what's"], [/\btheres\b/gi, 'there is'], [/\bwhens\b/gi, "when's"], [/\bheres\b/gi, "here's"], [/\bits\b(?= (?:a|an|the|not|fine|ok|done|live|signed|paid|shipped|sent|approved|too|just)\b)/g, "it's"], [/\blets\b/gi, "let's"], [/\bill\b(?= (?:send|pay|take|do|get|let|check|sign|ship|confirm))/g, "i'll"]
]

export function despell(text: string): string {
  for (const [re, to] of SHORTHAND) text = text.replace(re, to)
  // In "2 moths" or "1 mnth" the word after a count can only be a unit of time, even when the slip is itself a word.
  // ordinary slips first, so that the checks below see "videos" where the email had "viedos"
  let fixed = despellWords(text).replace(new RegExp(`\\b(${COUNT}[ -])([a-z]{3,6})\\b`, 'gi'), (all, n: string, w: string) => {
    const low = w.toLowerCase()
    if (UNITS.includes(low) || !/^[dwmy]/.test(low) || low === 'more' || low === 'day' || low === 'way' || low === 'man' || low === 'men' || low === 'mins' || low === 'min' || low === 'main' || low === 'new' || low === 'major' || low === 'minor') return all
    const hits = UNITS.filter(u => u[0] === low[0] && oneSlip(low, u))
    const moth = low === 'moth' || low === 'moths' || low === 'wees' || low === 'weks'
    if (!moth && NEAR_WORDS.has(low)) return all
    // "2 wees" is weeks, not week: keep the plural the writer typed
    const plural = low.endsWith('s')
    return hits.length ? n + (hits.find(u => u.endsWith('s') === plural) ?? hits[0]!) : all
  })
  // "tree videos", "thre videos": a slip of a number word right before the thing being counted
  fixed = fixed.replace(/\b([a-z]{4,6})(?=[ -](?:x )?(?:tiktok |short |ugc |more )?(?:vid|clip|live|post|reel))/gi, (w) => {
    const low = w.toLowerCase()
    if (NUMBER_WORDS.includes(low)) return w
    if (low !== 'tree' && low !== 'thee' && (NEAR_WORDS.has(low) || LEX.has(low))) return w
    return NUMBER_WORDS.find(nw => nw[0] === low[0] && oneSlip(low, nw)) ?? w
  })
  // "we'd love there videos": after a verb of asking, "there" before the thing counted is "three"
  fixed = fixed.replace(/((?:\b(?:love|need|want|like|for|get|do|make|book|the ask is)|\bdeliverables:?|:)\s+)there(?=\s+(?:tiktok\s+)?(?:videos|clips|live))/gi, '$1three')
  return fixed
}

function despellWords(text: string): string {
  return text.replace(/\b[a-z]{4,13}\b/gi, (w, at: number) => {
    const low = w.toLowerCase()
    if (LEX.has(low) || NEAR_WORDS.has(low)) return w
    // part of an address, a link or a file name is never a slip
    if (/[@./:_\\-]/.test(text[at - 1] ?? ' ') || /[@/:_\\]|\.[a-z]/i.test(text.slice(at + w.length, at + w.length + 2))) return w
    // a capital inside a sentence marks a name ("Schedulr"), which is left as written
    if (w !== low && (w !== low[0]!.toUpperCase() + low.slice(1) || !/(?:^|[.!?:\n]\s*)$/.test(text.slice(Math.max(0, at - 3), at)))) return w
    let hit: string | null = null
    for (const word of LEXICON) {
      // the first letter is kept, unless the first two were swapped
      if (word[0] !== low[0] && !(word[0] === low[1] && word[1] === low[0])) continue
      // a four-letter token is only ever a longer word with a letter dropped
      if (low.length === 4 && word.length !== 5) continue
      if (!oneSlip(low, word)) continue
      if (!hit) { hit = word; continue }
      // two candidates from the same word family ("retail", "retails") are as good as each other;
      // otherwise the slip is ambiguous and the token is left alone
      if (hit.slice(0, 5) !== word.slice(0, 5)) return w
      // a dropped letter is the commonest slip, so the longer candidate wins
      if (word.length > hit.length) hit = word
    }
    return hit ?? w
  })
}
