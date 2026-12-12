/** What the service keeps. One small interface so the files can be swapped for a database later. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Creator } from '../domain/creator.ts'
import type { Deal } from '../domain/deal.ts'
import type { OutboundMail } from './mail.ts'

export interface CreatorRecord {
  creator: Creator
  /** The partnerships inbox the service answers from. */
  address: string
}

export interface DealRecord {
  id: string
  creatorId: string
  /** Everyone on the brand's side who has written in this thread; the first is who we reply to. */
  brandAddresses: string[]
  subject: string
  deal: Deal
  /** Message-IDs seen or sent in this thread, used to match replies. */
  messageIds: string[]
  createdAt: string
  lastInboundAt: string | null
  lastOutboundAt: string | null
  /** Draft agreement text, once terms and signer details are in. */
  contract: string | null
  /** The last email, when it was held for the creator, with the deal as it stood before it. */
  held: { messageId: string, from: string, text: string, before: Deal, references: string[] } | null
}

export interface MessageRecord {
  id: string
  dealId: string
  direction: 'in' | 'out'
  at: string
  from: string
  to: string
  subject: string
  text: string
  /** What the engine did with an inbound message. */
  action: string | null
  reasons: string[]
}

export interface TaskRecord {
  id: string
  creatorId: string
  dealId: string
  /** question: the brand asked something only the creator knows. review: an email was held. decision: the creator must decide something. event: for information. */
  kind: 'question' | 'review' | 'decision' | 'event'
  text: string
  createdAt: string
  resolvedAt: string | null
  resolution: string | null
  /** When the creator was last reminded that this is still waiting for them. */
  nudgedAt?: string | null
}

export interface OutboxRecord {
  mail: OutboundMail
  dealId: string
  status: 'pending' | 'sent' | 'failed'
  attempts: number
  lastError: string | null
  createdAt: string
}

export interface Store {
  creators(): CreatorRecord[]
  creator(id: string): CreatorRecord | null
  putCreator(rec: CreatorRecord): void
  deals(creatorId?: string): DealRecord[]
  deal(id: string): DealRecord | null
  putDeal(rec: DealRecord): void
  messages(dealId: string): MessageRecord[]
  hasMessage(id: string): boolean
  addMessage(rec: MessageRecord): void
  tasks(filter?: { creatorId?: string, dealId?: string, open?: boolean }): TaskRecord[]
  task(id: string): TaskRecord | null
  putTask(rec: TaskRecord): void
  outbox(status?: OutboxRecord['status']): OutboxRecord[]
  putOutbox(rec: OutboxRecord): void
}

interface Data {
  creators: Record<string, CreatorRecord>
  deals: Record<string, DealRecord>
  messages: Record<string, MessageRecord[]>
  messageIds: Record<string, 1>
  tasks: Record<string, TaskRecord>
  outbox: Record<string, OutboxRecord>
}

const empty = (): Data => ({ creators: {}, deals: {}, messages: {}, messageIds: {}, tasks: {}, outbox: {} })

/** Everything in memory. Used by tests, and as the base of the file store. */
export class MemoryStore implements Store {
  protected data: Data = empty()
  protected changed(_part: keyof Data): void {}
  creators() { return Object.values(this.data.creators) }
  creator(id: string) { return this.data.creators[id] ?? null }
  putCreator(rec: CreatorRecord) { this.data.creators[rec.creator.id] = structuredClone(rec); this.changed('creators') }
  deals(creatorId?: string) { return Object.values(this.data.deals).filter(d => !creatorId || d.creatorId === creatorId) }
  deal(id: string) { return this.data.deals[id] ?? null }
  putDeal(rec: DealRecord) { this.data.deals[rec.id] = structuredClone(rec); this.changed('deals') }
  messages(dealId: string) { return this.data.messages[dealId] ?? [] }
  hasMessage(id: string) { return id in this.data.messageIds }
  addMessage(rec: MessageRecord) {
    (this.data.messages[rec.dealId] ??= []).push(rec)
    this.data.messageIds[rec.id] = 1
    this.changed('messages')
    this.changed('messageIds')
  }
  tasks(filter: { creatorId?: string, dealId?: string, open?: boolean } = {}) {
    return Object.values(this.data.tasks).filter(t => (!filter.creatorId || t.creatorId === filter.creatorId) && (!filter.dealId || t.dealId === filter.dealId)
      && (filter.open === undefined || (t.resolvedAt === null) === filter.open))
  }
  task(id: string) { return this.data.tasks[id] ?? null }
  putTask(rec: TaskRecord) { this.data.tasks[rec.id] = structuredClone(rec); this.changed('tasks') }
  outbox(status?: OutboxRecord['status']) { return Object.values(this.data.outbox).filter(o => !status || o.status === status) }
  putOutbox(rec: OutboxRecord) { this.data.outbox[rec.mail.messageId] = structuredClone(rec); this.changed('outbox') }
}

/**
 * One JSON file per collection in a directory, rewritten whole and swapped in by rename so a crash never
 * leaves half a file. Right for one process and thousands of deals; use a database behind the same
 * interface beyond that.
 */
export class FileStore extends MemoryStore {
  private dirty = new Set<keyof Data>()
  private dir: string
  constructor(dir: string) {
    super()
    this.dir = dir
    mkdirSync(dir, { recursive: true })
    for (const part of Object.keys(this.data) as (keyof Data)[]) {
      const file = join(dir, `${part}.json`)
      if (existsSync(file)) (this.data as unknown as Record<string, unknown>)[part] = JSON.parse(readFileSync(file, 'utf8'))
    }
  }
  protected override changed(part: keyof Data): void { this.dirty.add(part) }
  /** Write what changed. The service calls this after every email and every creator action. */
  flush(): void {
    for (const part of this.dirty) {
      const file = join(this.dir, `${part}.json`)
      writeFileSync(file + '.tmp', JSON.stringify(this.data[part]))
      renameSync(file + '.tmp', file)
    }
    this.dirty.clear()
  }
}
