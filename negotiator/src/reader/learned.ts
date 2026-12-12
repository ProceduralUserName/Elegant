/**
 * A small trained text classifier for sorting the inbox. It is a second opinion beside the hand-written rules:
 * a linear model over words, word pairs and the rules that fired, trained by sim/train-classifier.ts on
 * labelled emails (test/corpus/train). It reads wording the rules have never seen far better than the rules do.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Category } from './types.ts'

export const CATEGORIES: Category[] = ['deal', 'scam', 'spam', 'auto', 'other']

export interface Weights {
  bias: number[]
  /** feature → one weight per category, in CATEGORIES order */
  w: Record<string, number[]>
}

/** The features of one email: normalised words, pairs of neighbouring words, a few shape marks, and the rules that fired. */
export function features(text: string, ruleReasons: string[] = []): string[] {
  const t = text.toLowerCase()
    .replace(/https?:\/\/\S+|www\.\S+/g, ' urltoken ')
    .replace(/\S+@\S+\.\w+/g, ' emailtoken ')
    .replace(/[$€£]\s?\d[\d,.]*\s?k?\b|\b\d[\d,.]*\s?(?:usd|eur|gbp|dollars|euros)\b/g, m => (parseFloat(m.replace(/[^\d.]/g, '')) * (/k\b/.test(m) ? 1000 : 1) >= 5000 ? ' bigmoneytoken ' : ' moneytoken '))
    .replace(/\b\d{4,8}\b/g, ' codetoken ')
    .replace(/\b\d+(?:[.,]\d+)?%/g, ' pcttoken ')
    .replace(/\b\d[\d,.]*\b/g, ' numtoken ')
  const words = t.match(/[a-z][a-z']*[a-z]|[a-z]|[!?]/g) ?? []
  const out = new Set<string>()
  for (let i = 0; i < words.length; i++) {
    out.add(words[i]!)
    if (i + 1 < words.length) out.add(words[i] + '_' + words[i + 1])
  }
  const n = words.length
  out.add(n <= 12 ? 'len:xs' : n <= 40 ? 'len:s' : n <= 120 ? 'len:m' : 'len:l')
  const letters = text.replace(/[^a-zA-Z]/g, '')
  if (letters.length > 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.3) out.add('shape:caps')
  if (/\p{Extended_Pictographic}/u.test(text)) out.add('shape:emoji')
  if (/<\/?[a-z][^>]*>|&nbsp;|\{\{|\[\[/i.test(text)) out.add('shape:markup')
  for (const r of ruleReasons) out.add('rule:' + r)
  return [...out]
}

export function score(weights: Weights, feats: string[]): number[] {
  const z = [...weights.bias]
  const scale = 1 / Math.sqrt(feats.length || 1)
  for (const f of feats) {
    const w = weights.w[f]
    if (w) for (let k = 0; k < z.length; k++) z[k]! += w[k]! * scale
  }
  const m = Math.max(...z)
  const e = z.map(v => Math.exp(v - m))
  const s = e.reduce((a, b) => a + b, 0)
  return e.map(v => v / s)
}

let loaded: Weights | null | undefined
function weights(): Weights | null {
  if (loaded === undefined) {
    try { loaded = JSON.parse(readFileSync(fileURLToPath(new URL('./learned-weights.json', import.meta.url)), 'utf8')) as Weights } catch { loaded = null }
  }
  return loaded
}

/** Probability of each category, or null when no trained weights are present. */
export function predict(text: string, ruleReasons: string[] = []): Record<Category, number> | null {
  const w = weights()
  if (!w) return null
  const p = score(w, features(text, ruleReasons))
  return Object.fromEntries(CATEGORIES.map((c, i) => [c, p[i]!])) as Record<Category, number>
}
