/**
 * Replay a recorded thread of brand emails through the service, with no model reader:
 *   npx tsx sim/replay.ts test/corpus/play/p6.json [--full]
 * Prints, per email, what the engine did. The threads in test/corpus/play were written by agents playing
 * brand contacts against the running service; they are used for regression, not for scoring.
 */
import { readFileSync } from 'node:fs'
import { MemoryMailer } from '../src/service/mail.ts'
import { Service } from '../src/service/service.ts'
import { MemoryStore } from '../src/service/store.ts'
import { creator } from './run.ts'

export interface Step { text: string, action: string, events: string[], tasks: string[], reply: string | null, status: string, offers: { pkg: string, fee: number, kind: string }[] }

export async function replay(emails: string[]): Promise<{ steps: Step[], store: MemoryStore }> {
  let t = Date.parse('2026-03-02T09:00:00Z')
  const store = new MemoryStore()
  const mailer = new MemoryMailer()
  const INBOX = 'partnerships@mayacooks.example'
  const service = new Service(store, mailer, { llm: false, now: () => new Date(t), maxRepliesPerDay: 1000 })
  service.putCreator(structuredClone(creator), INBOX)
  const steps: Step[] = []
  let n = 0
  for (const text of emails) {
    // a recorded pause: five days pass and any reminder goes out
    if (text.trim() === '--tick') { t += 5 * 86_400_000; await service.tick(); steps.push({ text, action: 'TICK', events: [], tasks: [], reply: mailer.sent.map(m => m.text).join('\n---\n') || null, status: store.deals()[0]?.deal.status ?? '', offers: [] }); mailer.sent.length = 0; continue }
    t += 3 * 3_600_000
    n++
    const last = store.deals()[0]?.messageIds.at(-1)
    let r = await service.receive({ messageId: `<m${n}@brand.example>`, from: 'contact@brand.example', fromName: null, to: [INBOX], subject: n === 1 ? 'Collaboration' : 'Re: Collaboration', text, inReplyTo: last ?? null, references: last ? [last] : [], receivedAt: new Date(t).toISOString(), automatic: false, bulk: false })
    if (r.action === 'HOLD' && r.dealId && n === 1) r = (await service.release(r.dealId, 'deal')) ?? r
    steps.push({ text, action: r.action ?? "", events: r.events, tasks: r.tasks.map(x => `${x.kind}: ${x.text}`), reply: mailer.sent.map(m => m.text).join('\n---\n') || null, status: store.deals()[0]?.deal.status ?? '', offers: (r.action === 'COUNTER' || r.action === 'CONFIRM' ? store.deals()[0]?.deal.lastProposal ?? [] : []).map(o => ({ pkg: JSON.stringify({ ...o.terms, totalFee: 0 }), fee: o.terms.totalFee, kind: o.kind })) })
    mailer.sent.length = 0
  }
  return { steps, store }
}

if (process.argv[1]?.endsWith('replay.ts')) {
  const file = process.argv[2]!
  const full = process.argv.includes('--full')
  const { steps, store } = await replay(JSON.parse(readFileSync(file, 'utf8')) as string[])
  steps.forEach((s, i) => {
    console.log(`\n#${i + 1} ${full ? s.text : s.text.replace(/\s+/g, ' ').slice(0, 150)}`)
    console.log(`  => ${s.action} [${s.status}] ${s.events.join(',')}`)
    for (const x of s.tasks) console.log(`  task ${x.slice(0, 140)}`)
    if (s.reply) console.log(full ? s.reply.replace(/^/gm, '  | ') : '  | ' + s.reply.replace(/\s+/g, ' ').slice(0, 330))
  })
  const d = store.deals()[0]?.deal
  console.log('\n', JSON.stringify({ status: d?.status, agreed: d?.agreed?.terms, details: d?.details, closing: d?.closing }))
}
