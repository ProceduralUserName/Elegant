/** Starts the service: `npm start`. Settings come from the environment (see .env.example). */
import { createApi } from './http.ts'
import { MemoryMailer, SmtpMailer } from './mail.ts'
import { Service } from './service.ts'
import { FileStore } from './store.ts'

const env = process.env
const token = env.API_TOKEN
if (!token || token.length < 16) {
  console.error('Set API_TOKEN to a random string of at least 16 characters.')
  process.exit(1)
}
const store = new FileStore(env.DATA_DIR ?? './data')
const mailer = env.SMTP_URL ? new SmtpMailer(env.SMTP_URL) : new MemoryMailer()
const withModel = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)
const service = new Service(store, mailer, {
  llm: withModel ? {} : false,
  reminderAfterDays: Number(env.REMINDER_AFTER_DAYS ?? 4),
  onEvent: e => console.log(`event ${e.event} deal=${e.dealId}`)
})

const port = Number(env.PORT ?? 8787)
createApi(service, store, token).listen(port, env.HOST ?? '127.0.0.1', () => {
  console.log(`negotiator listening on ${env.HOST ?? '127.0.0.1'}:${port}`)
  if (!withModel) console.log('No ANTHROPIC_API_KEY: running on the rules reader alone. Every first email from a new sender is held for the creator.')
  if (!env.SMTP_URL) console.log('No SMTP_URL: replies are written to the outbox (GET /outbox) and not sent.')
})
// reminders and retries of unsent mail
setInterval(() => { service.tick().catch(error => console.error(error)) }, 60 * 60 * 1000).unref()
