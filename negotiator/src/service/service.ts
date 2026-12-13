/** The standalone service: an email comes in, the deal moves, a reply goes out, the creator gets a task when needed. */
import { randomUUID } from 'node:crypto'
import { followUp, handleInbound, handleInboundWithLlm, type InboundOptions, type Turn } from '../agent/pipeline.ts'
import type { Creator } from '../domain/creator.ts'
import { newDeal, type Deal } from '../domain/deal.ts'
import type { LlmReaderConfig } from '../llm/reader.ts'
import type { QuestionCategory, Signal } from '../reader/types.ts'
import { topicLabel } from '../writer/answers.ts'
import { draftAgreement } from '../writer/contract.ts'
import type { InboundMail, Mailer, OutboundMail } from './mail.ts'
import type { CreatorRecord, DealRecord, Store, TaskRecord } from './store.ts'

export interface ServiceOptions {
  /** Settings for the model reader, or false to run on the rules reader alone (every first email is then held for the creator). */
  llm?: LlmReaderConfig | false
  now?: () => Date
  /** Days of silence from the brand before a reminder goes out. */
  reminderAfterDays?: number
  /** Most replies sent in one thread in 24 hours; beyond it the thread is held. Stops reply loops with other machines. */
  maxRepliesPerDay?: number
  /** Called for every deal event (deal_agreed, contract_received, deal_complete, ...). */
  onEvent?: (event: { creatorId: string, dealId: string, event: string }) => void
}

export interface Received {
  status: 'handled' | 'duplicate' | 'no_creator' | 'ignored'
  dealId: string | null
  action: string | null
  replied: boolean
  tasks: TaskRecord[]
  events: string[]
}

const TOPICS: QuestionCategory[] = ['rates', 'audience', 'stats', 'availability', 'past_work', 'content_process', 'usage_rights', 'contract', 'shipping', 'payment', 'other']
const FREEMAIL = /@(?:gmail|googlemail|yahoo|outlook|hotmail|live|icloud|me|aol|proton|protonmail|gmx|mail|yandex|zoho|qq|163)\./
const domain = (a: string) => a.slice(a.indexOf('@') + 1)
const bare = (subject: string) => subject.replace(/^\s*(?:(?:re|fw|fwd|aw|sv)\s*:\s*)+/i, '').trim().toLowerCase()
const DAY = 86_400_000

export class Service {
  private store: Store
  private mailer: Mailer
  private opts: Required<Pick<ServiceOptions, 'reminderAfterDays' | 'maxRepliesPerDay'>> & ServiceOptions
  /** One email at a time: two emails in the same thread must never read the same deal state. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(store: Store, mailer: Mailer, opts: ServiceOptions = {}) {
    this.store = store
    this.mailer = mailer
    this.opts = { reminderAfterDays: 4, maxRepliesPerDay: 12, ...opts }
  }

  private now(): Date { return this.opts.now?.() ?? new Date() }
  private save(): void { (this.store as { flush?: () => void }).flush?.() }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  putCreator(creator: Creator, address: string): void {
    this.store.putCreator({ creator, address: address.trim().toLowerCase() })
    this.save()
  }

  receive(mail: InboundMail): Promise<Received> { return this.serial(() => this.receiveNow(mail)) }

  private findDeal(who: CreatorRecord, mail: InboundMail): DealRecord | null {
    const deals = this.store.deals(who.creator.id)
    const refs = new Set([mail.inReplyTo, ...mail.references].filter(Boolean) as string[])
    const byRef = deals.find(d => d.messageIds.some(id => refs.has(id)))
    if (byRef) return byRef
    const latest = (xs: DealRecord[]) => xs.sort((a, b) => (b.lastInboundAt ?? b.createdAt).localeCompare(a.lastInboundAt ?? a.createdAt))[0] ?? null
    const bySender = latest(deals.filter(d => d.brandAddresses.includes(mail.from)))
    if (bySender) return bySender
    // a colleague at the same company replying on the same subject, without the thread headers
    if (FREEMAIL.test(mail.from) || !bare(mail.subject)) return null
    return latest(deals.filter(d => d.brandAddresses.some(a => domain(a) === domain(mail.from)) && bare(d.subject) === bare(mail.subject)))
  }

  private task(rec: DealRecord, kind: TaskRecord['kind'], text: string): TaskRecord {
    const t: TaskRecord = { id: randomUUID(), creatorId: rec.creatorId, dealId: rec.id, kind, text, createdAt: this.now().toISOString(), resolvedAt: null, resolution: null }
    this.store.putTask(t)
    return t
  }

  private async sendReply(who: CreatorRecord, rec: DealRecord, to: string, text: string, inReplyTo: string | null, references: string[]): Promise<boolean> {
    const at = this.now().toISOString()
    const mail: OutboundMail = {
      messageId: `<${randomUUID()}@${domain(who.address)}>`,
      from: who.address,
      to,
      subject: /^\s*re\s*:/i.test(rec.subject) ? rec.subject : `Re: ${rec.subject || 'Partnership'}`,
      text,
      inReplyTo,
      references
    }
    rec.messageIds.push(mail.messageId)
    rec.lastOutboundAt = at
    this.store.addMessage({ id: mail.messageId, dealId: rec.id, direction: 'out', at, from: mail.from, to, subject: mail.subject, text, action: null, reasons: [] })
    const out = { mail, dealId: rec.id, status: 'pending' as const, attempts: 0, lastError: null as string | null, createdAt: at }
    this.store.putOutbox(out)
    return this.deliver(out)
  }

  private async deliver(out: ReturnType<Store['outbox']>[number]): Promise<boolean> {
    try {
      await this.mailer.send(out.mail)
      this.store.putOutbox({ ...out, status: 'sent', attempts: out.attempts + 1, lastError: null })
      return true
    } catch (error) {
      const attempts = out.attempts + 1
      const failed = attempts >= 5
      this.store.putOutbox({ ...out, status: failed ? 'failed' : 'pending', attempts, lastError: String((error as Error).message ?? error) })
      const rec = this.store.deal(out.dealId)
      if (failed && rec) this.task(rec, 'decision', `A reply could not be sent after ${attempts} attempts (${out.mail.to}). It is in the outbox; send it by hand or check the mail settings.`)
      return false
    }
  }

  private run(deal: Deal, text: string, creator: Creator, options: InboundOptions): Promise<Turn> {
    if (this.opts.llm === false) return Promise.resolve(handleInbound(deal, text, creator, null, { holdUncheckedFirstContact: true, ...options }))
    return handleInboundWithLlm(deal, text, creator, this.opts.llm ?? {}, options)
  }

  /** Apply one engine turn to the stored thread: save the deal, raise tasks, send the reply. */
  private async apply(who: CreatorRecord, rec: DealRecord, turn: Turn, replyTo: string, inReplyTo: string | null, references: string[]): Promise<{ replied: boolean, tasks: TaskRecord[] }> {
    rec.deal = turn.deal
    const tasks: TaskRecord[] = []
    const decided = new Set(turn.decision.escalate)
    for (const e of turn.escalations) {
      const kind = turn.decision.action === 'HOLD' ? 'review' : decided.has(e) || e.startsWith('Unclear terms') || e.startsWith('Reply blocked') ? 'decision' : 'question'
      tasks.push(this.task(rec, kind, e))
    }
    if (!rec.contract) {
      const draft = draftAgreement(rec.deal, who.creator, this.now().toISOString().slice(0, 10))
      if (draft) {
        rec.contract = draft
        tasks.push(this.task(rec, 'decision', 'The draft agreement is ready. Review it and send it to the brand\'s signer.'))
      }
    } else if (turn.events.includes('amendment_agreed')) {
      rec.contract = draftAgreement(rec.deal, who.creator, this.now().toISOString().slice(0, 10)) ?? rec.contract
    }
    for (const event of turn.events) this.opts.onEvent?.({ creatorId: rec.creatorId, dealId: rec.id, event })
    const replied = turn.email ? await this.sendReply(who, rec, replyTo, turn.email, inReplyTo, references) : false
    this.store.putDeal(rec)
    return { replied, tasks }
  }

  private async receiveNow(mail: InboundMail): Promise<Received> {
    const none = (status: Received['status']): Received => ({ status, dealId: null, action: null, replied: false, tasks: [], events: [] })
    if (this.store.hasMessage(mail.messageId)) return none('duplicate')
    const who = this.store.creators().find(c => mail.to.includes(c.address))
    if (!who) return none('no_creator')
    if (mail.from === who.address || !mail.from) return none('ignored')

    const at = mail.receivedAt
    let rec = this.findDeal(who, mail)
    const first = rec === null
    // a machine wrote it: never answered. A bounce in a live thread means our last email did not arrive.
    if (mail.automatic) {
      if (!rec) return none('ignored')
      const bounce = /mailer-daemon|postmaster/.test(mail.from) || /undeliver|delivery (?:status|fail)|returned mail|failure notice/i.test(mail.subject)
      this.store.addMessage({ id: mail.messageId, dealId: rec.id, direction: 'in', at, from: mail.from, to: who.address, subject: mail.subject, text: mail.text, action: 'WAIT', reasons: [bounce ? 'bounce' : 'automatic reply'] })
      const tasks = bounce ? [this.task(rec, 'review', 'Our last email in this thread could not be delivered.')] : []
      this.save()
      return { status: 'handled', dealId: rec.id, action: 'WAIT', replied: false, tasks, events: [] }
    }

    rec ??= {
      id: randomUUID(), creatorId: who.creator.id, brandAddresses: [], subject: mail.subject, deal: newDeal(''), messageIds: [],
      createdAt: at, lastInboundAt: null, lastOutboundAt: null, contract: null, held: null
    }
    if (first) rec.deal = newDeal(rec.id)
    if (!rec.brandAddresses.includes(mail.from)) rec.brandAddresses.push(mail.from)
    rec.messageIds.push(mail.messageId)
    rec.lastInboundAt = at

    const since = this.now().getTime() - DAY
    const recent = this.store.messages(rec.id).filter(m => m.direction === 'out' && Date.parse(m.at) > since).length
    if (recent >= this.opts.maxRepliesPerDay) {
      this.store.addMessage({ id: mail.messageId, dealId: rec.id, direction: 'in', at, from: mail.from, to: who.address, subject: mail.subject, text: mail.text, action: 'HOLD', reasons: ['too many replies in one day'] })
      const tasks = [this.task(rec, 'review', `This thread has had ${recent} replies from us in 24 hours, so the latest email was not answered. Check it is a person on the other side.`)]
      this.store.putDeal(rec)
      this.save()
      return { status: 'handled', dealId: rec.id, action: 'HOLD', replied: false, tasks, events: [] }
    }

    // the subject of a first email often carries the offer; replies repeat the old subject, so it is left out there
    const text = first && mail.subject.trim() && !/^\s*(?:re|fw|fwd)\s*:/i.test(mail.subject) ? `${mail.subject.trim()}\n\n${mail.text}` : mail.text
    const before = rec.deal
    const turn = await this.run(before, text, who.creator, mail.bulk ? { holdFirstContact: 'arrived through a mailing list' } : {})
    this.store.addMessage({
      id: mail.messageId, dealId: rec.id, direction: 'in', at, from: mail.from, to: who.address, subject: mail.subject, text: mail.text,
      action: turn.decision.action, reasons: [...turn.decision.reasons, ...turn.events]
    })
    const waiting = rec.held && before.heldFirst && turn.decision.action === 'HOLD' ? rec.held : null
    rec.held = turn.decision.action === 'HOLD'
      ? { messageId: mail.messageId, from: mail.from, text: waiting ? `${waiting.text}\n\n${text}` : text, before: waiting ? waiting.before : before, references: [...mail.references, mail.messageId] }
      : null
    const { replied, tasks } = await this.apply(who, rec, turn, mail.from, mail.messageId, [...mail.references, mail.messageId])
    this.save()
    return { status: 'handled', dealId: rec.id, action: turn.decision.action, replied, tasks, events: turn.events }
  }

  /** Call on a schedule (hourly is plenty): sends reminders on quiet threads and retries mail that failed to send. */
  tick(): Promise<{ reminders: number, retried: number, nudged: number }> {
    return this.serial(async () => {
      let reminders = 0
      let retried = 0
      for (const out of this.store.outbox('pending')) { await this.deliver(out); retried++ }
      const cutoff = this.now().getTime() - this.opts.reminderAfterDays * DAY
      for (const rec of this.store.deals()) {
        if (!rec.lastOutboundAt || Date.parse(rec.lastOutboundAt) > cutoff) continue
        if (rec.lastInboundAt && rec.lastInboundAt > rec.lastOutboundAt) continue
        const who = this.store.creator(rec.creatorId)
        const to = rec.brandAddresses.at(-1)
        if (!who || !to || rec.held) continue
        const reminder = followUp(rec.deal, who.creator)
        if (!reminder) continue
        rec.deal = reminder.deal
        const last = rec.messageIds.at(-1) ?? null
        await this.sendReply(who, rec, to, reminder.email, last, rec.messageIds.slice(-10))
        this.store.putDeal(rec)
        reminders++
      }
      // a question or decision the creator has left unanswered is raised with them again, so the brand is not left waiting
      let nudged = 0
      for (const t of this.store.tasks({ open: true })) {
        if (t.kind === 'event') continue
        if (Date.parse(t.nudgedAt ?? t.createdAt) > cutoff) continue
        t.nudgedAt = this.now().toISOString()
        this.store.putTask(t)
        this.opts.onEvent?.({ creatorId: t.creatorId, dealId: t.dealId, event: `still waiting for the creator: ${t.text}` })
        nudged++
      }
      this.save()
      return { reminders, retried, nudged }
    })
  }

  /**
   * The creator answers a task. For a question from a brand, the answer is saved as a fact (so the same question
   * is answered automatically next time) and sent to the brand in the creator's words.
   */
  resolveTask(id: string, input: { answer?: string, note?: string, send?: boolean } = {}): Promise<TaskRecord | null> {
    return this.serial(async () => {
      const t = this.store.task(id)
      if (!t || t.resolvedAt) return t
      const rec = this.store.deal(t.dealId)
      const who = this.store.creator(t.creatorId)
      const answer = input.answer?.trim()
      if (t.kind === 'question' && answer && rec && who) {
        const topic = TOPICS.find(c => t.text.startsWith(topicLabel(c) + ': ')) ?? 'other'
        if (topic !== 'other' && topic !== 'rates') {
          who.creator.facts.push({ topic, text: answer })
          this.store.putCreator(who)
        }
        const to = rec.brandAddresses.at(-1)
        if (input.send !== false && to && ['open', 'agreed', 'complete'].includes(rec.deal.status)) {
          const hi = `Hi${rec.deal.contactName ? ' ' + rec.deal.contactName : ''},`
          const body = `${hi}\n\nComing back to you on ${topicLabel(topic)}:\n\n${answer}\n\n${who.creator.signoff}`
          await this.sendReply(who, rec, to, body, rec.messageIds.at(-1) ?? null, rec.messageIds.slice(-10))
          this.store.putDeal(rec)
        }
      }
      const done = { ...t, resolvedAt: this.now().toISOString(), resolution: answer ?? input.note ?? 'done' }
      this.store.putTask(done)
      this.save()
      return done
    })
  }

  /**
   * The creator has read a held email. 'deal': it is genuine, handle it (listing in `confirm` any of cancel,
   * unsubscribe, change_terms or hostile that it really is). 'spam': drop the thread and never answer it.
   */
  release(dealId: string, verdict: 'deal' | 'spam', confirm: Signal[] = []): Promise<Received | null> {
    return this.serial(async () => {
      const rec = this.store.deal(dealId)
      const who = rec && this.store.creator(rec.creatorId)
      if (!rec || !who || !rec.held) return null
      const held = rec.held
      rec.held = null
      for (const t of this.store.tasks({ dealId, open: true })) if (t.kind === 'review') this.store.putTask({ ...t, resolvedAt: this.now().toISOString(), resolution: verdict })
      if (verdict === 'spam') {
        rec.deal = { ...rec.deal, status: 'spam' }
        this.store.putDeal(rec)
        this.save()
        return { status: 'handled', dealId, action: 'IGNORE', replied: false, tasks: [], events: [] }
      }
      const turn = await this.run(held.before, held.text, who.creator, { creatorSays: { confirm } })
      if (turn.decision.action === 'HOLD') rec.held = held
      const { replied, tasks } = await this.apply(who, rec, turn, held.from, held.messageId, held.references)
      this.save()
      return { status: 'handled', dealId, action: turn.decision.action, replied, tasks, events: turn.events }
    })
  }

  /** The creator writes to the brand directly in this thread. */
  sendManual(dealId: string, text: string): Promise<boolean> {
    return this.serial(async () => {
      const rec = this.store.deal(dealId)
      const who = rec && this.store.creator(rec.creatorId)
      const to = rec?.brandAddresses.at(-1)
      if (!rec || !who || !to || !text.trim()) return false
      await this.sendReply(who, rec, to, text, rec.messageIds.at(-1) ?? null, rec.messageIds.slice(-10))
      this.store.putDeal(rec)
      this.save()
      return true
    })
  }

  /** The creator puts a deal the engine handed over back into automatic handling, or closes it. */
  setStatus(dealId: string, status: 'open' | 'lost' | 'spam'): Promise<DealRecord | null> {
    return this.serial(async () => {
      const rec = this.store.deal(dealId)
      if (!rec) return null
      if (status === 'open') {
        if (rec.deal.status !== 'escalated') return rec
        rec.deal = { ...rec.deal, status: rec.deal.agreed ? 'agreed' : 'open', clarifyCount: 0, confirmCount: 0, unknownCount: 0 }
      } else {
        rec.deal = { ...rec.deal, status }
      }
      rec.held = null
      this.store.putDeal(rec)
      this.save()
      return rec
    })
  }
}
