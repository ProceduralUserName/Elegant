/**
 * A small trained text classifier for sorting the inbox. It is a second opinion beside the hand-written rules:
 * a linear model over words, word pairs and the rules that fired, trained by sim/train-classifier.ts on
 * labelled emails (test/corpus/train). It reads wording the rules have never seen far better than the rules do.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Category, Signal } from './types.ts'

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

// ── signals inside a thread ──

/** Signals the trained reader covers. A bare thank-you and the language check stay with the rules. */
export const LEARNED_SIGNALS = ['stall', 'call_request', 'attachment', 'contract_sent', 'contract_signed', 'product_shipped', 'payment_sent', 'brief_sent', 'revision_request', 'content_approved', 'change_terms', 'cancel', 'chase', 'unsubscribe', 'hostile', 'handoff'] as const satisfies readonly Signal[]

export type SignalWeights = Partial<Record<Signal, { bias: number, w: Record<string, number> }>>

const stem = (w: string) => w.length > 4 ? w.replace(/(?:ing|ed|es|s|ly)$/, '') : w
export function signalFeatures(text: string, phase: 'negotiating' | 'agreed', ruleSignals: string[]): string[] {
  const base = features(text, [`phase ${phase}`, ...ruleSignals.map(s => `sig ${s}`)])
  if (!process.env.SIG_X) return base
  // stems, and pairs of stems one word apart: "left on tuesday's run" and "leaving on the run" share marks
  const words = text.toLowerCase().replace(/https?:\/\/\S+/g, ' ').match(/[a-z][a-z']*[a-z]|[a-z]/g) ?? []
  const st = words.map(stem)
  const out = new Set(base)
  for (let i = 0; i < st.length; i++) {
    out.add('s:' + st[i])
    if (i + 1 < st.length) out.add('s:' + st[i] + '_' + st[i + 1])
    if (i + 2 < st.length) out.add('g:' + st[i] + '_' + st[i + 2])
  }
  return [...out]
}

let loadedSignals: SignalWeights | null | undefined
/** Probability of each covered signal, or null when no trained weights are present. */
export function predictSignals(text: string, phase: 'negotiating' | 'agreed', ruleSignals: string[]): Partial<Record<Signal, number>> | null {
  if (loadedSignals === undefined) {
    try { loadedSignals = JSON.parse(readFileSync(fileURLToPath(new URL('./learned-signals.json', import.meta.url)), 'utf8')) as SignalWeights } catch { loadedSignals = null }
  }
  if (!loadedSignals) return null
  const feats = signalFeatures(text, phase, ruleSignals)
  const scale = 1 / Math.sqrt(feats.length || 1)
  const out: Partial<Record<Signal, number>> = {}
  for (const s of LEARNED_SIGNALS) {
    const m = loadedSignals[s]
    if (!m) continue
    let z = m.bias
    for (const f of feats) { const v = m.w[f]; if (v) z += v * scale }
    out[s] = 1 / (1 + Math.exp(-z))
  }
  return out
}
