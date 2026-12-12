/** A plain-text draft of the agreement, written only from the agreed terms and the details the brand gave. */
import type { Creator } from '../domain/creator.ts'
import type { Deal } from '../domain/deal.ts'
import { days, money, plural } from '../domain/terms.ts'
import { REQUIRED_DETAILS } from '../engine/engine.ts'

/** Null until terms are agreed and the brand has given its legal name, signer and signer's email. */
export function draftAgreement(deal: Deal, creator: Creator, date: string): string | null {
  const o = deal.agreed
  if (!o || REQUIRED_DETAILS.some(k => !deal.details[k])) return null
  const t = o.terms
  const d = deal.details
  const party = creator.legalName ?? creator.handle
  const lines: string[] = []
  const deliver: string[] = []
  if (t.videos) deliver.push(plural(t.videos, 'TikTok video'))
  if (t.liveStreams) deliver.push(plural(t.liveStreams, 'TikTok live stream'))

  const pay: string[] = []
  if (t.totalFee > 0) {
    const upfront = Math.round(t.totalFee * t.upfrontPct) / 100
    if (t.upfrontPct >= 100) pay.push(`A fee of ${money(t.totalFee)}, payable in full before the first post.`)
    else if (t.upfrontPct <= 0) pay.push(`A fee of ${money(t.totalFee)}, payable within ${days(t.netDays)} of the last post.`)
    else pay.push(`A fee of ${money(t.totalFee)}: ${money(upfront)} (${t.upfrontPct}%) before the first post and ${money(t.totalFee - upfront)} within ${days(t.netDays)} of the last post.`)
  }
  if (t.commissionPct) pay.push(`A commission of ${t.commissionPct}% on sales attributed to the content through TikTok Shop.`)
  if (t.productValue) pay.push(`Product worth ${money(t.productValue)}, supplied free of charge and kept by the Creator.`)
  if (!pay.length) pay.push('No cash fee is payable.')

  const rights: string[] = []
  rights.push(t.usageRightsDays
    ? `The Brand may reuse the content on its own channels ${t.usageRightsDays >= 36500 ? 'in perpetuity' : `for ${days(t.usageRightsDays)} from the first post`}.`
    : 'The Brand may reshare the content organically with credit. No other usage rights are granted.')
  rights.push(t.sparkAdsDays
    ? `The Creator will provide Spark Ads authorisation for ${days(t.sparkAdsDays)} from the first post.`
    : 'No paid-ads authorisation (Spark Ads) is included.')
  rights.push(t.exclusivityDays
    ? `The Creator will not promote competing products in the same category for ${days(t.exclusivityDays)} from the first post.`
    : 'No exclusivity applies.')

  lines.push(
    'COLLABORATION AGREEMENT (DRAFT)',
    `Reference: ${deal.id}`,
    `Date: ${date}`,
    '',
    'PARTIES',
    `Brand: ${d.legalName}, signing through ${d.signerName} (${d.signerEmail}).`,
    `Creator: ${party} (${creator.handle}).`,
    '',
    '1. DELIVERABLES',
    `The Creator will produce and post ${deliver.join(' and ') || 'the agreed content'}.`,
    `Content goes live within ${days(t.turnaroundDays)} of the Creator receiving the product${d.postDate ? ` (date requested by the Brand: ${d.postDate})` : ''}.`,
    `${plural(t.revisions, 'round')} of revisions ${t.revisions === 1 ? 'is' : 'are'} included.`,
    '',
    '2. PAYMENT',
    ...pay,
    ...(d.billingEmail ? [`Invoices are sent to ${d.billingEmail}.`] : []),
    '',
    '3. RIGHTS',
    ...rights,
    'The Creator owns the content. The rights above are the only rights granted.',
    '',
    '4. GENERAL',
    'The Creator will disclose the partnership as the platform and the law require.',
    'The Brand is responsible for the accuracy of product claims it asks the Creator to make.',
    'Changes to this agreement are valid only when both parties confirm them in writing.',
    '',
    'SIGNATURES',
    `For the Brand: ${d.signerName}, ${d.legalName}        Date:`,
    `For the Creator: ${party}        Date:`,
    '',
    'This draft was generated from the terms agreed by email. Have it reviewed before signing.'
  )
  return lines.join('\n')
}
