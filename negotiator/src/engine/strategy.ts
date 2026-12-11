import type { Policy } from '../domain/policy.ts'

/** The lowest we may ask at a given round: starts at the anchor, reaches the floor at maxRounds. */
export function curveAsk(round: number, policy: Policy): number {
  const { anchorRatio, floorRatio, maxRounds, beta } = policy.strategy
  const t = Math.min(Math.max(round, 0), maxRounds) / maxRounds
  return floorRatio + (anchorRatio - floorRatio) * (1 - Math.pow(t, 1 / beta))
}

/**
 * Our ask for this round. Three rules, in this order of precedence:
 *  1. never below the floor, never above what we asked last time;
 *  2. never below the time curve for this round;
 *  3. step down from the last ask by what the brand moved (times reciprocity), or by a small
 *     minimum step if they did not move.
 * The final round goes to the floor: it is the last chance to close.
 */
export function nextAsk(lastAsk: number | null, round: number, brandMove: number, policy: Policy): number {
  const { anchorRatio, floorRatio, maxRounds, minStepShare, reciprocity } = policy.strategy
  if (lastAsk === null) return anchorRatio
  if (round >= maxRounds) return floorRatio
  const step = Math.max(minStepShare * (anchorRatio - floorRatio), reciprocity * Math.max(0, brandMove))
  const ask = Math.max(curveAsk(round, policy), lastAsk - step, floorRatio)
  return Math.min(ask, lastAsk)
}
