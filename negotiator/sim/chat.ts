/**
 * Talk to the service by hand, one email at a time, as a brand would:
 *   npx tsx sim/chat.ts <session-name> "<email body>" [--subject="..."] [--from=someone@brand.example]
 *   npx tsx sim/chat.ts <session-name> - <<'EOF' ... EOF   the same, with the email read from standard input
 *   npx tsx sim/chat.ts <session-name> --tick        move the clock five days on and send any reminder
 *   npx tsx sim/chat.ts <session-name> --state       show the deal as the engine sees it
 * State is kept in .chat/<session-name>. No model reader is used; a first email that is held is released
 * as the creator would release a genuine one (the output says so), so the thread can be played through.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { MemoryMailer } from '../src/service/mail.ts'
import { Service } from '../src/service/service.ts'
import { FileStore } from '../src/service/store.ts'
import { creator } from './run.ts'

const [session, ...rest] = process.argv.slice(2)
if (!session) { console.error('usage: chat.ts <session> "<email>"'); process.exit(1) }
const flag = (k: string) => rest.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
// the body comes from the argument, or from standard input when the argument is '-' (so no shared helper file is needed)
const arg = rest.find(a => !a.startsWith('--'))
const text = arg === '-' ? readFileSync(0, 'utf8').trim() : arg
const dir = `.chat/${session.replace(/[^\w-]/g, '_')}`
mkdirSync(dir, { recursive: true })
const clockFile = `${dir}/clock.json`
const clock = existsSync(clockFile) ? JSON.parse(readFileSync(clockFile, 'utf8')) as { t: number, n: number } : { t: Date.parse('2026-03-02T09:00:00Z'), n: 0 }
const store = new FileStore(dir)
const mailer = new MemoryMailer()
const INBOX = 'partnerships@mayacooks.example'
const service = new Service(store, mailer, { llm: false, now: () => new Date(clock.t), maxRepliesPerDay: 1000 })
if (!store.creators().length) service.putCreator(structuredClone(creator), INBOX)
const show = () => { for (const m of mailer.sent) console.log(`--- reply ---\n${m.text}\n`); mailer.sent.length = 0 }

if (rest.includes('--state')) {
  const d = store.deals()[0]
  console.log(JSON.stringify(d ? { status: d.deal.status, agreed: d.deal.agreed?.terms ?? null, position: d.deal.position, details: d.deal.details, closing: d.deal.closing, openTasks: store.tasks({ open: true }).map(t => `${t.kind}: ${t.text}`), log: d.deal.log.slice(-8) } : null, null, 1))
} else if (rest.includes('--tick')) {
  clock.t += 5 * 86_400_000
  const r = await service.tick()
  console.log(r.reminders ? '' : '[no reminder sent]')
  show()
} else if (text) {
  clock.t += 3 * 3_600_000
  clock.n++
  const from = flag('from') ?? 'contact@brand.example'
  const last = store.deals()[0]?.messageIds.at(-1)
  const r = await service.receive({
    messageId: `<m${clock.n}@brand.example>`, from, fromName: null, to: [INBOX], subject: flag('subject') ?? (clock.n === 1 ? 'Collaboration' : 'Re: Collaboration'),
    text: text.replace(/\\n/g, '\n'), inReplyTo: last ?? null, references: last ? [last] : [], receivedAt: new Date(clock.t).toISOString(), automatic: false, bulk: false
  })
  console.log(`[engine: ${r.action}${r.events.length ? '; events: ' + r.events.join(', ') : ''}]`)
  for (const t of r.tasks) console.log(`[task for the creator, ${t.kind}: ${t.text}]`)
  if (r.action === 'HOLD' && r.dealId && clock.n === 1) {
    const again = await service.release(r.dealId, 'deal')
    console.log(`[first email was held because no model reader checked it; released as a genuine deal -> ${again?.action}]`)
    for (const t of again?.tasks ?? []) console.log(`[task for the creator, ${t.kind}: ${t.text}]`)
  }
  if (!mailer.sent.length) console.log('[no reply sent]')
  show()
}
writeFileSync(clockFile, JSON.stringify(clock))
