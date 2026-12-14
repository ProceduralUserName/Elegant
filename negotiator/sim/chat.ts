/**
 * Talk to the service by hand, one email at a time, as a brand would:
 *   npx tsx sim/chat.ts <session-name> "<email body>" [--subject="..."] [--from=someone@brand.example]
 *   npx tsx sim/chat.ts <session-name> - <<'EOF' ... EOF   the same, with the email read from standard input
 *   npx tsx sim/chat.ts <session-name> --tick        move the clock five days on and send any reminder
 *   npx tsx sim/chat.ts <session-name> --state       show the deal as the engine sees it
 *   npx tsx sim/chat.ts <session-name> --interactive (or: npm run chat)   type emails at a prompt, one after another
 * State is kept in .chat/<session-name>. With ANTHROPIC_API_KEY set the model reader is used; without it the rules
 * reader runs alone, and a first email that is held is released as the creator would release a genuine one (the
 * output says so), so the thread can be played through.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { MemoryMailer } from '../src/service/mail.ts'
import { Service } from '../src/service/service.ts'
import { FileStore } from '../src/service/store.ts'
import { creator } from './run.ts'

const argv = process.argv.slice(2)
const interactive = argv.includes('--interactive') || argv.length === 0
const named = argv.length > 0 && !argv[0]!.startsWith('--')
const session = named ? argv[0]! : `chat-${Date.now()}`
const rest = named ? argv.slice(1) : argv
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
const withModel = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
const service = new Service(store, mailer, { llm: withModel ? {} : false, now: () => new Date(clock.t), maxRepliesPerDay: 1000 })
if (!store.creators().length) service.putCreator(structuredClone(creator), INBOX)
const show = () => { for (const m of mailer.sent) console.log(`--- reply ---\n${m.text}\n`); mailer.sent.length = 0 }

const state = () => {
  const d = store.deals()[0]
  console.log(JSON.stringify(d ? { status: d.deal.status, agreed: d.deal.agreed?.terms ?? null, position: d.deal.position, details: d.deal.details, closing: d.deal.closing, openTasks: store.tasks({ open: true }).map(t => `${t.kind}: ${t.text}`), log: d.deal.log.slice(-8) } : null, null, 1))
}
const tick = async () => {
  clock.t += 5 * 86_400_000
  const r = await service.tick()
  console.log(r.reminders ? '' : '[no reminder sent]')
  show()
}
const send = async (body: string) => {
  clock.t += 3 * 3_600_000
  clock.n++
  const from = flag('from') ?? 'contact@brand.example'
  const last = store.deals()[0]?.messageIds.at(-1)
  const r = await service.receive({
    messageId: `<m${clock.n}@brand.example>`, from, fromName: null, to: [INBOX], subject: flag('subject') ?? (clock.n === 1 ? 'Collaboration' : 'Re: Collaboration'),
    text: body.replace(/\\n/g, '\n'), inReplyTo: last ?? null, references: last ? [last] : [], receivedAt: new Date(clock.t).toISOString(), automatic: false, bulk: false
  })
  console.log(`[engine: ${r.action}${r.events.length ? '; events: ' + r.events.join(', ') : ''}]`)
  for (const t of r.tasks) console.log(`[task for the creator, ${t.kind}: ${t.text}]`)
  if (r.action === 'HOLD' && r.dealId && clock.n === 1 && !withModel) {
    const again = await service.release(r.dealId, 'deal')
    console.log(`[first email was held because no model reader checked it; released as a genuine deal -> ${again?.action}]`)
    for (const t of again?.tasks ?? []) console.log(`[task for the creator, ${t.kind}: ${t.text}]`)
  }
  if (!mailer.sent.length) console.log('[no reply sent]')
  show()
}
const save = () => writeFileSync(clockFile, JSON.stringify(clock))

if (interactive) {
  console.log(`You are the brand, writing to ${creator.handle}. Session "${session}" (kept in ${dir}).`)
  console.log(withModel ? 'Model reader: on.' : 'Model reader: off (no ANTHROPIC_API_KEY), rules reader only.')
  console.log('Type an email and press Enter (write \\n for a line break). Commands: /state  /tick (five days pass)  /quit\n')
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'brand> ' })
  rl.prompt()
  for await (const raw of rl) {
    const line = raw.trim()
    if (line === '/quit' || line === '/exit') break
    if (line) {
      try {
        if (line === '/state') state()
        else if (line === '/tick') await tick()
        else await send(line)
      } catch (error) { console.error(`[error: ${error instanceof Error ? error.message : String(error)}]`) }
      save()
    }
    rl.prompt()
  }
  rl.close()
} else if (rest.includes('--state')) state()
else if (rest.includes('--tick')) await tick()
else if (text) await send(text)
save()
