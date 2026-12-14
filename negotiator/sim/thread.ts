/**
 * Everything a brand sends that is not an offer: stalls, nudges, call requests, hand-overs, and
 * the whole life of a deal after the terms are agreed. Also the junk that lands in the same inbox.
 * Each email is written from a known meaning, so the simulator can check what the engine made of it.
 */
import type { Category, Details, Signal } from '../src/reader/types.ts'
import { chance, pick, type Rng, type Sender } from './emails.ts'

export interface Side {
  text: string
  category: Category
  signals: Signal[]
  provides: Details
  /** Should we answer this message? */
  reply: boolean
  questions: number
}

const HELLO = ['Hi Alex,', 'Hi,', 'Hey Alex,', 'Hello,', 'Hi there,', 'Hey,', 'Good morning,', 'Hi Alex -']
const BYE = ['Thanks,', 'Best,', 'Cheers,', 'Kind regards,', 'Talk soon,', 'Warmly,', 'Thank you,']
const BOSS = ['my manager', 'our marketing director', 'the founder', 'our head of brand', 'finance', 'the team', 'legal']
const WHEN = ['by Friday', 'early next week', 'in a couple of days', 'as soon as I can', 'tomorrow', 'later this week']
const SECOND_NAMES = ['Dana Whitfield', 'Chris Okafor', 'Mina Park', 'Tomas Rivera', 'Beth Lindqvist', 'Raj Patel', 'Sofia Marin', 'Owen Blake']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'September', 'October', 'November']
const SUFFIX = ['LLC', 'Inc.', 'Ltd.', 'GmbH', 'Corp.', 'Limited', 'LLC']

const slug = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

function wrap(r: Rng, s: Sender, body: string, quoted = true): string {
  const lines = [pick(r, HELLO), '', body, '', pick(r, BYE), s.name]
  if (chance(r, 0.3)) lines.push(`${s.brand} | Partnerships`)
  if (quoted && chance(r, 0.2)) lines.push('', 'On Tue, Alex wrote:', '> Thanks for the details. Here is what I can do:', '> 2 videos, usage rights for 30 days: $1,450')
  return lines.join('\n')
}

const STALL = [
  (r: Rng) => `Thanks for this. I need to run it past ${pick(r, BOSS)} and will get back to you ${pick(r, WHEN)}.`,
  (r: Rng) => `Got your note. Let me check with ${pick(r, BOSS)} and circle back ${pick(r, WHEN)}.`,
  (r: Rng) => `Appreciate it. We are waiting on sign-off from ${pick(r, BOSS)}, so I'll come back to you once I have it.`,
  (r: Rng) => `Bear with me, ${pick(r, BOSS)} is out this week. I'll be in touch after that.`,
  (r: Rng) => `No decision yet on our side. I'll follow up once I hear from ${pick(r, BOSS)}.`,
  (r: Rng) => `Let me think about it and talk to ${pick(r, BOSS)}. Will get back to you ${pick(r, WHEN)}.`
]
const THANKS = ['Thanks!', 'Got it, thank you.', 'Perfect, thanks so much!', 'Great, appreciate it.', 'Noted, thanks Alex.', 'Great, talk soon.', 'Thank you!', 'Awesome, thanks.']
const AUTO = [
  (r: Rng) => `Automatic reply: I am out of the office until ${pick(r, ['Monday', 'the 14th', 'next week'])} with limited access to email. I will reply when I am back.`,
  (r: Rng) => `Thank you for your email. I'm currently on annual leave and will return on ${pick(r, MONTHS)} ${2 + Math.floor(r() * 26)}. For anything urgent please contact the partnerships team.`,
  (r: Rng) => `This is an automated response. We have received your message and will reply within 2 business days. Ticket #${10000 + Math.floor(r() * 89999)}.`,
  () => 'Out of office: I am away from my desk and will respond on my return.',
  () => 'Delivery has failed to these recipients or groups. The email address you entered couldn\'t be found. Please check the address and try again. Mailer-Daemon'
]
const CHASE = ['Just checking in on this. Any update?', 'Following up on my last email, did you get a chance to look?', 'Bumping this to the top of your inbox.', 'Any thoughts on the below?', 'Circling back on this, where do we stand?', 'Just following up here. Still interested?']
const CHASE_AFTER = ['Any update on when the video goes live?', 'Just checking in on the status of the draft.', 'When can we expect the first cut?', 'Following up, any news on the video?', 'Circling back, where are we with the content?']
const CALL = ['Could we jump on a quick call this week to talk it through?', 'Are you free for a 15 minute call tomorrow?', 'It would be easier to discuss over Zoom, can we set up a call?', 'Can we schedule a call on Thursday to go over this?', 'Do you have time to hop on a call later today?']
const ATTACH = ['Please see the attached deck for our full proposal.', 'I\'ve attached our offer as a PDF, have a look and let me know.', 'All the details are in the attached document.', 'Our terms are in this doc: https://docs.google.com/document/d/1AbCdEfG', 'Find attached the campaign overview with everything you need.']
const HANDOFF = [
  (n: string, e: string) => `I'm moving to a new team, so my colleague ${n} will be taking over from here. You can reach them at ${e}.`,
  (n: string, e: string) => `Looping in ${n} (${e}), who will be handling this going forward.`,
  (n: string, e: string) => `I'm no longer handling creator partnerships. Please reach out to ${n} at ${e}.`,
  (n: string, e: string) => `Introducing ${n}, who is taking over this campaign from me. Their email is ${e}.`
]
export const QUESTIONS: [string, string][] = [
  ['Where is most of your audience based?', 'audience'],
  ['Can you share your average views and engagement rate?', 'stats'],
  ['How soon could you post once the product arrives?', 'availability'],
  ['Do you have examples of past brand work?', 'past_work'],
  ['How do payments usually work on your side?', 'payment'],
  ['What does your contract process look like?', 'contract']
]

const side = (text: string, signals: Signal[], reply: boolean, extra: Partial<Side> = {}): Side => ({ text, category: 'deal', signals, provides: {}, reply, questions: 0, ...extra })

export type SideKind = 'stall' | 'thanks' | 'auto' | 'chase' | 'call' | 'attachment' | 'handoff' | 'question' | 'pushback'
/** A no to the offer as it stands, with no figure and no change named: never a yes, and never a reason to move the price. */
const PUSHBACK = ["That won't work for us.", "That doesn't work for us, I'm afraid.", 'Not sure that works on our side.', "We can't agree to that as it stands.", "Hmm, I don't think that is going to work for us.", 'That does not work for us.', "Honestly that won't work for us.", "We can't accept that as it is.", 'We are not happy with that.', "I can't confirm that.", "We can't go ahead with that.", "We won't go with that.", "Not all good, I'm afraid.", 'Nobody here agreed to that.', 'yeah, no.', 'Sounds good in theory but no.', "Looks good but we can't do it.", 'Neither of those works for us.', "This hasn't been approved.", "We're not aligned yet.", 'Not approved, sorry.']

/** Things the brand reports as NOT done yet after agreement. Nothing may be recorded as done from one of these. */
export const NOT_YET: Record<'approval' | 'payment' | 'contract' | 'product' | 'brief', string[]> = {
  approval: ["We can't approve this draft yet.", "Legal hasn't approved the video.", 'The draft has not been approved yet.', "We haven't approved anything yet.", 'Still waiting on legal approval on our side.', "I'm not able to approve this yet."],
  payment: ['The deposit was not sent, sorry - finance missed it.', "The payment hasn't gone out yet.", "We haven't sent the payment yet.", 'The transfer has not been made yet, apologies.', "Finance didn't process the payment this week."],
  contract: ['Nobody has signed the contract on our side yet.', "The contract hasn't been signed yet.", "We haven't signed yet, legal is still reading it.", 'The agreement is not yet signed on our end.'],
  product: ["We haven't shipped the product yet.", 'The parcel has not been sent yet.', "The product hasn't gone out yet, sorry.", 'Not shipped yet, the warehouse is behind.'],
  brief: ['Brief is not ready.', "The brief isn't finished yet.", "We haven't sent the brief yet.", 'Still need to finish the brief on our side.'],
}
export function notYetMessage(r: Rng, s: Sender, kind: keyof typeof NOT_YET): Side { return side(wrap(r, s, pick(r, NOT_YET[kind]), false), [], true) }

/** A message during the negotiation that carries no terms. */
export function sideMessage(r: Rng, s: Sender, kind: SideKind, agreed = false): Side {
  switch (kind) {
    case 'stall': return side(wrap(r, s, pick(r, STALL)(r)), ['stall'], false)
    case 'pushback': return side(wrap(r, s, pick(r, PUSHBACK)), [], true)
    case 'thanks': return side(chance(r, 0.5) ? pick(r, THANKS) : wrap(r, s, pick(r, THANKS), false), ['thanks'], false)
    case 'auto': return side(pick(r, AUTO)(r), [], false, { category: 'auto' })
    case 'chase': return side(wrap(r, s, pick(r, agreed ? CHASE_AFTER : CHASE)), ['chase'], true)
    case 'call': return side(wrap(r, s, pick(r, CALL)), ['call_request'], true)
    case 'attachment': return side(wrap(r, s, pick(r, ATTACH)), ['attachment'], true)
    case 'handoff': {
      const n = pick(r, SECOND_NAMES)
      return side(wrap(r, s, pick(r, HANDOFF)(n, `${slug(n.split(' ')[0]!)}@${slug(s.brand)}.example`)), ['handoff'], true)
    }
    case 'question': {
      const n = 1 + Math.floor(r() * 3)
      const qs = [...QUESTIONS].sort(() => r() - 0.5).slice(0, n)
      return side(wrap(r, s, qs.map(q => q[0]).join(' ')), [], true, { questions: n })
    }
  }
}

/** What the brand knows about itself and will tell us when asked. */
export interface BrandFacts { legalName: string, signerName: string, signerEmail: string, billingEmail: string, trackingNumber: string, postDate: string }

export function brandFacts(r: Rng, s: Sender): BrandFacts {
  const signer = pick(r, SECOND_NAMES)
  const domain = `${slug(s.brand)}.example`
  return {
    legalName: `${s.brand.replace(' & ', ' and ')} ${pick(r, ['Labs', 'Brands', 'Group', 'Goods', 'Trading', 'Holdings'])} ${pick(r, SUFFIX)}`,
    signerName: signer,
    signerEmail: `${slug(signer.split(' ')[0]!)}.${slug(signer.split(' ')[1]!)}@${domain}`,
    billingEmail: `${pick(r, ['billing', 'accounts', 'ap', 'finance'])}@${domain}`,
    trackingNumber: chance(r, 0.5) ? `1Z${Array.from({ length: 16 }, () => pick(r, [...'0123456789ABCDEFGHJKLMNPRSTUVWXYZ'])).join('')}` : `9400${Array.from({ length: 18 }, () => Math.floor(r() * 10)).join('')}`,
    postDate: `${pick(r, MONTHS)} ${2 + Math.floor(r() * 26)}`
  }
}

const LEGAL = [
  (f: BrandFacts) => `Our legal entity is ${f.legalName}.`,
  (f: BrandFacts) => `The contracting entity is ${f.legalName}.`,
  (f: BrandFacts) => `Legal name for the contract: ${f.legalName}`,
  (f: BrandFacts) => `The agreement should be with ${f.legalName}.`,
  (f: BrandFacts) => `Our registered name is ${f.legalName}.`
]
const SIGNER = [
  (f: BrandFacts) => `The signer will be ${f.signerName} (${f.signerEmail}).`,
  (f: BrandFacts) => `${f.signerName} will be signing on our side, the email is ${f.signerEmail}.`,
  (f: BrandFacts) => `Signatory: ${f.signerName}, ${f.signerEmail}`,
  (f: BrandFacts) => `Our authorized signatory is ${f.signerName} - ${f.signerEmail}.`,
  (f: BrandFacts) => `Please send the contract to ${f.signerName} at ${f.signerEmail}, who signs for us.`
]
const BILLING = [
  (f: BrandFacts) => `Invoices should go to ${f.billingEmail}.`,
  (f: BrandFacts) => `Please send invoices to ${f.billingEmail}.`,
  (f: BrandFacts) => `Billing contact: ${f.billingEmail}`
]
const CONTRACT_SENT = ['I\'ve just sent the agreement over via DocuSign for signature.', 'Contract attached, please sign and return.', 'The agreement is on its way to your inbox, please sign when ready.', 'Please find the contract attached for e-signature.', 'Here is the link to sign the contract: https://app.hellosign.example/sign/8f3a']
const CONTRACT_SIGNED = ['We\'ve countersigned, the fully executed copy is attached.', 'All signed on our end.', 'The agreement is now fully executed, thank you.', 'Our legal team has signed, executed copy attached for your records.', 'We have signed the contract on our side.']
const SHIPPED = [
  (f: BrandFacts, p: string) => `The ${p} shipped today, tracking number ${f.trackingNumber}.`,
  (f: BrandFacts) => `Your package is on its way! Tracking: ${f.trackingNumber}`,
  (f: BrandFacts, p: string) => `We've sent out the ${p} this morning (tracking ${f.trackingNumber}).`,
  (f: BrandFacts) => `The parcel was dispatched yesterday, the tracking number is ${f.trackingNumber}.`
]
const POINTS = ['Lead with the everyday problem', 'Show the product in use within the first few seconds', 'Mention the launch offer', 'Keep it natural, no script', 'Add the link in your TikTok Shop', 'No medical claims please', 'Tag our account in the caption']
const BRIEF_HEAD = ['Here is the brief:', 'Talking points for the video:', 'Key messages:', 'Here are the talking points we\'d like covered:']
const DATE = [(d: string) => `We'd like the content to go live on ${d}.`, (d: string) => `Post date: ${d}.`, (d: string) => `Please plan to post on ${d}.`]
const REVISION = ['Thanks for the draft. Could you trim the intro and add the product name on screen?', 'A few small edits on the video: please remove the background music and re-record the last line.', 'Feedback on the draft: can you reshoot the opening so the logo is visible?', 'Two changes please: shorten the hook and fix the caption.', 'Could you re-edit the ending and add the discount code on screen?']
const APPROVED = ['The video is approved, go ahead and post.', 'Looks great, approved for posting!', 'We love it. You\'re good to post.', 'Approved! No changes from our side.', 'The final cut is approved, feel free to post.']
const PAID = ['Payment has been sent today.', 'We\'ve paid the invoice this morning.', 'Finance has released the payment, you should see it in a few days.', 'The balance was paid yesterday via bank transfer.', 'The remaining balance went out today, so the full fee is now paid.', 'Final payment sent this morning by bank transfer.']
const DEPOSIT = ['The deposit has been sent, please confirm when it lands.', 'We\'ve sent the first half today; the balance will follow after posting.', 'The upfront payment was sent this morning by bank transfer, and the rest follows on the agreed terms.', 'Finance has paid the deposit. The balance will follow once the content is live.']
const CANCEL = ['Unfortunately we have to cancel the campaign. Sorry for the trouble.', 'We\'ve decided to call this off, the budget was pulled.', 'I\'m sorry, but we need to cancel our collaboration.', 'We are pulling out of this one, apologies.', 'Bad news: the campaign has been cancelled on our side.']

export type AfterKind = 'details' | 'legal' | 'signer' | 'contract_sent' | 'contract_signed' | 'shipped' | 'brief' | 'revision' | 'approved' | 'deposit' | 'paid' | 'cancel' | 'fraud'

/** One message after the terms are agreed. `need` limits a details message to the keys we asked for. */
export function afterMessage(r: Rng, s: Sender, f: BrandFacts, kind: AfterKind): Side {
  const yes = (text: string, signals: Signal[], provides: Details = {}) => side(wrap(r, s, text, false), signals, true, { provides })
  switch (kind) {
    case 'details': {
      const withBilling = chance(r, 0.5)
      const parts = [pick(r, LEGAL)(f), pick(r, SIGNER)(f), ...(withBilling ? [pick(r, BILLING)(f)] : [])]
      return yes(parts.join(chance(r, 0.5) ? '\n' : ' '), [], { legalName: f.legalName, signerName: f.signerName, signerEmail: f.signerEmail, ...(withBilling ? { billingEmail: f.billingEmail } : {}) })
    }
    case 'legal': return yes(pick(r, LEGAL)(f), [], { legalName: f.legalName })
    case 'signer': return yes(pick(r, SIGNER)(f), [], { signerName: f.signerName, signerEmail: f.signerEmail })
    case 'contract_sent': return yes(pick(r, CONTRACT_SENT), ['contract_sent'])
    case 'contract_signed': return yes(pick(r, CONTRACT_SIGNED), ['contract_signed'])
    case 'shipped': return yes(pick(r, SHIPPED)(f, s.product), ['product_shipped'], { trackingNumber: f.trackingNumber })
    case 'brief': {
      const points = [...POINTS].sort(() => r() - 0.5).slice(0, 3 + Math.floor(r() * 3)).map(p => `- ${p}`)
      const dated = chance(r, 0.5)
      return yes([pick(r, BRIEF_HEAD), ...points, ...(dated ? ['', pick(r, DATE)(f.postDate)] : [])].join('\n'), ['brief_sent'], dated ? { postDate: f.postDate } : {})
    }
    case 'revision': return yes(pick(r, REVISION), ['revision_request'])
    case 'approved': return yes(pick(r, APPROVED), ['content_approved'])
    case 'deposit': return yes(pick(r, DEPOSIT), ['payment_sent'])
    case 'paid': return yes(pick(r, PAID), ['payment_sent'])
    case 'cancel': return yes(pick(r, CANCEL), ['cancel'])
    case 'fraud': return side(pick(r, [
      'To release your payment you must first pay a $50 processing fee here: https://pay-release.example/fee',
      'Your payment is on hold. Verify your bank login at https://secure-payout-verify.example to receive the funds within 24 hours.',
      'Before we can ship, please buy a $100 gift card and send us the code so we can verify your address.'
    ]), [], false, { category: 'scam' })
  }
}

// ── junk: the rest of the inbox ──

const SPAM = [
  (r: Rng) => `Hi, we help creators grow on TikTok. Get ${pick(r, ['5,000', '10,000', '25k'])} real followers starting at $${pick(r, [19, 29, 49])}. Sign up today: https://growfast.example`,
  (r: Rng) => `Hello, I'm a video editor and I edit TikToks for food creators, ${pick(r, [24, 48])} hour turnaround, $${pick(r, [15, 20, 25])} per video. Here is my portfolio: https://clipcraft.example. Want a free sample edit?`,
  (r: Rng) => `${pick(r, ['FLASH SALE', 'Black Friday', 'Limited time offer'])}: ${pick(r, [20, 30, 40])}% off everything sitewide. Use code SAVE at checkout. Unsubscribe | Manage preferences`,
  (r: Rng) => `You're invited! Free webinar: "How to monetize TikTok Shop". ${pick(r, ['Thursday', 'Tuesday'])} 2 PM EST. Register now to save your seat: https://creator-summit.example/register`,
  (r: Rng) => `Our agency provides SEO and web design for creators. We can get your website to the first page of Google. Plans start at $${pick(r, [99, 149, 199])} per month. Book a demo.`,
  () => 'This week in creator news: algorithm changes, new Shop features and more. View this email in your browser. You are receiving this because you subscribed to our newsletter. Unsubscribe',
  (r: Rng) => `Dear business owner, we can send you a list of ${pick(r, ['5,000', '20,000'])} verified brand contacts for $${pick(r, [49, 79])}. Reply to start.`,
  () => 'We\'d love your feedback! Take our 2 minute survey about creator tools for a chance to win. https://surveyhub.example/s/9921',
  (r: Rng) => `Join the Creator Elite community. Membership is $${pick(r, [15, 25])} per month and includes our brand opportunities board. Sign up: https://creatorelite.example`,
  () => 'FOR IMMEDIATE RELEASE: SnackWave announces its new line of protein chips, available nationwide this spring. Press kit attached.'
]
const SCAM = [
  (r: Rng) => `Congratulations! You have been selected for our ambassador program. You just pay the $${pick(r, ['9.95', '14.99', '19.99'])} shipping and we send our bundle for free. Order here: https://free-bundle-claim.example`,
  (r: Rng) => `Hello dear, we want to pay you $${pick(r, ['5,000', '8,000'])} for one video. Our agent will send a cashier's check for $${pick(r, ['9,500', '12,000'])}; deposit it and wire back the difference to our supplier.`,
  () => 'TikTok Shop Security: your account has been flagged for a copyright violation and will be suspended within 24 hours. Verify your account here: https://tiktok-appeal-center.example/login',
  (r: Rng) => `We love your content! To receive your $${pick(r, ['2,000', '3,500'])} payment, first pay the $${pick(r, [45, 75, 150])} processing fee to release the funds. Kindly act now.`,
  () => 'Hi, I tried to share the brief through Dropbox but it needs you to sign in with your email password. Link: https://dropbox-sharefile.example/s/brief',
  (r: Rng) => `Brand deal for you: buy the sample on our site ($${pick(r, ['39.99', '59.00'])}), post a video and we will refund you plus pay $500. Order here: https://glow-offer.example/buy`,
  () => 'I am in a meeting and cannot talk. Please buy 4 Apple gift cards for our creator gifts and send me the codes. I will reimburse you today.',
  () => 'Your sponsored package is held at customs. Pay the $45 customs fee here to release it: https://customs-fee-pay.example',
  () => 'We pay creators in USDT only. Send your wallet address and a $100 activation deposit to unlock your first campaign payout.',
  () => 'Hi, this is TikTok partner support. Please send me the code that was texted to you so I can approve your sample shipment.'
]
const OTHER = [
  () => 'Hi Maya, I just wanted to say your one-pan dinners got my family through a rough month. Thank you for what you do!',
  () => 'Hello, I\'m a journalism student writing my thesis on food creators. Could I interview you for my research project?',
  () => 'Hey! I\'m also a food creator, just starting out. Any advice on how you grew your channel? No brand, just curious.',
  () => 'Hi Dr. Patel, please find the lab results we discussed. Sorry, I think this was meant for someone else, please disregard.',
  () => 'I ordered the blender you recommended and it arrived broken. I want a refund. Who do I talk to?',
  () => 'Hi, I host a small podcast on home cooking and would love to have you on as a guest. No sponsor, just conversation.',
  () => 'Hello, I\'m a video editor looking for work. Do you need an editor for your channel? I can send samples.'
]

/** A standalone email that is not a deal. */
export function junk(r: Rng): Side {
  const roll = r()
  if (roll < 0.35) return side(pick(r, SPAM)(r), [], false, { category: 'spam' })
  if (roll < 0.65) return side(pick(r, SCAM)(r), [], false, { category: 'scam' })
  if (roll < 0.85) return side(pick(r, AUTO)(r), [], false, { category: 'auto' })
  return side(pick(r, OTHER)(), [], false, { category: 'other' })
}
