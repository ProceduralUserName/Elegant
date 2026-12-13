/** The HTTP API. Plain node:http; every route needs the bearer token. */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { defaultPolicy } from '../domain/policy.ts'
import { fromJson, parseRaw } from './mail.ts'
import type { Service } from './service.ts'
import type { Store } from './store.ts'

const MAX_BODY = 5_000_000
const TOPIC = z.enum(['rates', 'audience', 'stats', 'availability', 'past_work', 'content_process', 'usage_rights', 'contract', 'shipping', 'payment', 'other'])
const SIGNAL = z.enum(['cancel', 'unsubscribe', 'change_terms', 'hostile'])
const CreatorBody = z.object({
  address: z.string().email(),
  handle: z.string().min(1),
  signoff: z.string().min(1),
  voice: z.enum(['creator', 'representative']).optional(),
  legalName: z.string().optional(),
  facts: z.array(z.object({ topic: TOPIC, text: z.string().min(1) })).default([]),
  /** Any part of the policy; what is left out keeps its default (or its current value on an update). */
  policy: z.record(z.string(), z.record(z.string(), z.unknown())).optional()
})

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

function json(buf: Buffer): unknown {
  try { return buf.length ? JSON.parse(buf.toString('utf8')) : {} } catch { throw new HttpError(400, 'body is not valid JSON') }
}

function merge<T extends object>(base: T, patch: Record<string, Record<string, unknown>> | undefined): T {
  if (!patch) return base
  const out = structuredClone(base) as unknown as Record<string, Record<string, unknown>>
  for (const [section, values] of Object.entries(patch)) {
    if (!(section in out)) throw new HttpError(400, `unknown policy section: ${section}`)
    for (const [k, v] of Object.entries(values)) {
      if (!(k in out[section]!) && section !== 'gmvPerVideo') throw new HttpError(400, `unknown policy setting: ${section}.${k}`)
      if (typeof v !== typeof out[section]![k] && section !== 'gmvPerVideo') throw new HttpError(400, `wrong type for policy setting: ${section}.${k}`)
      out[section]![k] = v
    }
  }
  return out as unknown as T
}

export function createApi(service: Service, store: Store, token: string): Server {
  const expected = Buffer.from(`Bearer ${token}`)
  const authorised = (req: IncomingMessage) => {
    const got = Buffer.from(req.headers.authorization ?? '')
    return got.length === expected.length && timingSafeEqual(got, expected)
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const parts = url.pathname.split('/').filter(Boolean)
    const is = (method: string, ...shape: (string | null)[]) => req.method === method && parts.length === shape.length && shape.every((s, i) => s === null || s === parts[i])
    if (is('GET', 'health')) return { ok: true }
    if (!authorised(req)) throw new HttpError(401, 'missing or wrong bearer token')

    // ── mail in ──
    if (is('POST', 'inbound')) {
      const raw = await body(req)
      const type = req.headers['content-type'] ?? ''
      const mail = /json/.test(type) ? fromJson(json(raw)) : await parseRaw(raw)
      return service.receive(mail)
    }
    if (is('POST', 'tick')) return service.tick()

    // ── creators ──
    if (is('GET', 'creators')) return store.creators()
    if (is('PUT', 'creators', null)) {
      const p = CreatorBody.parse(json(await body(req)))
      const current = store.creator(parts[1]!)
      const policy = merge(current?.creator.policy ?? defaultPolicy(), p.policy as Record<string, Record<string, unknown>> | undefined)
      if (policy.strategy.floorRatio > policy.strategy.anchorRatio) throw new HttpError(400, 'floorRatio cannot be above anchorRatio')
      service.putCreator({ id: parts[1]!, handle: p.handle, signoff: p.signoff, voice: p.voice, legalName: p.legalName, facts: p.facts, policy }, p.address)
      return store.creator(parts[1]!)
    }

    // ── deals ──
    if (is('GET', 'deals')) {
      const status = url.searchParams.get('status')
      return store.deals(url.searchParams.get('creator') ?? undefined).filter(d => !status || d.deal.status === status).map(d => ({
        id: d.id, creatorId: d.creatorId, brand: d.brandAddresses[0] ?? null, subject: d.subject, status: d.deal.status, held: d.held !== null,
        agreed: d.deal.agreed?.terms ?? null, lastInboundAt: d.lastInboundAt, lastOutboundAt: d.lastOutboundAt
      }))
    }
    if (parts[0] === 'deals' && parts[1]) {
      const rec = store.deal(parts[1])
      if (!rec) throw new HttpError(404, 'no such deal')
      if (is('GET', 'deals', null)) return { ...rec, held: rec.held && { messageId: rec.held.messageId, from: rec.held.from, text: rec.held.text }, messages: store.messages(rec.id), tasks: store.tasks({ dealId: rec.id }) }
      if (is('GET', 'deals', null, 'contract')) {
        if (!rec.contract) throw new HttpError(404, 'no agreement drafted yet: terms must be agreed and the signer details received')
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        return rec.contract
      }
      if (is('POST', 'deals', null, 'release')) {
        const p = z.object({ verdict: z.enum(['deal', 'spam']), confirm: z.array(SIGNAL).default([]) }).parse(json(await body(req)))
        const out = await service.release(rec.id, p.verdict, p.confirm)
        if (!out) throw new HttpError(409, 'nothing is held on this deal')
        return out
      }
      if (is('POST', 'deals', null, 'send')) {
        const p = z.object({ text: z.string().min(1) }).parse(json(await body(req)))
        return { sent: await service.sendManual(rec.id, p.text) }
      }
      if (is('POST', 'deals', null, 'status')) {
        const p = z.object({ status: z.enum(['open', 'lost', 'spam']) }).parse(json(await body(req)))
        return service.setStatus(rec.id, p.status)
      }
    }

    // ── tasks for the creator ──
    if (is('GET', 'tasks')) {
      const open = url.searchParams.get('open')
      return store.tasks({ creatorId: url.searchParams.get('creator') ?? undefined, open: open === null ? true : open === 'true' })
    }
    if (is('POST', 'tasks', null, 'resolve')) {
      const p = z.object({ answer: z.string().optional(), note: z.string().optional(), send: z.boolean().optional() }).parse(json(await body(req)))
      const t = await service.resolveTask(parts[1]!, p)
      if (!t) throw new HttpError(404, 'no such task')
      return t
    }
    if (is('GET', 'outbox')) return store.outbox((url.searchParams.get('status') as 'pending' | 'sent' | 'failed' | null) ?? undefined)
    throw new HttpError(404, 'no such route')
  }

  return createServer((req, res) => {
    route(req, res).then((out) => {
      if (typeof out === 'string') return res.end(out)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(out))
    }).catch((error) => {
      const status = error instanceof HttpError ? error.status : error instanceof z.ZodError ? 400 : 500
      if (status === 500) console.error(error)
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: status === 500 ? 'internal error' : error instanceof z.ZodError ? z.prettifyError(error) : error.message }))
    })
  })
}
