/**
 * First gate for every inbound email: is this a brand deal, fraud, bulk mail, a machine reply,
 * or a person writing about something else? Only `deal` is ever negotiated with.
 *
 * Costs are not symmetric. Dropping a real deal loses money and answering a scam is dangerous,
 * so when the evidence is thin the result is marked low-confidence and the engine holds the
 * message for the creator instead of acting on a guess.
 */
import { predict } from './learned.ts'
import type { Category } from './types.ts'

export interface Classification {
  category: Category
  confidence: 'high' | 'low'
  reasons: string[]
  scores: Record<Category, number>
}

type Rule = [string, number, RegExp]

const AUTO: Rule[] = [
  ['out of office', 4, /\b(?:out of (?:the )?office|automatic reply|auto[- ]?reply|autoreply|auto[- ]?response|auto[- ]?responder|away from (?:my|the) (?:desk|office|email|inbox)|(?<!\b(?:was|were|been|back from|returned from) )on (?:annual|parental|maternity|paternity|medical|sick|extended) leave|(?:on|am on|i'm on) (?:vacation|holiday|pto|leave|sabbatical)\b[^.\n]{0,60}(?:return|back|until|through|till)|(?:will|i'll|i will) (?:return|be back|be returning) (?:on|in|by|after|from|to the office)|(?:limited|no|intermittent) access to (?:my )?(?:e-?mail|inbox)|currently (?:out|away|travel(?:l)?ing|on leave|unavailable)|abwesenheit|nicht im b[uü]ro|fuera de la oficina|absent(?:e)? du bureau|en vacances jusqu)/i],
  ['bounce', 5, /\b(?:delivery status notification|delivery (?:has )?failed|delivery failure|undeliverable|undelivered mail|couldn't be delivered|could not be delivered|message (?:was )?not delivered|mailer-daemon|postmaster@|(?<!\b(?:parcel|package|box|order|shipment|courier|came back|sent back)\b[^.\n]{0,60})address (?:not found|couldn't be found|rejected)|recipient address rejected|mailbox (?:is )?(?:full|unavailable|not found|does not exist)|user unknown|550 5\.\d|no such user|(?<!\b(?:parcel|package|box|order|shipment|courier|product|samples?)\b[^.\n]{0,60})returned to sender|permanent (?:error|failure))/i],
  ['machine notice', 3, /\b(?:this is an automated|auto[- ]?generated|automatically generated|automated (?:message|response|reply|notification|email|e-mail)|(?:please )?do not reply (?:to this|directly)|this (?:mailbox|inbox|address) is (?:not|un)monitored|no-?reply@|noreply@|sent via your creator inbox|view in app\b)/i],
  ['ticket', 3, /(?:\[(?:case|ticket|request|ref)[ #:]*[\w-]*\d+\]|\b(?:ticket|case|request|reference) (?:#|number|id|no\.?)[: ]*[\w-]*\d{3,}|we(?:'ve| have) (?:received|logged|got) your (?:message|request|e-?mail|inquiry|enquiry|submission|application|ticket)|thanks? (?:you )?for (?:your (?:submission|application|message to)|contacting (?:us|support)|reaching out to (?:\w+ )?support)[^.\n]{0,80}(?:team|agent|shortly|within|business (?:days|hours))|your (?:request|ticket|case) (?:has been|was) (?:received|logged|created|opened))/i],
  ['calendar', 4, /(?:^|\n)\s*(?:invitation|accepted|declined|tentative|updated invitation|canceled event|reminder)\s*:\s|\b(?:has (?:accepted|declined) (?:this|your|the) (?:invitation|invite|meeting)|starts in \d+ (?:minutes|mins|hours)|invitation from google calendar|join with google meet|\.ics\b)/i],
  ['receipt', 4, /\b(?:read receipt|was read on|your message [^\n]{0,80} was read|message was (?:displayed|opened))/i],
  ['order notice', 3, /\b(?:your (?:order|package|parcel|shipment|free sample|sample)(?: from [\w &'.-]{2,30})?(?: #?[\w-]+)? (?:has (?:been )?(?:shipped|dispatched|delivered)|is on its way|is out for delivery|was delivered|has shipped)|track your (?:package|order|parcel|shipment)|estimated delivery|order confirmation|thanks for (?:shopping|your order|your purchase)|your receipt from|payment receipt #)/i]
]

const AUTO_MORE: Rule[] = [
  ['security code or system notice', 4, /\b(?:you requested a (?:password reset|login|sign[- ]in)|(?:use|enter) (?:the )?code \d{4,8}\b|your (?:verification|security|login) code is|if you didn'?t request this|you received a payment of|transaction id\b|funds are available in your|has accepted: |has declined: )/i]
]

const SCAM: Rule[] = [
  ['credential request', 5, /\b(?:(?:online )?bank(?:ing)? (?:login|log-in|password|credentials|username)|(?:tiktok|paypal|e-?mail|instagram|account|google|apple id|shop|seller center) (?:login|log-in|password|credentials|passcode)|(?:your|the) password|sign in with your (?:e-?mail )?password|log ?in (?:details|credentials|info(?:rmation)?)|verification code|security code|one[- ]time (?:code|password|passcode)|\botp\b|2fa code|6[- ]digit code|seed phrase|recovery phrase|private key|remote access|anydesk|teamviewer|screen ?share so (?:we|i) can|social security|\bssn\b|(?:copy|photo|picture|scan) of your (?:id|i\.d\.|passport|driver'?s? licen[cs]e|bank card|credit card|debit card)|card (?:number|details)[^.\n]{0,30}(?:cvv|cvc|expir)|\bcvv\b|contrase[nñ]a|mot de passe|passwort|c[oó]digo de verificaci[oó]n)/i],
  ['account threat', 4, /\b(?:account|page|profile|shop|channel|cuenta|konto|compte)\b[^.\n]{0,60}(?:suspend\w+|suspendid\w+|restrict\w+|disabl\w+|deactivat\w+|terminat\w+|delet\w+|eliminad\w+|locked|banned|flagged|gesperrt|suspendu|violat\w+|infring\w+|copyright strike|at risk|under review)[^\n]{0,200}(?:https?:\/\/|verify|verif\w+|appeal|confirm your|click|link|within \d+ ?(?:h|hours|hrs)|en \d+ horas)/i],
  ['copyright strike link', 4, /\b(?:copyright|trademark|intellectual property|community guidelines) (?:strike|violation|infringement|complaint|claim)[^\n]{0,200}(?:https?:\/\/|click|appeal (?:here|form|link)|dispute (?:here|form|link)|download the (?:evidence|report|proof))/i],
  ['pay to get paid', 5, /\b(?:(?:pay|send|cover|transfer|remit|wire|deposit)\b[^.\n]{0,50}(?:\$\s?\d+\s)?(?:fee|fees|deposit|tax|taxes|clearance|escrow|insurance|customs|duty|charge|bond|activation|registration|membership|processing|handling|verification|unlock|release)\b[^.\n]{0,90}(?:release|unlock|receive|process|activate|before (?:we|i|you|payment)|first|refund\w*|reimburs\w*|after that|then (?:we|i|you)|to (?:get|claim|access|start|join|secure|confirm your))|(?:release|unlock|activation|clearance|escrow|processing|registration|onboarding|verification|membership|admin(?:istration)?|handling|insurance|customs|courier|delivery|tax)\s(?:fee|charge|deposit)\b[^.\n]{0,80}(?:is required|required|must|need(?:s|ed)?|you|first|before|of \$|\$\d)|\$\s?\d+ (?:\w+ ){0,2}?(?:fee|deposit|charge)\s(?:is |will be )?(?:required|needed|refund\w+|reimburs\w+)|refundable (?:deposit|fee)|fully refund\w+ (?:deposit|fee|after)|you (?:must|need to|have to|will need to|should) (?:first )?(?:pay|purchase|buy|register and pay))/i],
  ['buy first', 4, /\b(?:you (?:purchase|buy|order|pay for) (?:the |our |a |an |it|one)[^.\n]{0,80}(?:we|i) (?:will )?(?:pay (?:you )?back|refund|reimburse|return (?:the|your) money)|(?:purchase|buy|order) (?:the |our )?(?:product|item|sample|kit|starter (?:kit|pack)|inventory) (?:first|yourself|upfront|on your own|with your own)[^.\n]{0,80}(?:refund|reimburs|pay (?:you )?back|commission|bonus)|refund(?:ed)? (?:the |your )?(?:purchase|order|product price|full amount) (?:plus|\+|and)|(?:pay|paid|cover) (?:for )?(?:the )?shipping[^.\n]{0,40}(?:sample|free product|gift|kit)|just (?:pay|cover) (?:the )?(?:shipping|postage|handling)|\bc\.?o\.?d\.?\b|cash on delivery|pay (?:\$\s?\d+ )?to the courier|starter (?:kit|pack) (?:costs?|is|for) \$|ambassador (?:kit|package|fee)[^.\n]{0,40}\$)/i],
  ['overpayment', 5, /\b(?:overpa(?:y|id|yment)|(?:send|wire|forward|transfer|refund|return|zelle|cash ?app) (?:back )?(?:the )?(?:difference|remainder|excess|balance|rest|extra|surplus|change)|(?:cashier'?s?|certified|bank) che(?:ck|que)|money order|che(?:ck|que) (?:will|would|that) (?:include|cover)[^.\n]{0,60}(?:supplies|agent|shipping|photographer|stylist|vendor|equipment|props)|deposit (?:the|this|it)[^.\n]{0,60}(?:keep|deduct|send|forward|wire)|mobile deposit|(?:keep|deduct) \$?\d[\d,]*[^.\n]{0,40}(?:send|forward|wire|transfer) (?:the )?(?:rest|remaining|balance|remainder))/i],
  ['untraceable payment', 4, /\b(?:western union|moneygram|(?:by|via|in|with|through|using|buy|purchase|send) (?:\w+ )?(?:gift ?cards?|itunes cards?|steam cards?|google play cards?|apple cards?|bitcoin|btc|usdt|ethereum|crypto(?:currency)?)|gift ?card (?:codes?|numbers?|pins?)|scratch (?:off )?the (?:back|code)|crypto(?:currency)? wallet|wallet address|send (?:\$?\d+ )?(?:in )?(?:bitcoin|btc|usdt|eth|crypto))/i],
  ['windfall', 4, /\b(?:(?:you(?:'ve| have)|your (?:page|account|profile|channel) (?:has|was)) (?:been )?(?:selected|chosen|won|awarded|picked|shortlisted|approved) (?:for|to receive|as)[^.\n]{0,60}(?:grant|award|prize|giveaway|cash|reward|\$\s?\d|fund|bonus|winner)|claim your (?:prize|reward|grant|funds|payout|bonus|gift|winnings)|unclaimed (?:funds|payout|earnings|reward)|payout (?:of \$[\d,]+ )?(?:is )?(?:on hold|pending|frozen|waiting)|(?:release|unlock) your (?:funds|payout|payment|earnings)|lottery|inheritance|beneficiary|next of kin)/i],
  ['lookalike link', 3, /https?:\/\/[^\s/]*(?:(?:tiktok|paypal|docusign|instagram|meta|amazon|apple|google|bank|stripe|wise|venmo|zelle)[\w]*-[\w-]+|[\w-]+-(?:tiktok|paypal|docusign|secure|verify|verification|login|signin|support|soporte|appeal|payout|claim|wallet|escrow|creator-?fund)[\w-]*|(?:secure|verify|login|signin|appeal|payout|claim|escrow)[\w]*-[\w-]+)\.[a-z.]{2,}/i],
  ['login to proceed', 3, /\b(?:log ?in|sign ?in|login)\b[^.\n]{0,40}(?:to (?:verify|confirm|claim|view (?:the )?(?:contract|document|offer|payment)|receive|accept|unlock|continue)|with your (?:tiktok|e-?mail|instagram|google|paypal|bank))|(?:it|site|link|form|page) asks for your (?:\w+ )?(?:login|password|credentials)|(?:verify|confirm) your (?:identity|account|tiktok|paypal|bank)[^.\n]{0,60}(?:link|here|below|click|https?:|within)/i],
  ['click to claim', 3, /\bclick (?:this|the|on the|here|below)[^.\n]{0,40}(?:claim|verify|unlock|confirm your (?:account|identity|payment)|avoid (?:suspension|deletion)|restore|appeal|join the group)/i],
  ['job scam', 3, /\b(?:(?:earn|make|get paid) \$?\d[\d,]*(?:k)?(?:\s?-\s?\$?\d[\d,]*k?)? (?:a|per|\/) ?(?:day|week|hour)[^.\n]{0,60}(?:liking|watching|rating|reviewing|from (?:home|your phone)|no experience|part[- ]time|simple tasks?)|(?<!\b(?:would|we|i|you|they|really|also|d|'d|who|that|team|all|feel|looks?|just) )(?:like(?!\s+(?:\d|an?\b|one\b|two\b|three\b|four\b|five\b|six\b|ten\b|maybe\b|around\b|about\b|say\b|some\b|a few\b))|watch|rate|follow|subscribe)[^.\n]{0,40}(?:videos|posts|products|pages|channels)[^.\n]{0,40}(?:get paid|earn|\$\d)|telegram|whatsapp[^.\n]{0,40}(?:task|job|earn|manager|receptionist|hr)|personal assistant (?:position|job|role)|mystery shopper|payroll (?:assistant|clerk)|money mule|receive (?:payments|funds) on (?:our|my) behalf)/i],
  ['secrecy or pressure', 2, /\b(?:do not (?:tell|share|discuss)|keep (?:this|it) (?:confidential|private|between us|secret)|act (?:now|fast|immediately)|within (?:the next )?(?:24|12|48|2|6) ?(?:h|hrs|hours)\b[^.\n]{0,60}(?:or (?:you|it|your)|lose|forfeit|expire|deleted|suspended|permanent)|final (?:warning|notice)|immediate(?:ly)? (?:action|response) required|urgent(?:ly)?[:!])/i],
  ['id harvest', 3, /\b(?:send|provide|share|reply with|need|confirm)\b[^.\n]{0,40}(?:(?:full |home |mailing )?address[^.\n]{0,40}(?:phone|cell|mobile)[^.\n]{0,40}(?:id\b|bank|date of birth|dob|age|occupation)|date of birth|\bdob\b|mother'?s maiden|bank (?:name|account)[^.\n]{0,30}(?:routing|account number|sort code|online)|account number and routing|routing (?:and|&) account)/i]
]

// The creator is asked to hand something over first. Real brands never need that.
const SCAM_MORE: Rule[] = [
  ['creator pays first', 4, /\b(?:(?<!what )you (?:just |only |simply )?(?:pay|cover)\b(?! for\b(?! (?:the )?(?:shipping|postage|delivery|customs)))|all you (?:need|have) to do is (?:cover|pay)|(?:pay|cover)(?: the| a| your)? ?\$?\s?[\d.,]*\s?(?:postage|shipping|customs|delivery|handling|registration|activation|onboarding|verification)\b[^.\n]{0,60}(?:https?:|here|link|to (?:release|receive|get|unlock))|pay \$\s?\d[\d.,]* (?:\w+ ){0,2}(?:fee|postage|shipping|customs)|pay(?:er)? d'abord|zuerst (?:bezahlen|zahlen)|il faut d'abord envoyer)/i],
  ['gift card or prepaid code', 5, /\b(?:(?:buy|purchase|get|pick up|grab|envoyer|kaufen)\b[^.\n]{0,60}(?:gift ?cards?|prepaid (?:visa|mastercard|card)s?|paysafecards?|amazon cards?|cartes? (?:cadeau|paysafecard)|guthabenkarten?)|(?:send|e-?mail|text|share)\b[^.\n]{0,30}\b(?:the |us the |me the )?(?<!(?:spark ads?|spark|ads?|discount|promo|coupon|tracking|authori[sz]ation|auth|affiliate|referral|video|creator|partnership) )(?:codes?|serial(?: number)?s?|pins?)\b(?! (?:maya|for your|in the caption)))/i],
  ['verification code', 5, /\b(?:(?:send|give|tell|share|forward)\b[^.\n]{0,30}\bcode\b[^.\n]{0,40}(?:texted|sent to you|you (?:will )?(?:receive|get))|code (?:that )?(?:will be |was |is )?(?:texted|sent) to (?:you|your phone))/i],
  ['buy and be refunded', 4, /\b(?<!\b(?:my|i|i've|i have|we|our) (?:\w+ )?)(?:buy|purchase|order)\b(?! (?:#|no\.?|number|id)\s?\d)[^\n]{0,140}\b(?:refund|reimburse|pay you back)|\b(?:buy|purchase) (?:the |our |a )?(?:product|sample|item)s? from (?:our|the) (?:recommended|approved|partner) (?:vendor|supplier|store)/i],
  ['bank or card details through a link or chat', 4, /\b(?:bank details|bankdaten|coordonn[ée]es bancaires|datos bancarios|credit card (?:details|number|info)|card details)\b[^\n]{0,160}(?:https?:|whatsapp|telegram)|(?:https?:|whatsapp|telegram)[^\n]{0,160}\b(?:bank details|bankdaten|credit card (?:details|number)|card details)\b/i],
  ['sign in to open', 3, /\b(?:needs?|requires?|asks?|wants?) (?:you|u) to (?:sign|log) ?in\b|once you(?:'ve| have) logged in|\/login\b/i],
  ['threatening invoice or file', 4, /\b(?:overdue|past due|unpaid)\b[^\n]{0,160}\b(?:legal action|collections?|immediately|within 24)|\.(?:zip|exe|scr|iso)\b/i],
  ['cheque', 4, /\b(?:company|business|personal) che(?:ck|que)\b/i],
  // In a real deal the creator never pays, never hands over account access and never moves money for the brand.
  ['fee to release a parcel or account', 8, /\b(?:package|parcel|shipment|delivery|order)\b[^.\n]{0,80}\b(?:could not|couldn't|cannot|unable to|was not|is on hold|held|pending)\b[\s\S]{0,160}\b(?:pay(?:ment)?|fee|charge|customs (?:duty|duties)|\$\s?\d|€\s?\d|£\s?\d)\b[\s\S]{0,100}https?:\/\//i],
  ['creator is asked to send money', 5, /\bmake a (?:\$|€|£)\s?\d[\d,.]* (?:purchase|payment|deposit)|\b(?:need|require|ask for) a (?:payment|deposit) of\b/i],
  ['fee or deposit charged to the creator', 5, /\b(?:refundable|returnable)\s+(?:(?:\$|€|£)\s?[\d,.]+\s+)?(?:[\w-]+\s){0,2}?(?:deposit|payment|fee|membership)\b|\b(?:registration|membership|set-?up|sign-?up|joining|handling|processing|activation|onboarding|stamping|admin(?:istration)?|commitment|security|enrol?ment|listing|verification)\s+(?:fee|deposit|payment|charge)\b|\b(?<!(?:sent|paid|wired|released|transferred|pay|send) (?:the |our |a |your |you the )?)(?:membership|deposit)\b(?! (?:today|yesterday|this|on|last|went|was|has|is))[^.!?\n]{0,25}(?:of|:)\s*(?:\$|€|£)\s?\d|\bcosts? (?:\$|€|£)\s?\d[\d,.]* to (?:register|join|sign|enrol|list|be|get)\b/i],
  ['asks for account access', 5, /\b(?:send|share|give|provide|tell|need|require|e-?mail)\b[^.!?\n]{0,60}\b(?:log-?in(?: details)?|passwords?|passcode|(?<!\bads? |\bspark ads? |\bvideo |\bboost )authori[sz]ation code|access to your (?:\w+ ){0,2}account|seller cent(?:er|re) (?:e-?mail|log-?in|credentials))\b/i],
  ['moves money through the creator', 5, /\b(?:receive|accept|collect) (?:the )?(?:payments?|funds|money|transfers?)\b[^.!?\n]{0,80}\b(?:forward|pass (?:it|them) on|send (?:it|them)|transfer)|\buse (?:\$|€|£)\s?[\d,.]+ of (?:it|that|the)\b|\bdeposit it and (?:buy|purchase|send|pay)|\bche(?:ck|que)\b[^.!?\n]{0,80}\b(?:pay|send|buy|forward|refund)\b[^.!?\n]{0,40}\b(?:vendor|supplier|agent|difference|back|rest)\b/i],
  ['bank details changed', 4, /\b(?:bank|payment|account|wire) details have changed\b|\bnew (?:bank )?account\b[^.\n]{0,40}\b(?:invoices?|pay)/i],
  ['payment waiting', 3, /\b(?:payment|funds?|money|zahlung|paiement|pago)\b[^.\n]{0,40}(?:waiting|wartet|pending release|on hold|en attente|pendiente)\b/i]
]

const SPAM: Rule[] = [
  ['sign-up pitch', 3, /\b(?:sign up|(?:take|complete) our \d+[- ]?min(?:ute)? survey|free trial|fre trial|book a (?:demo|call)|\d+ ?min(?:ute)? demo|(?:pro|premium|starter) plan|\$\s?\d+\s?\/\s?mo\b|per month|membership|onboarding\)|subscribe (?:now|today)|redeem|donate|fundraiser|follow back|get started today|reply to start|rate card|feature package|press kit|available for interviews|tryout|try out our|check out my page|points (?:are )?(?:about to )?expire)\b/i],
  ['priced offer to the creator', 3, /\b(?:(?:starting at|only|just) \$\s?\d[\d.,]*|\$\s?\d[\d.,]*\s?\/\s?(?:mo|month|week|video|post)\b|(?:list|contacts|boost|plan|package|service|membership|feature)\b[^.\n]{0,30} for \$\s?\d|for \$\s?\d[\d.,]*\. (?:boost|fast|reply|sign|get)|price(?: per \w+)?: ?\$\s?\d|\$\s?\d[\d.,]* (?:for a (?:boost|feature|package|listing)|per (?:post|video)\b[^.\n]{0,40}(?:portfolio|turnaround|backlinks?))|\d[\d.,]* ?followers? (?:ab|for|pour|por)\b|ab \d+ ?€)/i],
  ['promotion (other languages)', 3, /(?:\b(?:oferta especial|descuento|inscr[ií]bete|darse de baja|se d[ée]sabonner|avec le code|nouvelle collection|d[ée]couvrez|rabatt|abmelden|jetzt (?:kaufen|anmelden)|wir liefern)\b|-\d{1,2} ?% (?:avec|con|mit|sur|en|de|auf)\b)/i],
  ['seller describes own service', 3, /\b(?:i (?:edit|design|build|write|manage|offer)\b[^.\n]{0,40}(?:for (?:food |tiktok )?creators|tiktoks|videos|websites|thumbnails)|our (?:agency|team|company|service|studio|tool|app|platform|software) (?:provides|offers|helps|specializes|specialises|can)|we are an? (?:\w+ )?(?:agency|studio|platform)\b[^.\n]{0,80}(?:hire us|sign with us|join(?:ing)? our|our network)|we can (?:promote|get you|help your)|if you sign with us|protect your brand|we provide\b)/i],
  ['sells a service', 3, /\b(?:we (?:help|offer|provide|specialize|specialise|build|design|develop|run|manage|create|deliver|guarantee|can (?:help|get|grow|boost|increase|manage|run|edit|build))\b[^.\n]{0,80}(?:creators?|influencers?|brands?|businesses|sellers|clients|followers|views|engagement|website|seo|ranking|traffic|leads|shop|store|channel|account|editing|videos? editing|thumbnails?|ads?|growth|revenue|gmv)|our (?:agency|service|services|software|tool|tools|platform|app|course|program(?:me)?|team of (?:editors|developers|designers|experts)|packages?|plans?|pricing|clients|saas|solution|ai tool|editors?) (?:offers?|provides?|helps?|can|will|start|includes?|is|are|have|has)|(?:book|schedule|grab|claim) (?:a |your )?(?:free )?(?:demo|consultation|strategy (?:call|session)|audit|discovery call|trial)|free (?:trial|audit|consultation|demo|quote|sample edit|strategy session)|(?:are you|who is) the right person (?:to (?:speak|talk)|for)|want us to (?:manage|run|handle|edit|grow|build)|hire (?:us|me|our)|i(?:'m| am) a (?:freelance |professional |certified )?(?:video editor|editor|web (?:designer|developer)|seo (?:expert|specialist)|graphic designer|virtual assistant|social media manager|thumbnail designer|developer|copywriter|growth (?:expert|hacker))|i (?:can|will) (?:edit|design|build|grow|manage|redesign|optimi[sz]e) your)/i],
  ['growth for sale', 3, /\b(?:(?:buy|get|gain|grow|boost|increase|skyrocket|10x|double|more)\s(?:\w+\s){0,3}?(?:real |organic |active |targeted |instant )?(?:followers|views|likes|subscribers|engagement|traffic|rankings?|reach)\b|(?:\d[\d,]*k?\+? )(?:real |organic )?(?:followers|views|likes) (?:for|in|guaranteed|\$)|guaranteed (?:followers|views|results|growth|ranking|sales)|go viral (?:guaranteed|in \d|with our)|seo\b|backlinks?|guest post|link (?:insertion|building|exchange)|domain authority|first page of google|web ?(?:site)? (?:design|redesign|development)|lead generation|email list|cold (?:email|outreach) (?:tool|service|software))/i],
  ['promotion', 3, /\b(?:\d{1,2}% off (?:all|every|site|store|your (?:first|next)|annual|everything|sitewide|today|this week)|sitewide|flash sale|black friday|cyber monday|clearance|early[- ]bird|limited[- ]time (?:offer|deal|only)|offer (?:ends|expires)|sale ends|ends (?:tonight|tomorrow|soon|sunday|friday)|use code \w+ (?:at checkout|for)|shop now|buy now|order now|free shipping on (?:all|orders)|new arrivals|back in stock|just dropped|coupon inside|save (?:big|up to|\$?\d+)|upgrade (?:now|today|your plan)|your (?:trial|subscription|plan) (?:is |has |will )?(?:expir|end|renew)|become a (?:\w+ )?member|join (?:\d[\d,]*\+? )?(?:creators|members|subscribers|marketers) (?:who|already)|price (?:list|sheet)|catalog(?:ue)?\b|moq\b|wholesale|oem\b|factory (?:price|direct)|we are (?:a |an )?(?:leading |professional )?(?:manufacturer|factory|supplier|exporter|trading company))/i],
  ['newsletter', 3, /\b(?:view (?:this (?:e-?mail|message) )?in (?:your )?browser|unsubscribe|manage (?:your )?(?:e-?mail )?preferences|update your preferences|you(?:'re| are) receiving this (?:e-?mail|message|because)|you received this because|opt[- ]out|to stop receiving|no longer wish to receive|mailing list|newsletter|weekly (?:digest|roundup|update)|this week(?:'s)? (?:in|top|digest|picks)|in this issue|read more\s*(?:→|>|»)|all rights reserved|©\s?20\d\d)/i],
  ['event or course', 3, /\b(?:webinar|masterclass|master class|workshop|summit|bootcamp|boot camp|(?:online |\d[- ]week |video )?(?<!\bof )(?<!\bdue )course\b(?! of)|e-?book|free (?:guide|pdf|training|checklist|template)|register (?:now|here|today|for free|your spot)|save your (?:seat|spot)|reserve your (?:seat|spot)|limited (?:seats|spots)|enroll(?:ment)?|cohort|coaching program|mentorship program|quit your 9|\$\d+k?\s?(?:\/|a|per) ?month (?:with|from|on) tiktok|passive income|make money online|side hustle)/i],
  ['offers to represent the creator', 7, /\b(?:talent|creator|influencer) (?:manager|management|agent|agency|rep)\b[^.\n]{0,80}\b(?:represent|sign|manage|take on) (?:you|u)\b|\b(?:i|we)(?:'d| would)? (?:love|like) to (?:represent|manage) (?:you|u)\b(?! (?:for|on|in) (?:a|an|the|this|our)\b)|\b(?:represent|manage)(?:ing)? (?:you|u)\b[^.\n]{0,80}\b(?:i|we) take (?:a |only |just )?\d{1,2} ?%|\b(?:i|we) take (?:a |only |just )?\d{1,2} ?%[^.\n]{0,60}\b(?:your (?:rates?|deals?|income|earnings)|brand deals)\b/i],
  ['survey or press', 2, /\b(?:(?:complete|take|fill (?:out|in)|answer) (?:this|our|a) (?:short |quick |brief |\d[- ]minute )?(?:survey|questionnaire|poll)|survey (?:link|takes|on)|press release|for immediate release|media advisory|embargo(?:ed)?|\bpr newswire\b|we(?:'re| are) (?:excited|thrilled|pleased|proud) to announce(?! (?:a|our) (?:collab|partnership) with you))/i],
  ['generic bulk address', 1, /^(?:\s*)(?:dear (?:sir|madam|sir\/madam|sir or madam|friend|customer|user|business owner|owner|webmaster|admin|valued (?:customer|member|creator))|hello (?:dear|friend|business owner|there business)|greetings of the day|hope this (?:e-?mail|message) finds you well\.? (?:we|i) (?:are|am) (?:a|an))/i]
]

const DEAL: Rule[] = [
  ['asks for rates', 3, /\bhow much (?:for|is|would|wld|do (?:you|u) (?:charge|take|want)|(?:you|u) charg\w*|does (?:she|maya) charge)\b[^.?!\n]{0,25}\b(?:posts?|videos?|vids?|tiktoks?|promos?|promotions?|shout-?outs?|collabs?|ads?|reviews?)\b|\bdo (?:you|u) do (?:paid )?(?:promos?|promotions?|collabs?|brand deals|sponsored (?:posts?|videos?|content))\b|\bwhat(?:'s| is|s| are) (?:your|ur) (?:rates?|prices?|pricing|fees?)\b/i],
  ['asks for content', 3, /\b(?:(?:love|like|want|hoping|looking|interested|excited|keen)\b[^.\n]{0,40}(?:to (?:work|collab\w*|partner|team up|sponsor)|for you to|have you|you to (?:create|make|post|feature|try|review|film|promote))|(?:work|collab\w*|partner(?:ing)?|team up) with you|(?:sponsor|sponsoring|sponsored) (?:a |an |one |\d+ |your |some )?(?:video|videos|post|posts|content|tiktok|reel)|(?:create|make|film|post|produce|shoot|do) (?:a |an |one |two |three |\d+ |some |us )?(?:\w+ ){0,3}?(?:videos?|tiktoks?|posts?|reels?|ugc|live ?streams?|lives?\b|content) (?:for|featuring|about|with|using|showcasing|around|on) |(?:feature|featuring|showcase|showcasing|promote|promoting|review|reviewing|try|trying) (?:our|the|my) |(?:\d+|one|two|three|four|five|a|an) (?:\w+ ){0,2}?(?:videos?|tiktoks?|posts?|reels?|live ?streams?)\b[^.\n]{0,60}(?:\$|for|usage|budget|rate|fee|commission|per|each)|paid (?:collab\w*|partnership|campaign|promotion|post|opportunity|sponsorship)|brand (?:deal|partnership|collab\w*|ambassador)|ugc\b|your (?:rates?|rate card|media kit|pricing|fee|fees|quote)\b|what (?:do|would) you charge|how much (?:do|would) you charge|target collab\w*|open collab\w*|affiliate (?:campaign|collab\w*|partnership)|shoppable video|tiktok shop (?:collab\w*|campaign|partnership|creator|affiliate)|seller center)/i],
  ['commercial terms', 2, /\b(?:(?:\d{1,2})\s?% commission|commission (?:of|at|rate|is|:)\s?\d|flat fee|usage rights?|spark ads?|whitelist\w*|exclusiv\w+|deliverables?|net ?\d{2}\b|upfront|deposit of|invoice|w-?9|purchase order|\bpo\b number|budget (?:is|of|for|tops|:)|we (?:can|could|would|will|are able to) (?:offer|pay|do|go (?:up )?to)|(?:our|the) offer|counter(?:offer)?|per video|per post|\$\s?\d[\d,]*\s?(?:per|each|a|for (?:the|all|both|\d|one|two|three)|total|flat|plus|\+)|free (?:sample|product)s?|send(?:ing)? you (?:a |our |the |some |free )|gifted|pr (?:package|box)|sample request|in exchange for|product seeding)/i],
  ['thread reply', 2, /\b(?:option [abc]\b|as (?:discussed|agreed|mentioned)|per (?:our|your) (?:last|previous|earlier)|your (?:quote|proposal|counter|last (?:e-?mail|message))|the (?:contract|agreement|brief|draft|invoice|deposit|sample|samples|tracking)|(?:any|quick) (?:update|news|thoughts) on (?:the|our|this|my)|following up on (?:the|our|my) (?:offer|proposal|collab\w*|e-?mail|message|partnership)|sounds good|works for us|we accept|we(?:'d| would) like to (?:move|go) (?:forward|ahead)|(?:move|moving|go|going) (?:forward|ahead) with|we(?:'ll| will) have to pass|out of (?:our )?budget|go live|posting date|talking points|approved to post|usage for)/i],
  ['deal words (other languages)', 2, /\b(?:colaboraci[oó]n|propuesta|tarifas?|presupuesto|v[ií]deos? (?:para|de|sobre)|campa[nñ]a|zusammenarbeit|kooperation|angebot|honorar|videos? f[uü]r|kampagne|verg[uü]tung|partenariat|proposition|tarifs?|vid[eé]os? pour|campagne|r[eé]mun[eé]ration|parceria|proposta)\b/i]
]

const DEAL_MORE: Rule[] = [
  ['brand introduces itself', 2, /\b(?:i'm|i am|this is|my name is|it's) [A-Z][\w'-]+(?: [A-Z][\w'-]+)?,? (?:from|with|at|over at|here from) (?:the )?[A-Z0-9]/],
  ['pitches a product for the audience', 3, /\b(?:(?:our|we make|we sell|we are an?|we're an?)\b[^.\n]{0,60}\b(?:(?:great|good|perfect|natural|strong) (?:fit|match)|for your audience|brand)|open to (?:a |an )?(?:collab\w*|partnership|paid partnership)|taking on (?:brand )?(?:partnerships|collabs|sponsorships|deals)|(?:brand|paid) (?:partnership|collab\w*|deal)s?)\b/i],
  ['pays or gifts the creator', 3, /(?:\b(?:\$\s?\d[\d,.]*k?|\d[\d.,]* ?(?:€|usd|dollars)) (?:for|per|each|flat|fee|je|pauschale|a|an)\b[^.\n]{0,30}(?:video|post|tiktok|vid)\b|\b(?:fee|rate|budget|kill fee)s?\b[^.\n]{0,20}(?:\$\s?\d|\d ?€)|\b(?:gift you|send you (?:our|a|an|the|some)\b|free (?:product|unit|sample|set)|product is free|can you do \$?\s?\d|same (?:\$\s?\d[\d,]* )?(?:rate|fee)|honou?r the \$|(?:at|for) the same rate|pauschale|bezahlte|de regalo|mandarte|comisi[oó]n del|\d ?€ je video)\b)/i],
  ['working on a deal', 2, /\b(?:campaign|brief|draft|first cut|caption|voiceover|re-?shoot|re-?record|goes? live|kill fee|media ?kit|renew|new quote|your rates?|the (?:video|vid|post|collab|partnership|shoot|dreh)|posting date|post date|shipment|sent (?:u|you) a (?:box|package|parcel)|(?:your|the best|an) address|competing|launch|go with (?:a different|another) creator|out of our range|tiktok shop|deliverables?|kooperation\w*|zusammenarbeit|colaboraci[oó]n|partenariat|signed and sent|#ad\b)\b/i]
]

const OTHER: Rule[] = [
  ['personal video request', 5, /\b(?:birthday|anniversary|get[- ]well|congratulat\w+|graduation|good ?luck) (?:video|message|shout-?out|greeting|wish)\b|\b(?:video|message|shout-?out|greeting) for (?:my|our|her|his) (?:daughter|son|kid|kids|child|mom|mum|dad|wife|husband|girlfriend|boyfriend|friend|niece|nephew|brother|sister|grandma|grandpa|class)\b/i],
  ['speaking invitation', 5, /\b(?:speak(?:ing)? at|(?:give|giving|deliver) a (?:\d+[- ]minute )?(?:talk|keynote)|keynote|on a panel|panel(?:list| discussion)|honorarium|guest speaker|fireside chat)\b/i],
  ['no brand involved', 4, /\b(?:no (?:sponsor|brand)\b|just (?:for fun|conversation)|have you on as a guest|on (?:my|our) podcast|looking for work|do you need an? (?:editor|assistant|intern))/i],
  ['fan or personal', 3, /\b(?:i (?:just )?(?:wanted|want) to say|big fan|huge fan|love your (?:videos|content|recipes|channel|page)\b(?![^\n]{0,160}(?:collab|partner|sponsor|brand|product|rate|campaign|offer|\$|great fit|audience|\bour\b|we make))|your (?:\w+ )?(?:video|recipe|tutorial) (?:changed|saved|inspired|made my|helped)|made (?:it|this|your \w+) for my (?:family|kids|husband|wife|friends|partner|mom|dad)|what (?:was|is|kind of|brand of) (?:the |that )?(?:\w+ ){0,3}?(?:you used|did you use|in (?:the|your))|can you (?:share|post|send) the recipe|where did you (?:get|buy)|aunt|uncle|grandma|mom here|dad here|love you|see you (?:on|at|sunday|saturday|tonight|tomorrow)|dinner at|bring the|happy birthday|keep (?:it up|up the (?:great|good|amazing) work)|you(?:'re| are) (?:such )?an inspiration)/i],
  ['research or press request', 3, /\b(?:(?:school|class|college|university|uni|thesis|dissertation|capstone|research) (?:project|paper|study|assignment)|writing (?:my|a|an) (?:thesis|dissertation|article|piece|story|paper|book)|(?:i'm|i am) a (?:\w+ )?(?:student|journalist|reporter|researcher|phd|grad student|writer (?:for|at)|producer (?:for|at|with))|(?:for|with|from) (?:the )?[\w ]{2,30}(?:times|post|journal|magazine|gazette|tribune|herald|podcast|radio|news)\b[^.\n]{0,60}(?:interview|quote|comment|story|feature|episode|guest)|(?:interview|quote|comment) (?:you|for (?:my|a|an|our) (?:article|story|piece|podcast|thesis|paper|class|project))|be a guest on|not commercial|for a class)/i],
  ['wrong recipient', 3, /\b(?:hi|hello|dear|hey) (?:dr\.?|mr\.?|mrs\.?|ms\.?|prof\.?) [A-Z]|\b(?:wrong (?:person|address|e-?mail|recipient)|meant (?:for|to send)|sent (?:this )?(?:to you )?(?:by|in) (?:mistake|error)|please disregard|ignore (?:my|the) (?:last|previous) (?:e-?mail|message))/i],
  ['complaint or legal', 3, /\b(?:arrived (?:broken|damaged|late)|(?:want|get|need|request(?:ing)?) (?:a |my )?refund|never (?:arrived|received|got)|i bought (?:the|a|an|your)|i ordered|cease and desist|\besq\b|attorney(?:s)? (?:at law|for)|law (?:firm|offices?)|our client(?:'s)?|on behalf of our client|without (?:a )?licen[cs]e|remove the content|take ?down (?:notice|request)|dmca|defamat\w+|small claims|formal (?:notice|complaint)|this letter (?:concerns|serves|is to))/i],
  ['creator peer', 2, /\b(?:fellow creator|i(?:'m| am) (?:also )?a (?:\w+ )?(?:creator|tiktoker|food blogger|youtuber)|(?:any|some) (?:advice|tips)|how (?:did|do) you (?:get|grow|start|find|land|price|edit)|duet|stitch|collab (?:video|on a (?:video|recipe|live))|shout ?out for shout ?out|s4s|follow for follow|can you follow (?:me|back))/i]
]

/**
 * Is the reader being asked to send money? "Please send us $50" and "participants send a $120 deposit" are;
 * "we'd pay $300" and "we'll send you $2,000" are the brand paying, which is what a deal is.
 */
export function creatorPays(text: string): boolean {
  const re = /\b(?:send(?:ing)?|pay(?:ing)?|wir(?:e|ing)|transfer(?:ring)?|remit(?:ting)?|deposit(?:ing)?|plac(?:e|ing)|cover(?:ing)?)\s+(us |me |over |in )?(?:(?:a|an|the|just|only|your|one|small) )?(?:[\w-]+ ){0,3}?(?:\$|€|£|usd )\s?\d/gi
  for (const m of text.matchAll(re)) {
    if (/^\w+\s+(?:you|your)\b/i.test(m[0])) continue
    const clause = text.slice(0, m.index).split(/[.!?;\n]/).pop()!.toLowerCase()
    // the brand reporting a payment it has made: "just sent the deposit - $225 via paypal"
    if (/\b(?:sent|paid|wired|transferred|released|went out)\b/.test(clause)) continue
    // "can't pay much - maybe $150": the writer on what they themselves can pay
    if (/\b(?:can'?t|cannot|can|could|couldn'?t|able to|afford to|happy to|willing to|going to|gonna|budget to)\s*$/.test(clause) && !/\b(?:you|u|creators?|participants?|applicants?|members?)\b/.test(clause)) continue
    const fromBrandFirst = /\b(?:we|i|we'd|we'll|i'd|i'll|ill|id|well|our (?:team|client|brand)|the (?:brand|client|company)|they)\b/.test(clause)
    // with the brand as the subject, only an explicit demand turns the payment around ("we ask all participants to send…")
    const toCreator = (fromBrandFirst ? /\b(?:please|kindly|creators?|participants?|finalists?|members?|applicants?|winners?|must|required|need(?:s)? to|have to|ask(?:s|ing)? (?:that |all |every |you |each )|you(?:'ll| will| would)? (?:just |only |simply |first )?(?:need|have|must)?)\s*(?:to )?$/ : /\b(?:you|please|kindly|creators?|participants?|finalists?|members?|applicants?|winners?|must|required|need to|have to|first)\b/).test(clause)
    const fromBrand = /\b(?:we|i|we'd|we'll|i'd|i'll|ill|id|well|our (?:team|client|brand)|the (?:brand|client|company)|they)\b/.test(clause)
    // "can we pay in three instalments of $433?": the brand is the one paying
    if (m[1]?.trim().toLowerCase() === 'in' && fromBrandFirst && !toCreator) continue
    if (m[1] || toCreator || (!fromBrand && clause.trim().split(/\s+/).filter(Boolean).length <= 3)) {
      // "we ask you to pay" is still the creator paying; "we will pay you" was skipped above
      if (fromBrand && !toCreator && !m[1]) continue
      return true
    }
  }
  return false
}

function score(rules: Rule[], text: string, reasons: string[], tag: string): number {
  let total = 0
  for (const [name, weight, re] of rules) {
    if (re.test(text)) { total += weight; reasons.push(`${tag}: ${name}`) }
  }
  return total
}

export interface ClassifyContext {
  /** We are already talking to this sender about a deal. */
  inThread: boolean
  /** The terms reader found deliverables or an answer to our proposal in this message. */
  dealTerms?: boolean
}

/** The hand-written rules alone. `raw` is the whole email as received; `body` is the same without the quoted thread and signature. */
export function classifyByRules(raw: string, body: string, ctx: ClassifyContext = { inThread: false }): Classification {
  const sorry = /\b(?:ignore|disregard|sorry (?:about|for)|apologies for|excuse) (?:that|the|my) (?:last )?(?:auto[- ]?reply|auto[- ]?response|out[- ]of[- ]office|automatic reply)[^.!?;\n]*[.!?;]?|\bmy out[- ]of[- ]office (?:fired|went out|was sent|kicked in)[^.!?\n]*[.!?]?/gi
  if (sorry.test(body)) { body = body.replace(sorry, ' '); raw = raw.replace(sorry, ' ') }
  const reasons: string[] = []
  // Quoted history says nothing about what this message is, but a machine notice is recognised from the whole text.
  const text = body.length >= 12 ? body : raw
  const scores: Record<Category, number> = {
    auto: score(AUTO, raw, reasons, 'auto') + score(AUTO_MORE, raw, reasons, 'auto'),
    scam: score(SCAM, raw, reasons, 'scam') + score(SCAM_MORE, raw, reasons, 'scam'),
    spam: score(SPAM, text, reasons, 'spam'),
    deal: score(DEAL, text, reasons, 'deal') + score(DEAL_MORE, text, reasons, 'deal'),
    other: score(OTHER, text, reasons, 'other')
  }
  if (creatorPays(raw) && !reasons.includes('scam: creator is asked to send money')) { scores.scam += 5; reasons.push('scam: creator is asked to send money') }
  if (scores.scam > 0 && /\b(?:don'?t|do not|never|no need to) (?:send|share|e-?mail)\b[^.\n]{0,40}(?:ssn|password|social security|card|bank)/i.test(raw) && reasons.filter(r => r.startsWith('scam: ')).length === 1) {
    scores.scam = 0
    reasons.splice(reasons.findIndex(r => r.startsWith('scam: ')), 1)
  }
  if (ctx.inThread) {
    scores.deal += 3
    // a person we are dealing with telling us the parcel is on its way is not a shop notification
    const i = reasons.indexOf('auto: order notice')
    if (i >= 0) { reasons.splice(i, 1); scores.auto -= 3 }
  }
  if (ctx.dealTerms) { scores.deal += 4; reasons.push('deal: states deliverables') }
  // praise and small talk are common in real outreach: they do not outweigh a concrete ask
  if (scores.deal >= 3) {
    const soft = ['other: fan or personal', 'other: creator peer']
    if (reasons.filter(r => r.startsWith('other: ')).every(r => soft.includes(r))) {
      scores.other = 0
      for (const r of soft) if (reasons.includes(r)) reasons.splice(reasons.indexOf(r), 1)
    }
  }
  const links = (raw.match(/https?:\/\/|www\./g) ?? []).length
  const money = /\$\s?\d|\d\s?(?:usd|dollars)\b/i.test(text)
  if (money && scores.deal > 0) scores.deal += 1
  // an absurd fee for very little work is a lure, not a rate
  const amounts = [...text.matchAll(/\$\s?(\d[\d,]*)(k)?/gi)].map(m => parseFloat(m[1]!.replace(/,/g, '')) * (m[2] ? 1000 : 1))
  const lure = amounts.some(a => a >= 5000) && /\b(?:each|per (?:video|post)|for (?:a|one|1) (?:\d+[- ]?sec(?:ond)?s? )?(?:video|post|promo|story)|30[- ]?sec|weekly|per week|a week)\b/i.test(text)
  // only ever supporting evidence: sales figures and bonuses put large numbers in honest emails too
  if (lure && scores.scam > 0) { scores.scam += 2; reasons.push('scam: outsized pay') }
  if (scores.scam > 0 && /\b(?:kindly|dear (?:creator|friend|beloved|winner|user)|god bless|esteemed)\b/i.test(text)) scores.scam += 1

  const result = (category: Category, confidence: 'high' | 'low'): Classification => ({ category, confidence, reasons, scores })

  if (scores.auto >= 3 && scores.auto >= scores.scam) return result('auto', scores.deal >= 5 ? 'low' : 'high')
  if (scores.scam >= 4) return result('scam', scores.scam >= 5 || scores.deal < 3 ? 'high' : 'low')
  if (scores.scam >= 2 && !ctx.inThread) return result('scam', 'low')

  const { deal, spam, other } = scores
  // Sure only when one kind of evidence stands alone; mixed evidence is for a closer look.
  const clean = (mine: number, a: number, b: number) => (scores.scam === 0 && a === 0 && b === 0 && mine >= 3 ? 'high' : 'low') as 'high' | 'low'
  if (ctx.inThread && spam < 6 && other < 3) return result('deal', scores.scam > 0 || spam >= 3 ? 'low' : 'high')
  if (spam >= 3 && spam >= deal) return result('spam', spam - deal >= 3 ? 'high' : clean(spam, deal, other))
  if (other >= 3 && other >= deal) return result('other', clean(other, deal, spam))
  if (deal >= 3) return result('deal', deal - spam >= 4 && other === 0 && scores.scam === 0 ? 'high' : clean(deal, spam, other))
  if (deal > 0 && deal >= spam && deal >= other) return result('deal', 'low')
  if (spam > 0 && spam >= other) return result('spam', 'low')
  if (links >= 2 && !money) return result('spam', 'low')
  return result('other', other > 0 ? 'high' : 'low')
}

/** Which rules fired on a first email. The trained classifier takes these as part of its input. */
export function ruleEvidence(raw: string, body: string): string[] {
  const r = classifyByRules(raw, body)
  return [...r.reasons, `verdict: ${r.category} ${r.confidence}`]
}

/**
 * `raw` is the whole email as received; `body` is the same without the quoted thread and signature.
 * A first email is sorted by the trained classifier, with the rules as its input and as a veto: fraud and machine
 * mail the rules are sure of stay as the rules say, and nothing is called a deal with confidence while any
 * sign of fraud is present. Inside a running thread the rules decide alone.
 */
export function classify(raw: string, body: string, ctx: ClassifyContext = { inThread: false }): Classification {
  const rules = classifyByRules(raw, body, ctx)
  if (ctx.inThread) return rules
  const p = predict(raw, ruleEvidence(raw, body))
  if (!p) return rules
  const best = (Object.keys(p) as Category[]).reduce((a, b) => (p[b] > p[a] ? b : a))
  if (rules.confidence === 'high' && rules.category === 'auto') return rules
  if (rules.confidence === 'high' && rules.category === 'scam') {
    // still never answered, but when the trained reader sees a real deal the creator gets to look before it is dropped
    return best === 'deal' && p.deal >= 0.6 ? { ...rules, confidence: 'low', reasons: [...rules.reasons, `learned: deal ${p.deal.toFixed(2)}`] } : rules
  }
  const reasons = [...rules.reasons, `learned: ${best} ${p[best].toFixed(2)}`]
  const out = (category: Category, confidence: 'high' | 'low'): Classification => ({ category, confidence, reasons, scores: rules.scores })
  if (best === 'deal') {
    // "urgent! a creator dropped out, video by Friday, $1,500": a hurry is the only doubt, and everything else reads as a deal
    const onlyHurry = rules.scores.scam === 2 && rules.reasons.filter(r => r.startsWith('scam: ')).join() === 'scam: secrecy or pressure' && /\burgent(?:ly)?[:!]/i.test(raw)
      && !/\b(?:do not (?:tell|share|discuss)|keep (?:this|it) (?:confidential|private|between us|secret)|act (?:now|fast|immediately)|final (?:warning|notice)|required)\b|https?:\/\//i.test(raw)
    if (onlyHurry && p.deal >= SURE_DEAL && p.scam < SCAM_DOUBT && rules.scores.deal >= 5) return out('deal', 'high')
    if (rules.scores.scam >= 2) return out('scam', 'low')
    // a talk at a conference, fee or not, is not a brand deal: the creator answers it
    if (rules.reasons.includes('other: speaking invitation') && p.deal < SURE_DEAL && !rules.reasons.includes('deal: states deliverables')) return out('other', 'low')
    // a birthday greeting for someone's daughter is a personal request, whatever is offered for it
    if (rules.reasons.includes('other: personal video request') && p.deal < SURE_DEAL) return out('other', 'low')
    // "i have a clothing brand. how much for a post": a plain question about rates with no link, no figure and nothing asked of the creator
    // is answered with the rates; a faint doubt from the trained reader alone does not hold it
    const plainRates = rules.reasons.includes('deal: asks for rates') && rules.scores.spam === 0 && rules.scores.other === 0 && p.scam < 0.12 && raw.length < 400 && !/https?:|www\.|\$\s?\d|\b(?:whatsapp|telegram|click|link|verify|password|gift ?card|crypto|invest\w*)\b/i.test(raw)
    const clean = rules.scores.scam === 0 && (p.scam < SCAM_DOUBT || plainRates)
    // a first offer that spells out deliverables and what it pays, with no rule seeing fraud, spam or anything else in it and
    // nothing in the text a scam needs (a link, a messenger, a payment detour, a credential): the trained reader's faint
    // doubt alone does not keep it from being answered
    const spelledOut = rules.scores.scam === 0 && rules.scores.spam === 0 && rules.scores.other === 0 && rules.scores.auto <= 0
      && rules.reasons.includes('deal: states deliverables') && (rules.reasons.includes('deal: pays or gifts the creator') || rules.reasons.includes('deal: commercial terms'))
      && p.deal >= 0.8 && p.scam < 0.15 && raw.length < 1500
      && !/https?:|www\.|\b(?:whatsapp|telegram|signal|click|link|verify|verification|password|login|log in|gift ?cards?|crypto|bitcoin|btc|eth|usdt|invest\w*|wallet|che(?:ck|que)s?|money order|western union|zelle|cash ?app|venmo|wire (?:the|back|it)|refund|overpa\w+|ssn|social security|bank (?:login|details|account)|routing|card (?:number|details)|fee to|registration|deposit (?:the|it)|urgent\w*|immediately|asap|act (?:now|fast)|selected|congratulations|winner|ambassador|dear)\b/i.test(raw)
    if (spelledOut) return out('deal', 'high')
    if (!clean) reasons.push('scam: some sign of fraud')
    return out('deal', clean && p.deal >= SURE_DEAL ? 'high' : 'low')
  }
  // a weak verdict against rules that found a concrete ask (deliverables stated, no sign of fraud): the creator's deal, not junk
  if (p[best] < 0.7 && rules.category === 'deal' && rules.scores.deal >= 5 && rules.scores.scam === 0 && rules.scores.spam < 3 && reasons.includes('deal: states deliverables')) return out('deal', 'low')
  // "can u promote my song?? ill pay $20": a weak verdict against a plain paid ask with nothing else in it
  if (p[best] < 0.6 && rules.category === 'deal' && rules.scores.scam === 0 && rules.scores.spam === 0 && rules.scores.other === 0 && /\$\s?\d|\d\s?(?:usd|dollars)\b/i.test(raw)
    && /\b(?:i|we)(?:'ll|'d| will| would| can)? pay\b|\bill pay\b|\b(?:our|my) budget\b|\bbudget (?:is|of)\b/i.test(raw)) return out('deal', 'low')
  return out(best, p[best] >= SURE_OTHER ? 'high' : 'low')
}

/** Thresholds chosen on mail held out by author during training (sim/train-classifier.ts), never on the frozen test set. */
const SURE_DEAL = 0.93
const SURE_OTHER = 0.9
const SCAM_DOUBT = 0.05
