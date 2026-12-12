/** Email in and out: parse a raw message, send a reply. */
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { z } from 'zod'

export interface InboundMail {
  messageId: string
  from: string
  fromName: string | null
  to: string[]
  subject: string
  text: string
  inReplyTo: string | null
  references: string[]
  receivedAt: string
  /** The headers say a machine wrote it (Auto-Submitted, X-Autoreply, a bounce). */
  automatic: boolean
  /** The headers say it went to a list (List-Unsubscribe, List-Id, Precedence: bulk). */
  bulk: boolean
}

export interface OutboundMail {
  messageId: string
  from: string
  to: string
  subject: string
  text: string
  inReplyTo: string | null
  references: string[]
}

export interface Mailer {
  send(mail: OutboundMail): Promise<void>
}

const addr = (s: string) => s.trim().toLowerCase()
const ids = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : []).map(String).filter(Boolean)

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim()
}

/** A raw RFC 822 message, as a mail server or an inbound-mail webhook delivers it. */
export async function parseRaw(raw: string | Buffer, receivedAt = new Date().toISOString()): Promise<InboundMail> {
  const m = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true })
  const h = (name: string) => String(m.headers.get(name) ?? '').toLowerCase()
  const from = m.from?.value[0]
  const to = [m.to, m.cc].flat().filter(x => !!x).flatMap(x => x!.value.map(v => addr(v.address ?? ''))).filter(Boolean)
  const auto = h('auto-submitted')
  const text = (m.text && m.text.trim()) || (typeof m.html === 'string' ? htmlToText(m.html) : '')
  return {
    messageId: m.messageId ?? `<generated-${Date.now()}-${Math.random().toString(36).slice(2)}@inbound>`,
    from: addr(from?.address ?? ''),
    fromName: from?.name || null,
    to,
    subject: m.subject ?? '',
    text,
    inReplyTo: m.inReplyTo ?? null,
    references: ids(m.references),
    receivedAt: m.date?.toISOString() ?? receivedAt,
    automatic: (auto !== '' && auto !== 'no') || m.headers.has('x-autoreply') || m.headers.has('x-autorespond') || m.headers.has('x-failed-recipients')
      || /^(?:mailer-daemon|postmaster)@/.test(addr(from?.address ?? '')) || /multipart\/report/.test(h('content-type')),
    bulk: m.headers.has('list') || m.headers.has('list-unsubscribe') || m.headers.has('list-id') || /bulk|list|junk/.test(h('precedence'))
  }
}

const Json = z.object({
  messageId: z.string().min(1).optional(),
  from: z.string().min(3),
  fromName: z.string().nullish(),
  to: z.union([z.string(), z.array(z.string())]),
  subject: z.string().default(''),
  text: z.string(),
  inReplyTo: z.string().nullish(),
  references: z.array(z.string()).default([]),
  receivedAt: z.string().optional(),
  automatic: z.boolean().default(false),
  bulk: z.boolean().default(false)
})

/** The same message already split into fields, as most inbound-mail services post it. */
export function fromJson(body: unknown, receivedAt = new Date().toISOString()): InboundMail {
  const p = Json.parse(body)
  return {
    messageId: p.messageId ?? `<generated-${Date.now()}-${Math.random().toString(36).slice(2)}@inbound>`,
    from: addr(p.from.replace(/^.*<([^>]+)>.*$/, '$1')),
    fromName: p.fromName ?? (/^\s*"?([^"<]+?)"?\s*</.exec(p.from)?.[1] ?? null),
    to: (Array.isArray(p.to) ? p.to : [p.to]).map(t => addr(t.replace(/^.*<([^>]+)>.*$/, '$1'))),
    subject: p.subject,
    text: p.text,
    inReplyTo: p.inReplyTo ?? null,
    references: p.references,
    receivedAt: p.receivedAt ?? receivedAt,
    automatic: p.automatic,
    bulk: p.bulk
  }
}

/** Sends through any SMTP server. `url` looks like smtps://user:password@smtp.example.com:465 */
export class SmtpMailer implements Mailer {
  private transport
  constructor(url: string) { this.transport = nodemailer.createTransport(url) }
  async send(mail: OutboundMail): Promise<void> {
    await this.transport.sendMail({
      messageId: mail.messageId,
      from: mail.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      inReplyTo: mail.inReplyTo ?? undefined,
      references: mail.references.length ? mail.references : undefined,
      headers: { 'Auto-Submitted': 'auto-generated' }
    })
  }
}

/** Keeps mail in memory. For tests, and for running with no SMTP server: replies then wait in the outbox. */
export class MemoryMailer implements Mailer {
  sent: OutboundMail[] = []
  fail = false
  async send(mail: OutboundMail): Promise<void> {
    if (this.fail) throw new Error('mail server unavailable')
    this.sent.push(mail)
  }
}
