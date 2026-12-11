import type { Policy } from '../domain/policy.ts'
import type { FullTerms, TermKey } from '../domain/terms.ts'

export interface Change { key: TermKey, from: number, to: number }

/** Bring a package inside the creator's hard limits. `changes` lists what had to move. */
export function clamp(t: FullTerms, policy: Policy): { terms: FullTerms, changes: Change[] } {
  const l = policy.limits
  const out = { ...t }
  const changes: Change[] = []
  const set = (key: TermKey, to: number) => {
    if (out[key] !== to) { changes.push({ key, from: out[key], to }); out[key] = to }
  }
  if (out.videos > l.maxVideos) set('videos', l.maxVideos)
  if (out.videos > 0 && out.videos < l.minVideos) set('videos', l.minVideos)
  if (out.liveStreams > l.maxLiveStreams) set('liveStreams', l.maxLiveStreams)
  if (out.usageRightsDays > l.maxUsageDays) set('usageRightsDays', l.maxUsageDays)
  if (out.sparkAdsDays > l.maxSparkDays) set('sparkAdsDays', l.maxSparkDays)
  if (out.exclusivityDays > l.maxExclusivityDays) set('exclusivityDays', l.maxExclusivityDays)
  if (out.revisions > l.maxRevisions) set('revisions', l.maxRevisions)
  if (out.turnaroundDays < l.minTurnaroundDays) set('turnaroundDays', l.minTurnaroundDays)
  if (out.upfrontPct < l.minUpfrontPct) set('upfrontPct', l.minUpfrontPct)
  if (out.netDays > l.maxNetDays) set('netDays', l.maxNetDays)
  return { terms: out, changes }
}

export function violations(t: FullTerms, policy: Policy): Change[] {
  return clamp(t, policy).changes
}
