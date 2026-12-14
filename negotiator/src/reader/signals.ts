/**
 * What an email is doing besides stating terms: stalling, asking for a call, sending a contract,
 * cancelling, chasing, and so on. Also the details needed to close: legal name, signer, dates.
 */
import { LEARNED_SIGNALS, predictSignals } from './learned.ts'
import { despell } from './spelling.ts'
import type { Details, Signal } from './types.ts'

type Rule = [Signal, RegExp, RegExp?]

const NOT_YET = /\b(?:once|when|after|as soon as|if|until|before|will|we'll|i'll|going to|plan to|should be able to|can you|could you|please (?:send|share|sign and send)|have you|did you|haven't|have not|hasn't|not yet|still waiting|waiting (?:on|for))\b[^.!?\n]{0,60}$/

const RULES: Rule[] = [
  ['stall', /\b(?:(?:i|we)(?:'ll| will| need to| have to| must| am going to| are going to|'m going to|'re going to)? (?:get back to you|circle back|come back to you|revert|follow up (?:with you )?(?:soon|shortly|next|once|after|when|by)|loop back|be in touch|touch base)|(?:let me|i'll|we'll|i need to|we need to|have to|need to|going to) (?:check|run (?:this|it)|confirm|discuss|talk|speak|sync|take (?:this|it)|bring (?:this|it)|review (?:this|it)|look into)[^.!?\n]{0,50}\b(?:with|by|past|to|internally)\b[^.!?\n]{0,40}(?:team|boss|manager|director|founder|ceo|legal|finance|client|leadership|higher[- ]ups?|partner|internally|marketing|cmo|stakeholders|approval)|(?:waiting|wait) (?:on|for) (?:approval|sign[- ]?off|budget|legal|finance|my|our|the (?:client|team|founder|budget))|pending (?:approval|sign[- ]?off|budget)|need(?:s)? (?:internal )?(?:approval|sign[- ]?off)|give (?:me|us) (?:a (?:few|couple)|until|some|\d+)|bear with (?:me|us)|sit tight|hold tight|will (?:update|let) you (?:know )?(?:soon|shortly|once|when|as soon|by|next)|(?:i|we)(?:'ll| will) (?:update you|let you know|have an answer|confirm (?:back )?(?:by|soon|shortly|next|tomorrow|once))|on (?:vacation|leave|holiday|pto) until|back (?:in (?:the )?office )?on (?:mon|tues|wednes|thurs|fri)|still (?:reviewing|discussing|waiting|deciding|working (?:on|through)))/],
  ['call_request', /\b(?:(?:hop|jump|get|be|chat|talk|speak|connect|discuss(?: this| it)?|go over (?:this|it|things)|sync)\s(?:\w+\s){0,3}?(?:on|over|via|by|through)\s(?:a |the )?(?:quick |short |brief |\d+[- ]min(?:ute)? )?(?:call|phone|zoom|meet|google meet|teams|video(?: call| chat)?|facetime)|(?:schedule|set up|book|arrange|have|do) (?:a |an )?(?:quick |short |brief |intro |introductory |discovery |\d+[- ]min(?:ute)? )?(?:call|zoom|meeting|chat|video call|google meet)|(?:free|available|time|open|around) (?:for|to (?:hop on|jump on|do|have)) (?:a )?(?:quick |short |brief )?(?:call|chat|zoom|meeting)|(?:what(?:'s| is) (?:the best|a good) (?:number|phone)|(?:your|a) (?:phone|cell|mobile) number)|calendly\.com|cal\.com\/|give (?:me|us) a (?:call|ring)|can (?:i|we) call you|call (?:me|us) (?:at|on)|let's (?:chat|talk) (?:live|by phone|on the phone))/],
  ['attachment', /\b(?:(?:see|find|review|check|open|per|in|view|read|refer to)\s(?:the\s|our\s|my\s)?attach(?:ed|ment)|attach(?:ed|ing) (?:is|are|you(?:'ll| will) find|please find|here|the|our|a|an|for)|(?:i(?:'ve| have)?|we(?:'ve| have)?) attached|(?:is|are) attached|in the attach(?:ed|ment)|as attached|\.(?:pdf|docx?|pptx?|xlsx?)\b|(?:details|terms|brief|contract|agreement|offer|proposal|deck|scope|sow) (?:is|are) (?:in|at|on|behind|available (?:at|in|via)) (?:the|this|our) (?:link|doc|deck|pdf|file|drive|folder|portal|form)|(?:google|g)[ -]?(?:doc|drive|sheet)|docs\.google\.com|dropbox\.com|notion\.so|(?:fill (?:out|in)|complete|submit) (?:the|this|our) (?:form|application|onboarding))/],
  ['contract_sent', /\b(?:(?:sent|sending|send(?:ing)? (?:over|across|through)|emailed|shared|attached|attaching|forwarded|here(?:'s| is)|just (?:sent|shared)|uploaded)\s(?:\w+\s){0,5}?(?:the |our |a |an |you (?:the |our |a |an )?)?(?:\w+\s){0,2}?(?:contract|agreement|paperwork|msa|sow|statement of work|influencer agreement|docusign|pandadoc|hellosign|dropbox sign|adobe sign|nda)|(?:contract|agreement|paperwork|sow|docusign|pandadoc|nda) (?:is |has been |was |should be |will be )?(?:attached|in your inbox|on its way|coming (?:your way|through|over)|headed your way|sent|enclosed|ready (?:for|to) (?:sign|your signature|signature|review))|(?:please|kindly) (?:sign|e-?sign|review and sign|countersign)|for (?:your|the creator's|maya's) (?:signature|e-?signature|review and signature)|you should (?:have|see|receive) (?:a |an |the )?(?:docusign|pandadoc|hellosign|contract|agreement))/, NOT_YET],
  ['contract_signed', /\b(?:(?:we(?:'ve| have)?|i(?:'ve| have)?|our \w+ (?:has|have)|legal (?:has|have)|\w+ (?:has|have)) (?:now |just |already |both )?(?:signed|countersigned|executed|e-?signed)|(?:signed|countersigned|executed|fully[- ]executed) (?:copy|version|contract|agreement|paperwork|on our (?:end|side))|(?:contract|agreement|paperwork) (?:is |has been |was )(?:now )?(?:signed|countersigned|executed|fully executed|all signed)|signed (?:and|&) (?:returned|sent back|attached)|all signed|fully executed)/, NOT_YET],
  ['product_shipped', /\b(?:(?:has|have|was|were|is|are|got|been|just|already) (?:now |been |just |already )?(?:shipped|dispatched|mailed|sent out|posted|delivered|out for delivery|on (?:its|their) way|in transit)|(?:shipped|dispatched|mailed|sent) (?:out )?(?:the |your |a |an )?(?:product|package|parcel|sample|samples|box|kit|unit|units|order|pr (?:box|package))|(?:package|parcel|product|samples?|box|kit|order|shipment) (?:is |are |has |have |was |went |should (?:be )?)?(?:shipped|out|on (?:its|the|their) way|en route|in the mail|in transit|arriv(?:e|ing)|land(?:ing)?|delivered|left)|tracking (?:number|no\.?|#|link|info|code|id|details)\s*(?:is|:|-)|here(?:'s| is) (?:the |your )?tracking|\b(?:1Z[0-9A-Z]{16}|9[2-5]\d{20,24}|\d{12,15}(?=\b)))/i, NOT_YET],
  ['payment_sent', /\b(?:(?:payment|deposit|invoice|balance|upfront|first half|second half|remaining|the 50%|funds|transfer|wire|ach|paypal)\s(?:\w+\s){0,4}?(?:has been|was|is|have been|were|just|went|got)\s(?:\w+\s)?(?:sent|paid|processed|released|issued|initiated|submitted|completed|cleared|made|transferred|wired|through|out)|(?:we(?:'ve| have)?|i(?:'ve| have)?|finance (?:has|have)|accounts? payable (?:has|have)|ap (?:has|have)) (?:just |now |already )?(?:paid|sent|processed|released|wired|transferred|issued|submitted|initiated)\s(?:\w+\s){0,4}?(?:(?:payment|deposit|invoice|balance|upfront|funds|transfer|wire|half|fee)(?![a-z])|\$)|paid (?:in full|the invoice|your invoice|the deposit|the balance)|you should (?:see|receive|have) (?:the |your )?(?:payment|deposit|funds|money|transfer)|payment (?:confirmation|receipt))/, NOT_YET],
  ['brief_sent', /\b(?:(?:here(?:'s| is| are)|below (?:is|are)|i(?:'ve| have) (?:pasted|included|outlined|put)|sharing|see below for|as follows)[^.!?\n]{0,40}(?:brief|talking points|key (?:messages|points|messaging)|guidelines|content direction|creative direction|do'?s and don'?ts|must[- ]haves?|requirements)|(?:brief|talking points|key (?:messages|points|messaging)|content guidelines|creative direction|do'?s and don'?ts|must[- ]haves?|mandatories)\s*(?:\(.*\))?\s*:\s*\n|(?:talking points|key messages|key points|must[- ]mentions?|hooks?|cta|call to action)\s*:)/],
  ['revision_request', /\b(?:(?:could|can|would) you (?:please )?(?:re-?shoot|re-?film|re-?record|re-?edit|redo|re-?do|trim|cut|change|swap|remove|add|fix|adjust|tweak|shorten|update(?! us)|re-?upload)\s(?:\w+\s){0,6}?(?:video|clip|draft|intro|hook|caption|voice ?over|audio|shot|scene|ending|part|section|text|music|sound|cta|logo|link|hashtags?)|(?:a few|some|couple of|minor|small|quick|two|three|one) (?:\w+ )?(?:edits|tweaks|changes|notes|revisions|adjustments|fixes|pieces of feedback)\b|(?:feedback|notes|revisions|edits) (?:on|for|to) (?:the |your )?(?:draft|video|first cut|cut|clip|content)|(?:needs?|requires?) (?:a |some |another )?(?:re-?shoot|revision|re-?edit|round of (?:edits|revisions))|before (?:we can |it can )?(?:approve|sign off|go live)[^.!?\n]{0,60}(?:change|fix|remove|add|update)|please (?:re-?shoot|re-?film|re-?edit|re-?record|revise|redo))/],
  ['content_approved', /\b(?:(?:draft|video|videos|content|cut|clip|edit|it|they|both|everything|this|that)\s(?:is|are|looks?|was)\s(?:\w+\s){0,2}?(?:approved|good to (?:go|post)|cleared|signed off|perfect[^.]{0,20}(?:post|go live)|ready to (?:post|go live|publish))|(?:approved|we approve|i approve|green ?light(?:ed)?|sign(?:ed)? off)\s(?:\w+\s){0,4}?(?:draft|video|videos|content|cut|post|posting|go live|to post|for posting)|(?:go ahead|feel free|you(?:'re| are) (?:good|clear|free|cleared)|good|ok(?:ay)?|clear) (?:and |to )(?:post|publish|go live|share it)|no (?:changes|edits|notes|revisions)(?: needed| required| from (?:us|our side|me))?[^.!?\n]{0,30}(?:post|go live|publish|approved|love)|approved (?:as is|with no changes|✅|!))/],
  ['change_terms', /\b(?:(?:need|needs|want|like|have|had|going|forced|hoping|looking|able) to (?:\w+ ){0,2}?(?:change|adjust|revise|amend|update|reduce|lower|cut|drop|increase|add|extend|shorten|renegotiate|revisit|scale (?:back|down)|trim|push|move|swap|remove)\s(?:\w+\s){0,6}?(?:fee|rate|price|budget|payment|terms|scope|deliverables?|videos?|number of|usage|exclusivity|spark|whitelist\w*|rights|commission|deal|agreement|upfront|net|deadline|timeline|\$)|(?:change|adjust|revise|amend|update|reduce|lower|cut|increase|extend|shorten|renegotiate|revisit) (?:the |our |to the )?(?:agreed |original |signed )?(?:fee|rate|price|budget|terms|scope|deliverables?|deal|agreement|usage|exclusivity|payment terms|commission)|instead of (?:the )?(?:agreed|original|\d+|\$|two|three|four|five)|(?:budget|scope|plans?|priorities|situation|campaign) (?:has |have |got |was |were |been )?(?:changed|cut|reduced|slashed|shifted|updated|revised)|(?:can|could|would) (?:we|you) (?:still )?(?:do|make it|add|drop|go (?:down|up)|switch|change|reduce|lower|extend|throw in|include)[^.!?\n]{0,50}(?:instead|rather|on top|as well|for (?:the same|free|no extra)|at no (?:extra|additional))|slight change|small change to (?:the|our)|one (?:change|tweak|adjustment) (?:to|on) (?:the|our) (?:terms|deal|agreement|scope)|add(?:ing)? (?:another|an additional|one more|an extra|\d+ more|two more) (?:video|videos|live|post|month|week)|only (?:need|want|do|able to do|able to pay) (?:\d+|one|two|three|\$))/],
  ['cancel', /\b(?:deal(?:'s| is) off\b|(?:we're|we are|i'm|i am) out\b(?! of (?:office|town|stock|the office))|(?:must|have to|has to|need to|will|are|is) withdraw(?:ing)? from (?:the|this|our) (?:agreement|deal|campaign|contract|partnership)|(?:devons|dois|allons|faut) annuler|(?:tenemos|debemos|vamos a|hay) que cancelar|(?:temos|precisamos|vamos) (?:de |que )?cancelar|(?:m[uü]ssen|m[oö]chten) (?:\w+ ){0,5}(?:absagen|stornieren|k[uü]ndigen)|dobbiamo (?:annullare|cancellare)|(?:need|have|had|decided|going|forced|chosen|choosing|want|wish) to (?:\w+ ){0,2}?(?:cancel|call (?:it|this|the deal|the campaign|things) off|pull (?:out|the plug|back)|withdraw|back out|scrap|terminate|pause (?:this|the|things|our)|put (?:this|it|things|the (?:campaign|deal|collab)) on (?:hold|ice|pause)|postpone|shelve|step (?:back|away)|walk away|pass)|(?:we're|we are|i'm|i am|it's|is|been|are|being|got)\s(?:\w+\s){0,2}?(?:cancel(?:l)?ing|cancel(?:l)?ed|pulling (?:out|the plug)|backing out|scrapping|withdrawing|terminating|pausing|on hold|postponed|shelved|called off|put on (?:hold|ice)|no longer (?:going|moving|able|proceeding|happening))|(?:campaign|project|deal|launch|collab(?:oration)?|partnership|budget)\s(?:\w+\s){0,2}?(?:has been|was|is|got|is being|has to be) (?:cancel(?:l)?ed|scrapped|pulled|killed|cut|shelved|postponed|paused|frozen|put on hold|called off|axed|terminated)|won't be (?:moving|going) (?:forward|ahead)|not (?:be )?(?:moving|going) (?:forward|ahead)|can(?:'t|not| no longer) (?:move|go) (?:forward|ahead)|no longer (?:able to |want to |plan(?:ning)? to |going to )?(?:proceed|move forward|go ahead|continue|work together|need)|(?:different|another) direction|part ways|have to (?:pass|decline|let this (?:one )?go)|going to (?:have to )?pass|we(?:'ll| will) (?:have to )?pass|withdraw(?:ing)? (?:our|the|my) offer|rescind)/],
  ['chase', /\b(?:any (?:update|updates|news|word|thoughts|progress|movement|luck)|just (?:checking in|following up|circling back|bumping|wanted to (?:follow up|check in|bump|circle back|see (?:if|where|how|whether)))|following up (?:on|here|again|to see)|follow(?:ing)?[- ]up|checking in (?:on|here|again|to see)|circling back|bump(?:ing)? this|did you (?:get|see|receive|have a chance)|have(?:n't)? (?:you )?(?:had a chance|heard back|heard from)|haven't heard|still (?:interested|waiting to hear|keen|on for)|where (?:are we|do we stand|does this stand|is this at|are things)|when (?:can|will|should|do|might) (?:we|i)\s(?:\w+\s){0,3}?(?:expect|see|get|have|hear|receive)|when (?:can|will|should|do|might) you\s(?:\w+\s){0,3}?(?:post|send|share|go live|be live)|when (?:will|is|does|are) (?:the |it |this |that |they |your |our )?(?:\w+\s){0,3}?(?:go(?:ing)? live|be (?:posted|live|ready|up|done|sent|delivered)|post(?:ed|ing)?|ready|due|land|arrive|happen)|what(?:'s| is) the (?:status|eta|timeline|latest|hold[- ]?up)|status (?:update|check)|eta (?:on|for)|gentle (?:nudge|reminder)|friendly reminder|reminder that|second (?:email|follow)|third (?:email|follow)|radio silence|hello\?+)/],
  ['unsubscribe', /\b(?:no (?:more|further) (?:e-?mails?|messages?|contact|outreach|correspondence)\b|(?:stop|quit) spamming|cease (?:all |any )?(?:further )?(?:correspondence|contact|communication)|(?:do not|don't) contact (?:me|us) (?:further|again)|keine weiteren (?:e-?mails|nachrichten)|ne (?:nous|me) contactez plus|no (?:nos|me) (?:escriba|contacte)n? m[aá]s|n[aã]o (?:nos|me) contacte(?:m)? mais|non (?:ci|mi) contatt\w+ pi[uù]|(?:please |kindly )?(?:stop|quit|cease) (?:emailing|contacting|messaging|writing|reaching out|sending)|take (?:me|us|this address) off (?:your|this|the|all) (?:e-?mails?|lists?|mailing|outreach|distribution)|(?:do not|don't|stop|never) e-?mail(?:ing)? (?:this|that|my|our) (?:address|inbox|account)|remove (?:me|us|this address|my (?:e-?mail|address))\b|(?:do not|don't|never) (?:contact|email|message|write to) (?:me|us)(?: again| anymore| any more)?|remove (?:me|us|this (?:email|address)) from (?:your|this|the) (?:list|mailing|database|contacts|outreach)|take (?:me|us) off (?:your|this|the) (?:list|mailing)|unsubscribe me|not interested[.,!]? (?:please )?(?:stop|do not|don't|remove)|lose (?:my|this) (?:email|number|address)|leave (?:me|us) alone)/],
  ['hostile', /\b(?:scam(?:mer|mers)?\b(?![- ]?(?:proof|free))|fraud(?:ster)?s?\b|rip[- ]?off|con ?artist|you people|ridiculous|insult(?:ing)?|joke of|what a joke|are you (?:kidding|serious|insane|nuts|high)|delusional|greedy|pathetic|clown|idiot|stupid|moron|trash|garbage|screw you|f\*+k|f[*u]ck|bullsh\w+|b\.s\.|wtf|go to hell|shame on you|report (?:you|this) to|my (?:lawyer|attorney)|legal action|sue (?:you|her|him)|lawsuit|expose (?:you|her)|blast (?:you|her) (?:on|all over)|leave (?:a |you a )?(?:bad|negative|1[- ]star) review|waste of (?:my|our) time|laughable|nobody (?:pays|charges) that|who do you think you are|unprofessional|disgust(?:ed|ing))/],
  ['handoff', /\b(?:(?:i(?:'m| am)|i've|i have) (?:cc(?:'| e)?(?:d|ing)|copy(?:ing)?|copied|loop(?:ing|ed)(?: in)?|adding|added|including|introduc(?:ing|e)|connect(?:ing|ed)) (?!you\b)[^.!?\n]{2,50}|(?:cc(?:'| e)?(?:d|ing)|looping in|loop in|adding|copying|introducing|meet) (?!you\b|me\b|us\b)(?:my |our )?(?:colleague|manager|boss|coordinator|team ?mate|associate|director|\w+ (?:from|on|in) (?:our|the|legal|finance|ops))|(?:will|who(?:'ll| will)|to) (?:be )?(?:tak(?:e|ing) (?:over|it|this|things) from here|take it from here|handl(?:e|ing) (?:this|it|things|the rest|logistics|the contract|contracts|next steps)|be your (?:main |primary |new )?(?:point of )?contact|run point|own this|pick (?:this|it) up|manage (?:this|the))|(?:wrong (?:person|contact|department|inbox)|not the right (?:person|contact)|no longer (?:with|at|work(?:ing)? (?:at|for|with))|(?:i(?:'m| am)|i've) (?:left|leaving|moved on from|moving on from)|my last day|i don't handle|doesn't handle|please (?:contact|reach out to|email|direct (?:this|all|future)|work with) (?!me\b|us\b)[^.!?\n]{0,30}(?:instead|going forward|from (?:now|here)|for (?:this|contracts|payment|logistics|shipping|next steps|all)))|(?:reach out to|contact|email) [^.!?\n]{2,30} (?:instead|going forward|directly) )/i]
]

/** Wider, plainer patterns added after scoring the first set against the development corpus. */
const MORE: Rule[] = [
  // "let's cancel the whole thing", "please cancel the campaign", "we'd like to call it off": the deal itself is named, or nothing is
  ['cancel', /\b(?:let'?s|let us|please|pls|kindly|we(?:'d| would) (?:like|prefer|rather)(?: to)?|we(?:'ll| will)(?: have to| need to)?|we(?:'re| are) going to|i(?:'d| would) like to|can we|could we|time to) (?:just |simply |go ahead and )?(?:cancel|call off|scrap|terminate)(?: (?:everything|(?:the|this|our) (?:whole |entire )?(?:thing|deal|campaign|collab\w*|partnership|agreement|contract|project|booking|order|arrangement)))(?: (?:altogether|entirely|completely))?\s*(?:[.!,;\n]|$)|\b(?:let'?s|let us|we(?:'d| would) like to|we(?:'ll| will)(?: have to)?|time to) call (?:it|this|the (?:whole )?(?:thing|deal|campaign)) off\b/i],
  ['stall', /(?:\b(?:(?:let me|i'll|we'll|i need to|we need to) (?:check|confirm|discuss|talk|speak|sync) with\b|run (?:it|this) (?:past|by)\b|no decision yet|bear with (?:me|us)|i'll follow up once|will follow up once|intern abstimmen|melden uns|(?:will|i'll|we'll) ping (?:u|you)|no news yet|can'?t commit (?:anything|to anything)?\s?right now|reach back out|let me think|think (?:about it|it over)|talk to (?:the|my) team|will be in touch|(?:is|are) processing (?:this|it|the)|nothing for you to do|will (?:confirm|let you know|update you) (?:tomorrow|later|next|by|on|once|when|if)|(?:is|are) reviewing|haven'?t finished|send (?:them|it|notes|those) (?:tomorrow|later|next week)|once legal approves|sleep on it|need (?:a few|some|more) (?:days|time)|nous revenons vers vous|volvemos a escribir)\b|ご連絡いたします)/i],
  ['call_request', /\b(?:\d+[- ]?min(?:ute)?s? call|quick call|a call (?:tomorrow|this week|next week|on|at)|(?:schedule|set up|book) a (?:short |quick |brief )?(?:sync|catch[- ]?up)|kurzes telefonat|telefonat am|pour un appel|un appel de|una llamada|hop on a|jump on a)\b/i],
  ['handoff', /\b(?:(?:i am|i'm|i will be|i'll be) taking over\b|takes over (?:this|the|my) (?:file|thread|account|campaign|project|deal|matter)|(?:address|send|direct) (?:all |any )?(?:further )?correspondence to (?:him|her|them|[A-Z])|taking over (?:from|for) [A-Z]|send everything to me\b|introducing [A-Z]|who is taking over|taking over (?:this|the) (?:campaign|account|project|deal)|no longer (?:handling|managing|with|working on|looking after|running|leading|overseeing|in charge of|on (?:this|the) )|(?:she|he|they)(?:'s| is|'re| are)? taking over|(?:talk|speak|reach out|write) to my colleague|pick (?:it|this) up from here|moved to a new (?:role|team)|moving to a new (?:role|team)|send everything [^.\n]{0,60}\bto [A-Z]|(?:be|am) your (?:new )?point of contact|not the right person|please reach out to [A-Z])/],
  ['contract_sent', /\b(?:(?:contract|agreement) (?:is )?(?:attached|ready)(?! for your review)|find the (?:contract|agreement) attached|(?:contract|agreement)(?: template)? \(attached(?: again)?\)|\b(?:i|we) attach(?:ed)? (?:our|the|a|an) (?:\w+ ){0,3}(?:contract|agreement)\b|attached is (?:our|the) (?:\w+ ){0,3}(?:contract|agreement)\b|(?:contract|agreement|template) \([^)\n]{0,140}\) (?:is |has been )?attached|link to sign|sign and return|review, sign|e-?sign(?:ature)? request|for e-?signature|sending the agreement over|(?:contract|agreement) is in the (?:shared folder|attached)|enviado el contrato|vertrag (?:anbei|im anhang)|contrat (?:ci-joint|en pi[eè]ce jointe))\b/i, NOT_YET],
  ['payment_sent', /\b(?:sent|paid|wired|transferred|released) (?:you |over |out )?(?:the |an? |our )?(?:other |remaining |rest of the |last |final |first |second )?(?:\$\s?\d[\d,.]*(?! worth| of product)|\d{2,5}\b(?=[^.\n]{0,30}(?:paypal|venmo|zelle|wire|\bach\b|bank|transfer|just now|today|yesterday|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|total paid)))|\bpaid (?:the )?(?:half|rest|remainder)\b/i, NOT_YET],
  ['revision_request', /\b(?:we|i|the (?:team|client|founder)) (?:have|has|had|do have|need|would like) (?:one|a|1|two|2|some|a few|a couple of|just a few|only a few) (?:more |small |minor |quick )?(?:rounds? of )?(?:changes|revisions?|edits|tweaks|notes|comments|amends|corrections)\b(?! (?:included|in the (?:fee|rate|price|agreement)))/i],
  ['payment_sent', /(?:^|[.!\n]\s*)(?:all |now |just |invoice |it's |its |that's )?paid\b(?=\s*(?:[.!,]|\u{1F44D}|\u2705|$|today\b|yesterday\b|just now\b|this (?:morning|afternoon)\b|btw\b))/iu, NOT_YET],
  ['revision_request', /\b(?:hook|intro|opening|ending|outro|caption|audio|voice ?over|music|pacing|lighting|thumbnail|first (?:few )?seconds?|cta) (?:is|was|feels|seems|looks|sounds|needs|falls) (?:\w+ ){0,2}?(?:weak|off|flat|slow|too (?:long|short|quiet|loud|dark|fast|slow|busy)|wrong|missing|boring|not (?:working|right|great|there|strong)|work|a (?:change|fix|tweak))|\b(?:video|clip|draft|cut) ?\d?:? needs? (?:a |one |another |some )?(?:change|fix|edit|tweak|correction)|\bopen (?:on|with) the \w+,? (?:not|instead)/i],
  ['content_approved', /\b(?:both|all|the) (?:\w+ )?(?:reels?|videos?|clips?|posts?|tiktoks?) (?:are|is|were|have been|has been) (?:now |all |both |already )?(?:fully |formally )?approved\b|\b(?:reels?|videos?|clips?|posts?|tiktoks?) (?:\d )?(?:went |have gone |has gone |are (?:now |already |both |all )?|is (?:now |already )?)live\b(?! (?:by|before|on or before))|\b(?:maya|she) may post\b|\bapproved,? (?:both|all) (?:\w+ )?(?:videos?|vids?|reels?|clips?) (?:are |r )?(?:now )?good to go\b|\b(?:both|all) (?:\w+ )?(?:videos?|vids?|reels?|clips?) (?:are |r )?(?:now )?(?:good to go|up)\b(?! (?:by|before|for))/i, NOT_YET],
  ['brief_sent', /^\s*(?:\d[.)]\s*)?brief\s*(?:\((?:short|full|summary)[^)\n]{0,20}\)|[-\u2013:]\s*(?:attached|below|here|as follows|pasted))/im],
  ['content_approved', /\b(?:videos?|clips?|drafts?|cuts?) ?\d?(?: (?:and|&) \d)?(?: v\d)?(?: \([^)\n]{0,40}\)| with [^.:!?\n]{3,40})?\s*[:\u2013-]\s*approved\b/i],
  ['content_approved', /\b(?:videos?|vids?|clips?|drafts?|cuts?|reels?) ?(?:#|no\.? ?|number )?\d(?: (?:and|&) \d)? (?:is|are|was|were) (?:\w+ ){0,2}?approved\b(?! (?:once|after|when|if|provided|as long))|\b(?:both|all) (?:the |of the )?(?:\w+ )?(?:videos?|vids?|clips?|reels?) can (?:be posted|go live|go up|be published)\b/i, NOT_YET],
  ['content_approved', /\b(?:videos?|vids?|clips?|drafts?|cuts?|reels?) ?#?\d (?:looks?|is|was) (?:really |so |just )?(?:great|good|perfect|fab\w*|amazing|lovely|spot on)[,.!]*\s+(?:and |so )?(?:it(?:'s| is) |that one(?:'s| is) )?approved\b/i, NOT_YET],
  ['payment_sent', /\b(?:released|made|sent|issued|processed|remitted|initiated|paid|wired|transferred) (?:you )?(?:a |an |the |another |our )?(?:first |second |third |fourth |further |final |last |partial |additional )?(?:payment|instal+ment|transfer|wire) of \$\s?\d|\b(?:wired|paid|sent|transferred) (?:you )?(?:the |a |our )?\$?\d{2,6}(?:[.,]\d+)? (?:deposit|balance|upfront|advance)\b|\b(?:paid|wired|transferred) (?:the |a |another |an additional )?(?:last |final |remaining |further )?\$\s?\d/i, NOT_YET],
  ['payment_sent', /\b(?:deposit|payment|balance|remainder|rest|second half|first half|instal+ment) of \$\s?[\d,.]+ (?:was|has been|is now|got) (?:\w+ )?(?:paid|sent|wired|settled|transferred|released|processed)\b/i, NOT_YET],
  ['payment_sent', /\b(?:deposit|payment|balance|transfer|funds|remaining|rest|final|last)\b(?: of \$?\s?[\d,.]+| (?:usd |eur )?\$?\s?[\d,.]+)?\s(?:\w+\s){0,2}?(?:went out|has gone out|have gone out|has been released|was released|has cleared|has left)\b/i, NOT_YET],
  ['payment_sent', /\b(?:final|remaining|second|last|first|upfront|other) (?:usd |eur |\$)?\s?[\d,.]+ (?:\w+ )?(?:was|has been|were|is|got) (?:\w+ )?(?:paid|sent|wired|transferred|remitted)\b/i, NOT_YET],
  ['content_approved', /(?<!\b(?:once|after|when|if|until|unless|are|were|is) )\ball (?:three|four|five|six|\d|of them|of the (?:videos?|drafts?|cuts?)) (?:(?:are|is|have been|were) )?(?:now |finally )?approved\b(?!\s*\?)/i],
  ['payment_sent', /\b(?:sent|paid|wired|transferred) (?:you |over |u )?(?:the |what'?s )(?:rest|remainder|balance) (?:of (?:the|your) (?:money|payment|fee|invoice|amount|total)|left)\b/i, NOT_YET],
  ['brief_sent', /\b(?:things|points|bits|details) (?:i|we)(?:'?d| would) (?:love|like|want) (?:you|u) to (?:mention|say|cover|include|hit|talk about)\b[^?\n]{0,10}:/i],
  ['payment_sent', /\b(?:sent|paid|wired|zelled|venmoed|transferred) (?:you |over |u )?the (?:other|second|last|remaining) (?:half|part|bit|payment|instal+ment|\d+ ?%)|\bpaid (?:you |u )?(?:the|what'?s) (?:rest|remainder|remaining|left)\b|\b(?:remainder|rest|balance|second half|final payment|money|funds|payment)\b (?:has |have )?(?:now )?left (?:our|the|my) (?:account|bank)\b/i, NOT_YET],
  ['contract_signed', /\bsigned it\b(?! yet)[^.?!\n]{0,25}\b(?:n|and|&|then) (?:sent|mailed|emailed|returned) (?:it )?back\b|\bsigned it on my (?:phone|laptop|ipad|tablet)\b/i, NOT_YET],
  ['revision_request', /\b(?:drafts?|vid|video|cut|edit|first one|second one)\b[^\n]{0,120}\b(?:can|could) (?:it|she|maya) (?:be|make it|get) (?:a bit |a little |a touch )?(?:more|less|shorter|punchier|faster|brighter|louder|quieter)\b|\b(?:beginning|intro|opening|start|ending) (?:kinda |really )?(?:drags|is too slow|is too long|feels slow)\b/i],
  // "Deposit sent today, ref KL-8841." as one line of a longer message
  ['payment_sent', /(?:^|[.!\n]\s*)(?:the |our |your |fyi,? |btw,? )?(?:deposit|payment|balance|upfront payment|first half|second half|wire|transfer|funds)(?: of \$?[\d,.]+)? (?:sent|paid|wired|transferred|released|processed|made)\b(?=\s*(?:[.!]|$|,? ?(?:today|yesterday|just now|this (?:morning|afternoon)|on (?:mon|tues|wednes|thurs|fri)day|ref\b|reference\b|confirmation\b)))/im, NOT_YET],
  ['payment_sent', /\bmade (?:today )?(?:the |a |our )?(?:bank |wire |swift )?(?:transfer|payment)\b|\b(?:transfer|payment) of the (?:advance|deposit|balance|rest|remaining)\b/i, NOT_YET],
  ['contract_signed', /(?:^|[.!\n]\s*)signed\b(?! (?:up|off|in)\b)(?=\s*(?:[.!,]|\u{1F44D}|\u2705|$|and\b|btw\b))/iu, NOT_YET],
  ['contract_signed', /(?:^|[.!\n]\s*)(?:the )?(?:contract|agreement|paperwork)(?: is| now| all)? signed\b(?=\s*(?:[.!,]|$|and\b|on our\b|from our\b))/i, NOT_YET],
  ['product_shipped', /\b(?:it'?s|it is|it was|it got|parcel|package|box|order) (?:been |now )?picked up (?:now|today|this morning|yesterday|by (?:ups|dhl|fedex|usps|the courier))|\bsame tracking (?:number|no\b|#)/i, NOT_YET],
  ['product_shipped', /\bsent (?:it|them)\b[^.\n]{0,12}\u{1F4E6}/iu],
  // "sent the candles!!", "shipped your serum today": the product named by what it is
  ['product_shipped', /(?:^|[.!?\n]\s*)(?:(?:we|i)(?:'ve| have)? )?(?:just )?(?:sent|shipped|mailed|posted) (?:out )?(?:the|your|ur|u the|you the|some|\d+) (?![^.!?\n]{0,30}\b(?:contracts?|agreements?|briefs?|payments?|deposit|invoices?|e-?mails?|details|info\w*|money|funds|po|paperwork|drafts?|feedback|notes|docs?|documents?|links?|forms?|w-?9|balance|wire|transfer|half|rest|remaining|upfront|team|client|signed|updated|revised|video\w*|vids?|files?|pdf|message|reply|answers?|questions?|numbers?|dates?|terms|offer|proposal|quote|list|photos?|pics?|images?|script|copy|talking|key|assets?|logo|guidelines?|content|wrong|request|reminder|dm|text|fee|address|tracking|codes?|names?|sizes?|colou?rs?|specs?|instructions?|materials?|same|other|following|above|below|\$)\b)[a-z]{3,}(?: [a-z]{3,})?\s*(?:[.!,]|$|today\b|yesterday\b|this morning\b|just now\b|via\b|with (?:ups|usps|fedex|dhl)\b|to (?:you|u|your|ur)\b)/i, NOT_YET],
  ['payment_sent', /\b(?:(?:wired|paid|released|sent|transferred) (?:you )?(?:the |our |your )?(?:first |final |remaining |outstanding |upfront |full )?(?:\d+ ?(?:%|percent) )?(?:upfront )?(?:deposit|balance|invoice|payment|first half|second half|half|fee)|payment sent\b|(?:sent|paid|wired|transferred) (?:you )?(?:the )?(?:first |remaining |other |last |final )?\d+ ?(?:%|percent)|(?:has|have) (?:now |all |also )?been paid|is (?:now )?paid\b|payment of [^.\n]{0,40}\b(?:went out|was sent|has (?:also )?been sent|is on its way)|balance paid|invoice paid|payment [^.\n]{0,30}has (?:also )?been sent|pagamento foi feito|pago (?:fue )?realizado|paiement (?:a [ée]t[ée] )?effectu[ée]|zahlung (?:ist )?(?:raus|erfolgt))\b/i, NOT_YET],
  ['brief_sent', /\b(?:brief time\b|here is (?:the|our) brief|call it the brief\b|(?:this|that|below) is (?:the|our) brief\b|(?:the|our) (?:creative |content )?brief (?:from \w+ )?is attached|attached is (?:the|our) (?:creative |content )?brief|brief attached\b|(?:the|our) (?:creative )?brief (?:for|is) (?:maya|the|below|as follows)|key things:|(?:please find|find) (?:the|our) (?:creative )?brief below|creative brief\b[^\n]{0,80}key points|talking points (?:for|i promised|below)|brief below|key points:)/i],
  ['revision_request', /\b(?:(?:one|a|another|just one|only one) (?:small |minor |quick |tiny |little |last )?(?:change|tweak|edit|revision|adjustment|fix|thing|request|note)\b(?! (?:to|on|in) (?:the|our) (?:terms|deal|agreement|contract|scope|fee|payment))|(?:only |just )?(?:a few |some )?small things?:|(?:could|can|would) (?:you|she|maya|we) (?:please )?(?:redo|re-?do|trim|show|move|make|have|get)\s(?:\w+\s){0,8}?(?:intro|video|clip|logo|bottle|product|tin|code|music|caption|start|end|frame|screen|camera)|re-?shoot|re-?record|re-?shot|can (?:she|you|maya) (?:just |please |also )?(?:add|put|include|say|mention)\b|(?:that'?s|that is) the only (?:change|edit|fix)|still needs the (?:change|edit|fix)|can (?:we|you) trim|please (?:remove|add|change|fix|avoid|cut)\b|can you (?:fix|edit|change|re-?do)|needs to come out|two requests|feedback from our team|edit the caption)\b/i],
  ['content_approved', /(?:\bapproves? (?:the |this |both |all |your )?(?:final |revised |new )?(?:video|videos|content|cut|draft|edit)\b|approved for posting|(?:video|cut|content|draft) is approved|go ahead and post|(?:she|maya|you) can post(?: it)?\b(?!\s*(?:\?|once|after|when|if))|\b(?:we|i|the team|our team|the founder|both of us) (?:all |both |now |have |has |happily )?approved? (?:it|this|them|both|the (?:final|revised|new|second|first|video|videos|cut|draft|content)|all)\b|\b(?:is|are) approved (?:for posting|to post|by us|from our side|on our end)|\bapproved,? (?:go ahead|please post|post it|you can post)|\bapproved by us\b|\bcontent approved\b|no (?:more|further) changes (?:needed|required)|\bapproved!|(?:^|[.!\n]\s*)(?:all |both |everything )?approved\s*[.!]|\b(?:both|all|all three|all 3|the) (?:videos?|vids?|clips?|drafts?|cuts?) (?:are |is )?(?:both |all )?approved\b|\b(?:perfect|great|awesome|amazing|lovely|brilliant|fantastic|love it|love them|looks? (?:good|great|perfect))[,!.]? (?:all |both |it'?s |that'?s |they'?re )?approved\b(?! (?:budget|by (?:finance|legal|procurement)))|\bpost away\b|\bapproved from my side|\bcontent is approved|nous l'approuvons|\bsigned off on the (?:cut|video|draft)|\bfreigegeben\b|\baprobado\b)/i],
  ['change_terms', /\b(?:from (?:\$\s?[\d,]+|net ?\d+|\d+ videos?|\d+ ?%|\w+ \d{1,2})\b[^.\n]{0,12} to (?:\$\s?[\d,]+|net ?\d+|\d+\b|\w+ \d{1,2})|needs? to be net ?\d+|reducing the (?:commission|fee|rate)|(?:we'd|we would) (?:also )?like to (?:also )?have rights|push the (?:posting|post|go-?live) date|not what we agreed)/i],
  ['chase', /\b(?:check(?:ing)? in on the status|status of the (?:video|draft|content)|send an eta|when can we expect|what'?s going on\?|when (?:will )?the video (?:will )?go(?:es)? live|update us on|bumping this|late again|was supposed to be (?:live|up|posted))/i],
  ['product_shipped', /\b(?:(?:went|goes|going|gone) out (?:today|yesterday|this (?:morning|afternoon|week)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|via|with|by)\b|dropped (?:it|them|the (?:box|package|parcel))? ?(?:off )?at the (?:post office|ups|fedex|courier|dhl)|(?:shipped|dispatched|posted|mailed) (?:it |them |the [\w -]{2,30} )?(?:today|yesterday|this morning|via|with|by (?:dhl|ups|fedex|usps|courier|post|royal mail))|tracking (?:number|no\.?|#|code|id) (?=[A-Z0-9][A-Z0-9 -]{6,})|wurde (?:heute |gestern )?(?:verschickt|versendet)|a [ée]t[ée] exp[ée]di[ée]|ha sido enviado|foi enviado|product delivered)\b/i],
  ['contract_signed', /\b(?:(?:^|[.!\n]\s*)signed (?:it|them|the (?:contract|agreement|paperwork))\b(?! (?:yet|\?))|(?:has|have) (?:today |now |just |this morning |already )?signed the (?:[A-Z][\w&'-]* ){0,6}(?:Agreement|Contract|agreement|contract)\b|(?:just |now |already |have |has |and )signed (?:it|them|the (?:contract|agreement|paperwork))\b|signed (?:it |them |the (?:contract|agreement|paperwork) )?(?:just now|today|this morning|yesterday|by e-?sign|via (?:the |your )?(?:e-?sign\w*|docusign|link)|through the link|and sent (?:it |them )?back)|signature is done|signed contract (?:went|is|has been|was) (?:back|sent|returned)|contract signed by both|our side is signed|signed too|firmado|unterschrieben)\b/i, NOT_YET],
  // indirect, everyday phrasings found by reading mail the first rules had not seen
  ['payment_sent', /\b(?:hit send on the (?:transfer|payment|wire)|(?:fee|payment|deposit|balance|invoice|funds|kill fee)(?: of \$?[\d,.]+k?)? (?:was|were|has been|have been|got) (?:released|transferred|wired|remitted|pushed through|paid out|settled)|(?:finance|accounts|ap|accounting) (?:has |have |just )?(?:released|pushed|sent|processed|pushed through) (?:the |your |maya's )?(?:wire|payment|transfer|funds|fee|deposit))\b/],
  ['product_shipped', /\b(?:(?:order|parcel|package|box|kit|unit|sample|samples|product)(?: #?[\w-]+)? (?:has |have |just )?shipped\b|left (?:our|the) (?:warehouse|office|facility|depot)|(?:is|are|it's|'s) on the (?:truck|van|way to (?:you|maya|her))|(?:sent|shipped|posted|dispatched) (?:the |a |your |maya's )?[\w -]{2,30}? out (?:yesterday|today|this (?:morning|week)|last week|on \w+day|over a week ago|a (?:few days|week) ago)|it left (?:yesterday|today|this morning|on \w+day)|(?:courier|ups|fedex|dhl|usps|royal mail|dpd) (?:has |have )?(?:picked (?:it|them) up|collected (?:it|them)))\b/, /\b(?:not|n't|hasn't|haven't|once|when|after|will|if|before)\b[^.!?\n]{0,40}$/],
  ['product_shipped', /\b(?:parcel|package|box|order|shipment|product|samples?|kit) (?:has |have |just |already )?(?:went|gone) out\b(?! of (?:stock|date))/i, NOT_YET],
  ['contract_signed', /\b(?:signed (?:n|and|&) sealed|countersigned (?:and filed|this (?:morning|am|afternoon)|today|yesterday|it)\b|(?:^|[.!\n]\s*)countersigned\b(?! copy)|put (?:her|his|their|my) signature on (?:the|it)|added my (?:e-?)?signature|(?:that's|that is) the agreement complete from)\b/i],
  ['brief_sent', /\b(?:brief(?:'s| is) in (?:the|our|your) (?:google )?(?:drive|dropbox|folder|inbox|shared)|(?:emailed|sent|shared|dropped|uploaded|popped) (?:you )?(?:the |our |a )?(?:campaign |creative )?(?:brief|guidelines)(?: and [\w ]{2,30})? (?:over|to you|with you|into|in |on |via|across|separately)|(?:campaign |creative )?brief was sent\b|find (?:the|our) brief (?:at|via|in|on) (?:the |this )?(?:link|url)|shared the brief with you)\b/, /\b(?:not|n't|once|when|will|if|before|haven't)\b[^.!?\n]{0,40}$/],
  ['contract_sent', /\b(?:contract(?:'s| is) in your inbox|(?:agreement|contract) (?:as|is) a google doc|shared the (?:agreement|contract) (?:as|with|via|on)|(?:agreement|contract) (?:has |is )?(?:gone|went) out (?:through|via|on) (?:hello ?sign|docusign|pandadoc|adobe sign|dropbox sign))\b/],
  ['content_approved', /\b(?:(?:v\d|video \d|the (?:draft|cut|video|edit)) is spot on\b[^.!?\n]{0,80}(?:[.!]\s*)?(?:happy|fine|ok(?:ay)?) for it to go (?:up|live|out)|happy for (?:it|them|this) to go (?:up|live|out)|good to go from (?:our|my) (?:side|end)\b[^.!?\n]{0,20}[.!]\s*(?:the )?(?:draft|video|cut)|don't change a thing|(?:cleared|clear|free|good) to (?:publish|post)|post away|(?:is|are) a yes from (?:everyone|the team|us|all of us))\b/],
  ['chase', /\b(?:(?:third|second|2nd|3rd) (?:time|ping|email|nudge|attempt)|pinging (?:you )?again|emailed (?:you )?(?:twice|three times|\w+ times)(?: now)? (?:with|and) (?:no|not a|heard no)|where(?:'s| is) the (?:revised|new|updated|final) (?:cut|draft|video|version)|sigo esperando|haven't had a reply|still waiting(?: on| for)? (?:your|a|an|the) (?:reply|answer|response))\b/],
  ['stall', /\b(?:give me (?:till|until) (?:the |next |end of )?\w+|(?:need|have) to get (?:\w+ ){0,3}(?:ok'?d|okayed|approved|signed off) by|(?:sitting|stuck|waiting) in (?:our |the )?(?:\w+ ){0,2}(?:approval )?queue|logged with our (?:vendor|procurement|review) (?:committee|team|board)|no action is required (?:from|on) your (?:side|end)|will circle back|i'll shout (?:the moment|when|once)|don't want to commit (?:from|until|before|yet))\b/],
  ['change_terms', /(?:^|[.!?\n]\s*)(?:please |pls |kindly |can you |could you |also |and )*add (?:\w+ ){0,4}?(?:usage|whitelist\w*|spark|exclusivity|rights)\b/i],
  ['change_terms', /\b(?:new deal:|(?:wants?|wanting|needs?|have|has|going|like|decided) to renegotiate|renegotiat\w+ (?:the |our |this )?(?:fee|rate|price|deal|terms|contract|agreement)|(?:\$\s?[\d,]+|\d{3,5})\b[^.!?\n]{0,30}\bor we (?:walk|are out|'re out|cancel|pull out|go elsewhere)|i know we (?:agreed|shook on|said|settled on)\b[^.!?\n]{0,60}\bbut\b|the most i can get approved is|(?:cut|reduced|trimmed) the (?:scope|budget|fee) (?:we agreed|from)|need to (?:change|revisit|reopen|push) (?:both|the (?:agreed )?(?:fee|dates?|terms|posting date|scope))|push (?:it|the (?:post|posting|go-?live)(?: date)?) to (?:the )?\d)\b/],
  ['handoff', /\b(?:i(?:'m| am)|i(?:'ll| will) be|here|[A-Z][a-z]+ here,?) (?:covering|filling in|stepping in|standing in|subbing|looking after (?:this|things))(?: for [A-Z][a-z]+| while [A-Z][a-z]+ is (?:out|away|off|on (?:leave|holiday|vacation|pto)))\b/],
  ['handoff', /\b(?:handing (?:this|the) (?:account|project|campaign|thread|relationship) (?:over )?to|will be your (?:day-to-day |main |new )?contact|stepping away from (?:the|this) (?:project|campaign|account))\b/, /\b(?:not|n't|still your)\b[^.!?\n]{0,40}$/],
  ['hostile', /\b(?:talentless|parasite|grifter|clowns?|frauds\b|bury (?:you|her|him|maya) in legal|embarrassing\b[^.!?\n]{0,60}\bchild|spare me the|overrated)\b/],
  ['call_request', /\b(?:what'?s (?:ur|your) (?:number|phone)|rather (?:ring|call|phone) (?:u|you)|get on the phone|sentirci al telefono|(?:llamada|llamarte|llamarnos)|(?:un )?appel (?:t[eé]l[eé]phonique|demain|cette semaine)|telefonieren|can you do a call)\b/],
  ['revision_request', /\b(?:need(?:s)? that (?:scene|shot|part|bit|section) (?:redone|reshot|refilmed|recut)|redo the (?:whole )?(?:voice ?over|intro|ending|scene|video)|necesitamos (?:\w+ )?cambios|send (?:us )?(?:a|the) new (?:cut|version|edit)\b)/],
  ['attachment', /\b(?:in as an attachment|enclosed with this e-?mail|添付)\b/],
]

const NON_ENGLISH = /\b(?:hola|gracias|saludos|estimad[oa]s?|nos gustar[ií]a|colaboraci[oó]n|podr[ií]as?|quisi[eé]ramos|cu[aá]nto|por favor|muchas|buenos d[ií]as|bonjour|merci|cordialement|nous (?:aimerions|souhaitons|sommes)|pourriez|s'il vous pla[iî]t|votre|bien cordialement|guten (?:tag|morgen)|sehr geehrte|vielen dank|wir (?:w[uü]rden|m[oö]chten|sind|haben)|mit freundlichen|gr[uü][sß]en?|k[oö]nnten sie|zusammenarbeit|ol[aá]|obrigad[oa]|gostar[ií]amos|parceria|ciao|grazie|vorremmo|collaborazione|cordiali saluti|ich bin|und|der|die|das|nicht|para|una|con|pour|avec|dans|est|les|des|oi|foi|pelo|pela|n[aã]o|est[aá]|tudo|muito|nosso|nossa|abra[cç]os?|abs|hoje|amanh[aã]|voc[eê]s?|buongiorno|sarebbe|nostra|nostro|per|noi|che|della|delle|sono|saluti|presto|avremmo|bitte|sie|uns|keine|kein|haben|wir|mfg|vom|zum|f[uü]r|nous|mais|je|suis|devons|notre|bien|todo|perfecto|mil|est[aá]mos|hemos|nuestro|nuestra|gracias|bedankt|graag|wij|niet|een|het|voor|dziękuj[eę]|jest|nie|tack|och|inte|hej|vi)\b/gi

const ENGLISH = /\b(?:the|and|you|your|we|our|for|with|this|that|would|have|are|is|can|will|to|of|in|on|it|be|please|thanks)\b/gi

export function isNonEnglish(body: string): boolean {
  if (/[Ѐ-ӿ一-鿿぀-ヿ가-힯؀-ۿ]{4,}/.test(body)) return true
  const words = body.split(/\s+/).length
  if (words < 4) return false
  const foreign = body.match(NON_ENGLISH)?.length ?? 0
  const english = body.match(ENGLISH)?.length ?? 0
  return foreign >= 2 && foreign > english
}

const THANKS_ONLY = /^(?:\W|\b(?:hi|hey|hello|dear|there|team|good (?:morning|afternoon|evening)|morning|alex|maya|ok|okay|okey|k|great|perfect|awesome|amazing|wonderful|fantastic|lovely|brilliant|cool|nice|super|excellent|sweet|fab|fabulous|thanks?|thank you|thx|ty|cheers|much appreciated|appreciate(?:d)? (?:it|that|this|you|the (?:quick )?(?:reply|response|update|info))?|so much|a lot|a ton|a bunch|again|got it|noted|understood|received|sounds? (?:good|great|perfect)|will do|all good|no worries|no problem|talk soon|speak soon|chat soon|looking forward(?: to (?:it|this|working (?:together|with you)|the (?:video|videos|content|collab))?)?|have a (?:great|good|nice|lovely) (?:day|weekend|week|one|evening)|you too|very|really|that'?s|this is|is|it|for|the|and|so|we|i|are|am|excited|to|get|started|working|together|with|you|on|this|well|received|confirming receipt|confirmed|yes|yep|yup|sure|of course|absolutely|happy|glad|all|set|here|in|touch|best|kind|regards|warm|warmly|sincerely|stay)\b)*$/i

const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g
const LEGAL_SUFFIX = '(?:[Ss]p\\. z o\\.o\\.|Unipessoal,? Lda\\.?|Lda\\.?|Ltda\\.?|S\\.p\\.A\\.|SpA|S\\.?R\\.?L\\.?|Pte\\.? Ltd\\.?|Sdn\\.? Bhd\\.?|K\\.K\\.|OÜ|S\\.r\\.l\\.|s\\.r\\.o\\.|d\\.o\\.o\\.|SARL|S\\.A\\.S\\.|ApS|A\\/S|ASA|AS|AB|Oyj|Oy|N\\.V\\.|Kft\\.|LLC|L\\.L\\.C\\.|Inc\\.?|Incorporated|Corp\\.?|Corporation|Ltd\\.?|Limited|GmbH|LLP|L\\.P\\.|PLC|Pty\\.? Ltd\\.?|Co\\.|Co(?=,|$|\\n)|Company|S\\.A\\.|S\\.L\\.|SAS|B\\.V\\.|AG|PBC)'
const LEGAL_NAME = new RegExp(`((?:[A-Z0-9À-Ý][\\wÀ-ÿ&'.-]*,?\\s){1,6}${LEGAL_SUFFIX})(?![\\w])`)
const UP = 'A-ZÀ-ÝŁŚŻŹĆŃŠŽČŘĐŐŰĞİŞ'
const LET = 'a-zA-ZÀ-ÿĀ-ſ'
const NAME = `([${UP}][${LET}'-]+(?:[ \\t][${UP}][${LET}'.-]+){0,2})`
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const DATE = `(?:(?:${MONTH})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d{2})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH})(?:,?\\s+20\\d{2})?|\\d{1,2}\\/\\d{1,2}(?:\\/(?:20)?\\d{2})?)`

/** Finds `cue` in any letter case, then reads `value` (case-sensitive: names start with capitals) right after it. */
function afterCue(text: string, cue: RegExp, value: RegExp): string | null {
  for (const m of text.matchAll(new RegExp(cue.source, 'gi'))) {
    const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 160)
    const v = new RegExp(`^(?:[ \\t][a-z][a-z \\t]{0,28}(?=:))?[ \\t]*(?:is now|is|was|:|-|=|as|will be|would be)?[ \\t]*(?:"|')?${value.source}`).exec(rest)
    if (v) return v[1]!.replace(/\s+/g, ' ').trim()
  }
  return null
}

const LEGAL_VALUE = new RegExp(`((?:[A-Z0-9À-Ý][\\wÀ-ÿ&'.-]*,?[ \\t]|(?:\\b(?:and|of|the|y|et|und|de)|&)[ \\t]){1,7}?${LEGAL_SUFFIX}(?:,?[ \\t]${LEGAL_SUFFIX})*)(?![\\w])`)
const LEGAL_CUE = /(?:(?:^|\n|[.!;][ \t]+)[ \t]*(?:company|empresa|firma|entity)(?=[ \t]*:)|\bentity(?=:| is )|company on the (?:paperwork|contract|agreement)|contracting as|(?:contract|agreement) for(?= (?:The )?[A-Z])|company name for the (?:contract|agreement|paperwork|invoice)|for the invoice(?=:)|legal (?:entity name|entity|name|company name|business name)(?: for the (?:contract|agreement))?|entity name|registered (?:name|as)|company name|contracting (?:entity|party)|contract party|raz[oó]n social|(?:contract|agreement) (?:should be|is|will be) (?:with|under|made out to)|make (?:the|it) (?:contract|agreement)? ?out to|made out to|d\/b\/a|doing business as|our entity|must be signed by|(?:contract|agreement) (?:must|should|will|has to) be (?:signed|entered into) by|\bcompany is(?= (?:The )?[A-Z])|it'?s actually|(?:full|proper|correct|official) (?:company |legal )?name is)/
const SIGNER_CUE = /(?:route (?:it|the (?:contract|agreement)) to|signed on our (?:side|end|behalf) by|signing (?:on our (?:side|end|behalf)|for us) will be|the person signing(?: (?:on our (?:end|side)|for us))?(?: is| will be)?(?: me,| myself,)?|(?:the |our )?(?:authori[sz]ed )?(?:signer|signatory|signing party)(?:'s)?(?: full)?(?: name)?(?: (?:on our (?:end|side)))?(?: therefore)?(?: changes(?: too)?)?(?: is| will be)?(?: me,| myself,)?|signed by|will be signed by|send (?:it|the (?:contract|agreement)) to|(?:contract|agreement) (?:goes|should go|can go) to|address (?:it|the (?:contract|agreement)) to)/
const NAME_VALUE = new RegExp(`(?:(?:our|my|their|his|her) (?=(?!(?:Marketing|Managing|Creative|Brand|Finance|Legal|Head|Chief|General|Senior|Vice|Executive|Commercial|Sales|Operations|Partnerships?|Account|Regional|Global|Country|Group|Company|Art|Social|Digital|Content|Communications|Product|Business|Deputy|Assistant|Associate)\\b)[${UP}][${LET}'-]+ (?!(?:Director|Manager|Officer|Lead|Head|President|Counsel|Partner|Secretary|Executive|Team|Department)\\b)[${UP}][${LET}'-]+(?![${LET}]))|(?:our|the|my|their|his|her) (?:[\\w-]+,? ){1,5}?(?=[${UP}][${LET}'-]+ [${UP}][${LET}'-]+(?![${LET}])(?! of\\b))|me,? |it is |(?:Ms|Mr|Mrs|Dr|Mx|Mme|M)\\.? )*${NAME}`)

const TITLE = /\b(?:(?:[Oo]ur|[Tt]he|[Mm]y)[ \t]+)?(?:GC|CEO|CFO|COO|CMO|CTO|MD|VP|SVP|EVP|General Counsel|Legal Counsel|Managing Director|Managing Partner|Finance Director|Marketing Director|Creative Director|Brand Director|Commercial Director|Sales Director|Director|President|Founder|Co-?[Ff]ounder|Owner|Head of [A-Z][\w&-]*(?: [A-Z][\w&-]*)?|VP of [A-Z][\w&-]*)[ \t]+(?=[A-Z][a-zÀ-ÿ'-]+[ \t]+[A-Z][a-zÀ-ÿ'-]+)/g

function readDetails(text: string): Details {
  const d: Details = {}
  // "our GC Priya Raman will sign", "signed by Managing Director Anna Keller": the title is not part of the name
  text = text.replace(TITLE, (m, at: number) => new RegExp(`^(?:[A-Z][\\w&'-]*,?[ \\t]+){1,4}${LEGAL_SUFFIX}(?![\\w])`).test(text.slice(at + m.length)) ? m : '')
  const legal = afterCue(text, LEGAL_CUE, LEGAL_VALUE)
  // "Kuchnia Nova LLC in translation, but on the agreement must stand the Polish one: Kuchnia Nova sp. z o.o."
  // a name set aside ("not by Maison Relais SAS", "instead of X Ltd") is not the one to use
  const allLegal = [...text.matchAll(new RegExp(LEGAL_VALUE.source, 'g'))].filter(m => !/\b(?:not|instead of|rather than|no longer)(?: (?:by|with|to|under|as|from))?\s*$/i.test(text.slice(Math.max(0, m.index - 24), m.index))).map(m => m[1]!.replace(/\s+/g, ' ').trim())
  if (legal && allLegal.length > 1 && /\b(?:but|must|should be|correct(?:ion)?|officially|not)\b/i.test(text) && allLegal.at(-1) !== legal && !allLegal.at(-1)!.endsWith(legal)) d.legalName = allLegal.at(-1)!.replace(/^(?:The|Our|We|Is|It|With|To|For|And|One)\s+(?=[A-Z])/, '')
  else if (legal) d.legalName = legal.replace(/^(?:The|Our|We|Is|It|With|To|For|And)\s+(?=[A-Z])/, '')
  if (!d.legalName) {
    // "Company: Zest Co, signer Ali Khan": a labelled name with no legal form after it, taken up to the comma
    const m = /(?:^|\n|[.!;][ \t]+)[ \t]*(?:[Cc]ompany name|[Ll]egal name|[Ll]egal entity|[Bb]usiness name|[Cc]ompany|[Ee]ntity)[ \t]*:[ \t]*([A-Z0-9][\w&'’.-]*(?:[ \t]+(?:[A-Z0-9&][\w&'’.-]*|and|of|the)){0,5}?)[ \t]*(?=[,;\n]|\.(?:\s|$)|$)/.exec(text)
    if (m && !/^(?:The|Our|We|Is|It|TBC|TBD|Same|See|As|N\/A|Pending|Unknown)$/i.test(m[1]!.trim())) d.legalName = m[1]!.replace(/\s+/g, ' ').trim()
  }
  // "Tom Baker, sole trader, trading as Wick & Wax": a person in business under their own name
  let sole: string | null = null
  if (!d.legalName) {
    const m = /\b([A-Z][a-z'’-]+ [A-Z][a-z'’-]+),? \(?(?:a |as a )?(?:sole (?:trader|proprietor(?:ship)?)|self[- ]employed|freelancer)\)?(?:,? (?:trading as|t\/a|d\/?b\/?a|doing business as) ([A-Z0-9][\w&'’ -]{1,40}?))?(?=[.,;\n]|$)/.exec(text)
    if (m) { sole = m[1]!; d.legalName = m[2] ? m[0].trim() : m[1]! }
  }
  // "its called DRIPT. im the owner. deshawn carter.": a brand with no legal form, named in passing by its owner
  let owner: string | null = null
  {
    const own = /\b(?:i'?m|im|i am) (?:the |its |it's )?(?:owner|founder|co-?founder|ceo|boss)\b[.,:-]*\s+(?:my name is |name'?s |i'?m |im )?([A-Za-z][a-z'-]+ [A-Za-z][a-z'-]+)(?=[.,\n]|\s+[\w.+-]+@|$)/.exec(text)
    if (own && !/\b(?:and|the|of|for|so|but|can|will|here|please|thanks|let|just|we|you|my|our|is|it)\b/i.test(own[1]!)) owner = own[1]!
    if (!d.legalName && owner) {
      const called = /\b(?:it'?s|its|we'?re|were|we are|(?:the |my |our )?(?:brand|company|business|shop|store|label)(?:'s| is)?) (?:called|named) ([A-Za-z0-9][\w&' -]{1,40}?)(?=[.,!\n]|$)/.exec(text)
      if (called) d.legalName = called[1]!.trim()
    }
  }
  // "Larkspur Tea Co Ltd I think, let me check" is not yet a name to put on an agreement
  if (d.legalName) {
    const at = text.indexOf(d.legalName)
    if (at >= 0 && /^[\s,.(-]*(?:i think|i believe|i guess|let me (?:check|confirm|double)|not (?:100% )?sure|tbc\b|to be confirmed|probably|or something|i(?:'ll| will) (?:check|confirm)|but (?:i(?:'ll| will)|let me) (?:check|confirm)|\?)/i.test(text.slice(at + d.legalName.length, at + d.legalName.length + 40))) delete d.legalName
  }

  const signerCue = /(?:sign(?:er|atory|ing|ed by|s)?|signature|authori[sz]ed (?:rep|representative|signatory)|countersign\w*|will be signing|to sign|sign(?:s|ing)? (?:on our (?:end|side|behalf)|for us))/i
  const billingCue = /(?:invoice|invoices|invoicing|billing|accounts? payable|\bap\b|finance|payment|remittance|accounting)/i
  const emails = [...text.matchAll(EMAIL)]
  for (const m of emails) {
    const lineStart = text.lastIndexOf('\n', m.index) + 1
    const context = text.slice(Math.max(lineStart, m.index - 140), m.index + m[0].length + 40)
    const before = text.slice(Math.max(lineStart, m.index - 140), m.index).split(/[.!?]\s/).pop()!
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90).split(/[.!?\n]/)[0]!
    const notSigner = /\b(?:isn'?t|is not|not) (?:the |a )?sign(?:er|atory|ing)|scheduling only|for (?:scheduling|logistics|visibility)|\bcc'?d?\b|copied/i.test(after + ' ' + before.slice(-60))
    if (!d.billingEmail && !billingCue.test(before) && /^\s*\)?,?\s*(?:is |are )?(?:where|for)\b[^.!?\n@]{0,40}\b(?:invoices?|billing|remittance|payables?)\b/i.test(after)) { d.billingEmail = m[0]; continue }
    if (notSigner && !billingCue.test(before)) continue
    if (billingCue.test(before) && !d.billingEmail && !(signerCue.test(before) && !/invoices?|invoicing|billing|payable|remittance|accounting|finance (?:team|dep\w+|email|contact|inbox)/i.test(before.slice(-50)))) d.billingEmail = m[0]
    else if (signerCue.test(context) && !d.signerEmail) d.signerEmail = m[0]
  }
  // "must be signed by Ferrand Cookware France SARL" names the company; the person is named elsewhere
  text = text.replace(/\b(?:Dr|Mr|Mrs|Ms|Mx|Prof|Herr|Frau|Mme|M)\.? (?=[A-Z][a-z]+ [A-Z])/g, '')
  const cued = afterCue(text.replace(new RegExp(`signed by (?:[A-Z][\\w&'-]*[ \\t]+){1,5}${LEGAL_SUFFIX}`, 'g'), ' '), SIGNER_CUE, NAME_VALUE)
  const signer = (cued ? [cued, cued] : null)
    ?? new RegExp(`${NAME}(?:,? (?:our|my|the) [\\w ]{2,30})?,? (?:will|would|can|is going to|is the one (?:who will|to)|signs?|will be the one) (?:be )?(?:sign(?:ing)?|countersign(?:ing)?|the signer|the signatory|execute|executing)`).exec(text)
  let signerName = signer?.[1]!.replace(/^(?:LLC|Inc\.?|Ltd\.?|GmbH|Corp\.?|Limited|Co\.?)\s+/, '').split(/\.\s/)[0]!.replace(/[.,]+$/, '').trim()
  if (!signerName && sole) signerName = sole
  if (!signerName) {
    // "Sign people is Li Wei": a signer named in halting English
    const sp = /\b[Ss]ign(?:ing|er|atory)? (?:people|person|man|contact|name|party)(?: is| will be|:)\s*([A-Z][a-zÀ-ÿ'-]+(?: [A-Z][a-zÀ-ÿ'-]+){1,2})\b/.exec(text)
    if (sp) signerName = sp[1]!
  }
  if (!signerName && owner) signerName = owner.replace(/\b[a-z]/g, c => c.toUpperCase())
  // written from a phone, with no capitals and no labels: "scorch mama llc, jess okafor. jess@scorchmama.co"
  const cap = (x: string) => x.replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Llc|Gmbh|Plc)\b/g, m => m.toUpperCase())
  const plain = /\b((?:[a-z0-9&'-]+ ){1,3}(?:llc|inc|ltd|gmbh|corp|plc))\b\.?(?:,\s*([a-z][a-z'-]+ [a-z][a-z'-]+)\s*(?=[.,\n]|$))?/m.exec(text.replace(/[^\x00-\x7F]/g, ' ').toLowerCase())
  // only for text typed without capitals; a capitalised name is read by the rule above or not at all
  if (plain && !/[A-Z]/.test(text.slice(Math.max(0, plain.index - 40), plain.index + plain[0].length))) {
    const name = cap(plain[1]!.replace(/^(?:(?:its|it's|it|is|the|and|ok|so|yes|already|told|you|deal|name|company|legal|entity|under|with|as|of|for|to|by|be|our|my|we|are|i'm|im|she|he|they|work|works|worked|working|like|such|a|an|at|from|me|signing|signer)\s+)+/, ''))
    if (!d.legalName && name.split(' ').length >= 2) d.legalName = name
    if (!signerName && plain[2] && !/\b(?:is|the|and|we|you|will|me|my|our|for|please|thanks)\b/.test(plain[2])) signerName = cap(plain[2])
  }
  if (!signerName) {
    // "Kat Brandt signs.", "I'll be signing - Tomás Herrera"
    const terse = new RegExp(`${NAME} (?:signs|is signing|countersigns)\\b`).exec(text) ?? new RegExp(`\\b(?:I'll|I will|I am|I'm|i'll|i'm) (?:be )?(?:signing|the signer|the one signing)\\s*[-\u2013\u2014:,]\\s*${NAME}`).exec(text)
    const n = terse?.[1]!.replace(/^(?:LLC|Inc\.?|Ltd\.?|GmbH|Corp\.?|Limited|Co\.?)\s+/, '').replace(/[.,]+$/, '').trim()
    if (n && n.split(' ').length >= 2) signerName = n
  }
  if (!signerName) {
    // "Hannah Cole signed on our end this morning", "Priscilla Daye (p@x.co) is our signing authority"
    const did = new RegExp(`${NAME}(?: \\([^)\\n]{3,60}\\))?(?:,? (?:our|the|my) [\\w ]{2,30},)?,? (?:(?:has |have )?(?:just |now |already )?(?:signed|countersigned|executed)(?: it| the (?:agreement|contract)| on our (?:end|side|behalf)| for us| this (?:morning|afternoon|evening)| today| yesterday|\\.)|(?:is|as) [\\w ]{2,40} and will sign\\b|is (?:our|the) (?:signing authority|authori[sz]ed signatory|signatory|signer)\\b|will be the one signing\\b)`).exec(text)
    const n = did?.[1]!.replace(/^(?:LLC|Inc\.?|Ltd\.?|GmbH|Corp\.?|Limited|Co\.?|Good News|Fully Executed|Hi|Hello|Hey)\s+/, '').trim()
    if (n && n.split(' ').length >= 2 && !/^(?:The|Our|My|We|Legal|Finance|Everyone|Both|All)\b/.test(n)) signerName = n
  }
  if (!d.legalName && /\bsign(?:s|er|ing|atory)?\b|\blegal\b/i.test(text)) {
    // a company name standing as a sentence of its own next to the signer: "Copperline Cookware Inc. Kat Brandt signs."
    const own = new RegExp(`(?:^|[\\n.:]\\s*)${LEGAL_VALUE.source}(?=\\.?\\s*(?:$|\\n|[A-Z]|,\\s*I\\b|,\\s*(?:the |our )?sign(?:er|atory|ed by|ing)\\b|,\\s*[A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+ (?:signs|will sign|is signing|is the signer)\\b))`, 'm').exec(text)
    if (own && own[1]!.split(/\s+/).length >= 2 && !/^(?:The|Our|We|Is|It|With|To|For|And|Please|Thanks|Hi|Hello)\b/.test(own[1]!)) d.legalName = own[1]!.replace(/\s+/g, ' ').trim()
    if (!d.legalName) {
      // "the signatory is Dana Whitfield (Managing Director), Lumen Agency Ltd."
      const tail = new RegExp(`(?:\\([^)\\n]{0,40}\\)|[a-z])\\s*,\\s+${LEGAL_VALUE.source}(?=\\s*\\.?\\s*(?:$|\\n))`, 'm').exec(text)
      if (tail && tail[1]!.split(/\s+/).length >= 2) d.legalName = tail[1]!.replace(/\s+/g, ' ').trim()
    }
    // a signature line "Procurement Lead, Fjellkjokken AS" gives a job title first
    if (d.legalName && /^[^,]*\b(?:Lead|Manager|Director|Officer|Head|Founder|Owner|Coordinator|Specialist|Executive|President|Partner|CEO|CMO|COO|CFO|VP|Marketing|Procurement|Partnerships|Finance|Accounts|Accounting|Legal|Sales|Operations|Commercial|Brand|Team|Department|Counsel)\b[^,]*,\s+\S+\s+\S/.test(d.legalName)) d.legalName = d.legalName.replace(/^[^,]*,\s+/, '')
  }
  if (!signerName) {
    const me = /\b(?:me|i|myself),? ([a-z][a-z'-]+(?: [a-z][a-z'-]+)?),? (?:is|am|will be|'m) (?:the one )?signing\b|\b([a-z][a-z'-]+ [a-z][a-z'-]+) (?:is|will be) signing\b/i.exec(text)
    const n = me?.[1] ?? me?.[2]
    if (n && !/\b(?:who|the|that|person|team|legal|nobody|someone|which|he|she|it)\b/i.test(n)) signerName = cap(n)
  }
  if (!signerName) {
    // typed from a phone: "dev patel. email is dev@scorchbros.co"
    const lead = /^\s*([a-z][a-z'-]+ [a-z][a-z'-]+)[.,]\s*(?:my )?e-?mail(?: is|:)/.exec(text)
    if (lead && !/\b(?:the|my|our|your|his|her|is|and|for|thanks|please|here|its|it's|yes|ok|okay|hey|hi|sure|sorry)\b/.test(lead[1]!)) signerName = cap(lead[1]!)
  }
  if (!signerName) {
    // "petal & pine llc / dana wu / dana@petalpine.com": company, person, address on one line
    const tri = new RegExp(`^\\s*[^/|\\n]{2,60}\\b${LEGAL_SUFFIX}\\s*[/|]\\s*([A-Za-zÀ-ÿ'-]+ [A-Za-zÀ-ÿ'-]+)\\s*[/|]\\s*[\\w.+-]+@[\\w.-]+\\s*$`, 'im').exec(text)
    if (tri && !/\b(?:the|my|our|your|legal|finance|team|dept|department)\b/i.test(tri[1]!)) signerName = cap(tri[1]!)
  }
  if (!signerName && !d.legalName) {
    // "Brightline Travel Goods Ltd. Leo Marsh. leo@brightline.example.": company, person, address, each as its own sentence
    const dots = new RegExp(`(?:^|[.!\\n]\\s*)${LEGAL_VALUE.source}[.,]?\\s+([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+)[.,]?\\s+([\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+)`, 'm').exec(text)
    if (dots && !/^(?:Hi|Hey|Hello|Thanks|Dear|Regards|Best|Cheers)\b/.test(dots[1]!)) { d.legalName = dots[1]!.replace(/\s+/g, ' ').trim(); signerName = dots[2]!; if (!d.signerEmail) d.signerEmail = dots[3]! }
  }
  if (!signerName && !d.legalName) {
    // "its just me lol. Firebird Sauce Co, Tomas Reyes, tomas@firebirdsauce.com": company, person, address
    const csv = /(?:^|[.!\n]\s*)([A-Z][\w&'-]*(?: [A-Z&][\w&'.-]*){0,5}),\s*([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+),\s*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\.?\s*$/m.exec(text)
    if (csv && !/^(?:Hi|Hey|Hello|Thanks|Dear|Regards|Best|Cheers)\b/.test(csv[1]!)) { d.legalName = csv[1]!; signerName = csv[2]!; if (!d.signerEmail) d.signerEmail = csv[3]! }
  }
  if (!signerName) {
    // "Sunday Slow LLC, me (Hannah Brooks), hannah@sundayslow.example": the writer signs, and gives their name in passing
    const meName = new RegExp(`(?:^|[.!\\n]\\s*)(?:[A-Za-z]+[.!,] )?((?:[A-Z][\\w&'-]*[ \\t]+){1,5}${LEGAL_SUFFIX})[,;]\\s*(?:me|myself|signer is me|i(?:'ll| will) sign)\\s*[(:,-]\\s*([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+)\\)?`, 'm').exec(text)
    if (meName) { signerName = meName[2]!; if (!d.legalName) d.legalName = meName[1]! }
  }
  if (!signerName) {
    // "I'm the owner, Marcus Hale, TrailForge Outdoors LLC, marcus@trailforge.example.": person, company, address
    const psc = new RegExp(`(?:^|[.!\\n,]\\s*|\\b(?:goes|go|sent|send it|send (?:the |that )?(?:contract|agreement|paperwork)|addressed|made out) to |\\bsigner(?: is|:| will be) )([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+),\\s*((?:[A-Z&][\\w&'-]*[ \\t]+){1,5}${LEGAL_SUFFIX}),\\s*([\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+)\\.?\\s*$`, 'm').exec(text)
    if (psc) { signerName = psc[1]!; if (!d.legalName) d.legalName = psc[2]!; if (!d.signerEmail) d.signerEmail = psc[3]! }
  }
  if (!signerName && d.legalName && emails.length === 1) {
    // "I'm Sam Liu, company is Brightloop Inc, sam@brightloop.example": the writer gives their own name with the company and one address
    const me = /\b(?:I'm|I am|This is|My name is) ([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+)[,.]? (?:(?:and )?(?:the |my |our )?(?:company|business|brand|entity|legal name)(?: name)? is|from|at|with|of)\b/.exec(text)
    if (me && !/\b(?:sign(?:s|er|ing|atory|ed)?|cc'?d?|loop(?:ed|ing)?)\b/i.test(text.replace(me[0], ''))) signerName = me[1]!
  }
  if (signerName && !d.legalName) {
    // "Contract goes to Wren Castillo, Alder & Oak Ltd, wren@alderoak.example": the company sits between the signer and the address
    const esc = signerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const mid = new RegExp(`${esc},\\s*((?:[A-Z&][\\w&'-]*[ \\t]+){1,5}${LEGAL_SUFFIX}),?\\s*(?:[\\w.+-]+@|$)`, 'm').exec(text)
    if (mid) d.legalName = mid[1]!
  }
  if (!signerName) {
    // "I'm Marcus Hale, owner of TrailForge Outdoors LLC. marcus@trailforge.example": the owner names themselves and the company
    const own = new RegExp(`\\b(?:I'm|I am|This is|My name is) ([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+),? (?:the )?(?:owner|founder|co-?founder|CEO|director|president|managing director|proprietor) (?:of|at) ((?:[A-Z][\\w&'-]*[ \\t]+){1,5}${LEGAL_SUFFIX})`).exec(text)
    if (own && emails.length === 1) { signerName = own[1]!; if (!d.legalName) d.legalName = own[2]!.replace(/[.,]+$/, '') }
  }
  if (!signerName) {
    // "It's just me - Nora Lindqvist, Petal & Pine (we're not an LLC, is that a problem?), nora@petalandpine.example"
    const justMe = /\b(?:[Ii]t'?s|[Ii]ts|[Tt]hat'?s|[Tt]hat would be|[Ii]t is) (?:just |only )?me\s*[-\u2013\u2014:,]\s*([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+),\s*([A-Z][\w&'-]*(?: [A-Z&][\w&'.-]*){0,4}),\s*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/.exec(text.replace(/\s*\([^)\n]{0,80}\?\)/g, ''))
    if (justMe) { signerName = justMe[1]!; if (!d.legalName) d.legalName = justMe[2]!; if (!d.signerEmail) d.signerEmail = justMe[3]! }
  }
  if (!signerName && signerCue.test(text)) {
    // "thats Kofi Mensah-Lindqvist btw. email for signing is ...": the writer names themselves as the signer
    const self = /\b(?:that'?s|[iI]'?m|im|[iI] am|[iI]t'?s now|(?:is|will be) now|my (?:full )?name(?: is|'?s)|name'?s) ([A-Z][a-zA-ZÀ-ÿ'-]+ [A-Z][a-zA-ZÀ-ÿ'-]+)\b(?! (?:Ltd|LLC|Inc|GmbH|Limited|Foods|Co)\b)/.exec(text)
    if (self) signerName = self[1]!
  }
  // "Our legal name is Pebble Pet Ltd, I'll sign, rhea@pebblepet.example. Rhea Okafor.": the name stands alone at the end
  if (!signerName && /\b(?:i'?ll|i will|i'?m|i am|i can|i'd)\s(?:be\s)?(?:sign|signing|the signer|the one signing)\b/i.test(text)) {
    const tail = /(?:^|[.!?\n]\s*)([A-Z][a-zÀ-ÿ'-]+ [A-Z][a-zÀ-ÿ'-]+)\.?\s*$/.exec(text.trim())
    if (tail && !/^(?:Kind|Best|Warm|Many|Thank|Thanks|Looking|Speak|Talk|Kindest|All|Take|Much)\b/.test(tail[1]!)) signerName = tail[1]!
  }
  // "typo sorry, its kofi@emberandash.example not ahs": a corrected address, and the only one in the email
  if (!d.signerEmail && !d.billingEmail && emails.length === 1 && text.length < 300 && /\btypo\b|\bmisspel\w*|\bmistyped\b|\bwrong (?:address|e-?mail)\b|\bcorrect (?:address|e-?mail)\b/i.test(text)) d.signerEmail = emails[0]![0]
  if ((d.legalName || signerName) && !d.signerEmail && emails.length === 1 && emails[0]![0] !== d.billingEmail) d.signerEmail = emails[0]![0]
  // "must be signed by Ferrand Cookware France SARL": the company signs there, not a person of that name
  if (signerName && d.legalName && !sole && d.legalName.startsWith(signerName.split(' ')[0]!)) signerName = undefined
  if (signerName && /\b(?:deliver\w+|dhl|ups|fedex|courier|parcel|package|tracking)\b[^.?!\n]{0,80}\bsigned (?:for )?by\b/i.test(text) && !/\b(?:agreement|contract|signer|signatory)\b[^.?!\n]{0,60}\bsigned by\b/i.test(text)) signerName = undefined
  if (signerName && new RegExp(`${signerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]+(?:[A-Z][\\w&'-]*[ \\t]+){0,3}(?:${LEGAL_SUFFIX})\\b`).test(text)) signerName = undefined
  // "It's just me, no company really. Tess Okafor, tess@...": an individual with no company signs under their own name
  if (!d.legalName && (!signerName || text.includes(signerName)) && /\b(?:no (?:company|legal entity|business name|registered (?:company|business))|(?:it'?s|its|it is) just me\b|just (?:me|my (?:own )?name)\b|sole (?:trader|proprietor)|as an individual|i'?m an individual|(?:to|as|in) (?:me|my (?:own )?name) personally|in my own name|i sign (?:for )?myself|not (?:a |an )?(?:registered|incorporated))(?! yet| at the moment| right now| for now)/i.test(text) && !/\b(?:still|being|in the process of) (?:registering|registered|incorporat\w+|setting up)/i.test(text)) {
    const body = text.replace(/\b(?:(?:best|kind|warm) (?:regards|wishes)|regards|cheers|thanks|thank you|best|sincerely)[,!.]?\s*\n?\s*[A-Z][a-z'’-]+(?: [A-Z][a-z'’-]+)?\s*$/i, '')
    const names = [...body.matchAll(/(?:^|[.:,;(\n-]\s*|\b(?:name(?: is|:)?|to|me,?|is) )([A-Z][a-z'’-]+ [A-Z][a-z'’-]+)(?=\s*(?:[.,;)\n(]|$|[\w.+-]+@|at [\w.+-]+@|-\s))/g)].map(m => m[1]!)
      .filter(n => !/^(?:No|Hi|Hey|Hello|Thanks|Thank|Dear|Best|Kind|Warm|Many|Sole|Just|Email|Please|Sounds|Looking)\b/.test(n) && !/\b(?:Regards|Wishes|Trader|Company|Name|Entity)$/.test(n))
    if (names.length && new Set(names).size === 1) { d.legalName = names[0]!; if (!signerName) signerName = names[0]!; if (!d.signerEmail && emails.length === 1) d.signerEmail = emails[0]![0] }
  }
  if (signerName && !/^(?:The|Our|My|We|I|It|Please|You|Your|This|That|Legal|Finance|Contract|Agreement|Docusign|DocuSign|I'll|I'm|I've|I'd|We'll|We're|We've|Not|No|Still|TBC|TBD|Unknown|Whoever|Someone|Details)$/.test(signerName.split(' ')[0]!)) d.signerName = signerName

  const strict = /\b(1Z[0-9A-Z]{8,16}|9[2-5]\d{20,24}|[A-Z]{2}\d{9,11}[A-Z]{2})\b/.exec(text)
  const loose = /tracking(?: (?:number|no\.?|#|code|id|info|link))?\s*(?:is|:|-|#)?\s*#?\s*((?:(?:DHL|UPS|USPS|FedEx|Royal Mail)\s)?[A-Z0-9]{2,30}(?:[ -][A-Z0-9]{2,12}){0,6})(?![\w])/i.exec(text)
  const spaced = loose?.[1]!.replace(/[\s.]+$/, '').replace(/(?:[ -](?:should|it|and|if|is|to|so|by|via|with|on|for|est\w*|arriv\w*|deliver\w*|expected)\b.*)$/i, '')
  const carried = /\b(?:fedex|ups|usps|dhl|royal mail|dpd|purolator|canada post|hermes|evri|gls)\b[^.\n]{0,40}?(?<![\w$])(\d{10,22})(?![\w])/i.exec(text)
  if (strict) d.trackingNumber = strict[1]!
  else if (carried && !spaced) d.trackingNumber = carried[1]!
  else if (spaced && (spaced.match(/\d/g)?.length ?? 0) >= 6) d.trackingNumber = spaced

  const post = new RegExp(`(?:go(?:es|ing)? live|live|post(?:ed|ing)?|publish(?:ed|ing)?|content (?:due|by))\\s(?:\\w+\\s){0,5}?(?:on|by|before|for|around|:|the week of|no later than|is|to|le)\\s(?:the\\s)?(?:\\w+day,?\\s)?(${DATE})`, 'i').exec(text)
    ?? new RegExp(`(?:post|live|go-?live|posting) date:?\\s(?:is\\s)?(${DATE})|(?:go live|goes live|approved for|go-live on)\\s(${DATE})`, 'i').exec(text)
  const dayDate = new RegExp(`(?:go(?:es|ing)? live|\\blive|\\bpost(?:ed|ing)?|\\bpublish(?:ed|ing)?)\\s(?:(?:next|this)\\s)?(\\w+day,?\\s(?:${DATE}|the\\s\\d{1,2}(?:st|nd|rd|th))|(?<=live\\s)${DATE}|(?<=post on\\s)the\\s\\d{1,2}(?:st|nd|rd|th))`, 'i').exec(text)
  const moved = new RegExp(`(?:on|to|for|until|till)\\s(?:the\\s)?(?:\\w+day,?\\s)?(${DATE})\\s+instead\\b|(?:instead|rather)[^.\\n]{0,20}\\b(?:on|to)\\s(?:the\\s)?(?:\\w+day,?\\s)?(${DATE})|(?:move|push|shift|change)[^.\\n]{0,40}\\bto\\s(?:the\\s)?(?:\\w+day,?\\s)?(${DATE})`, 'i').exec(text)
  // "both videos went live on 20 January" reports a date; it does not ask for one
  const past = post && (/\b(?:went|gone|was|were|been|got|already|now)\s+$/i.test(text.slice(Math.max(0, post.index - 12), post.index)) || /^(?:posted|published)/i.test(post[0]) && /\b(?:we|i|she|he|they|maya|was|were|been|got)\s+$/i.test(text.slice(Math.max(0, post.index - 8), post.index)))
  if (moved) d.postDate = (moved[1] ?? moved[2] ?? moved[3])!
  else if (post && !past) d.postDate = (post[1] ?? post[2])!
  else if (dayDate && !post) d.postDate = dayDate[1]!
  // "both posted in the same week, March 10-14", "live between March 10 and 14": a window named for posting
  if (!d.postDate) {
    const range = new RegExp(`\\b(?:post(?:s|ed|ing)?|(?:go(?:es|ing)? )?live|publish(?:ed|ing)?|up|out)\\b[^.!?\\n:]{0,45}?\\b((?:the week of )?${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\s?(?:-|\u2013|to|and|through|thru)\\s?(?:${MONTH}\\.?\\s+)?\\d{1,2}(?:st|nd|rd|th)?)`, 'i').exec(text)
    if (range && !/\b(?:went|was|were|been|got|already)\b/i.test(text.slice(Math.max(0, range.index - 14), range.index))) d.postDate = range[1]!
  }
  // "can it be up by the 20th?"
  if (!d.postDate) {
    const nth = /\b(?:live|up|posted|out|published|online)\s(?:by|before|on)\s(the\s\d{1,2}(?:st|nd|rd|th))\b/i.exec(text)
    if (nth) d.postDate = nth[1]!.toLowerCase()
  }
  // "please post Thursday 6pm EST", "can you post it on Friday morning?": a day, and perhaps an hour, asked for
  if (!d.postDate) {
    const wd = /\b(?:post|publish|go live|schedule)\s(?:it |them |this |that |both |these |those |the (?:video|post|content|tiktok)s? )?(?:(?:on|for|at) )?((?:this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day(?: (?:morning|afternoon|evening|night))?(?:,? (?:at |around |@ ?)?\d{1,2}(?::\d{2})? ?(?:am|pm)(?: ?[A-Z]{2,4}\b)?)?|tomorrow(?: (?:morning|afternoon|evening|night))?(?:,? (?:at |around |@ ?)?\d{1,2}(?::\d{2})? ?(?:am|pm)(?: ?[A-Z]{2,4}\b)?)?)/i.exec(text)
    if (wd && !/\b(?:did(?:n'?t)?|will|won'?t|i'?ll|we'?ll|going to|usually|always|never) (?:\w+ )?$/i.test(text.slice(Math.max(0, wd.index - 16), wd.index))) d.postDate = wd[1]!.replace(/^(?:this |next )?[a-z]/, c => c).trim()
  }
  // "we need both live by Saturday", "up by the end of next week"
  if (!d.postDate) {
    const day = /\b(?:live|posted|published|online|(?:be|go|goes|get (?:it|them)|videos?|content) (?:up|out))\s(?:by|before|on)\s((?:this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:the )?end of (?:this |next |the )?(?:week|month)|(?:the )?(?:end|start|beginning|middle|first week|second week|third week|last week) of (?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)|(?:mid|early|late)[- ](?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?))\b/i.exec(text)
    if (day && !/\b(?:went|was|were|been|got|already)\s+$/i.test(text.slice(Math.max(0, day.index - 10), day.index))) d.postDate = day[1]!.toLowerCase()
  }
  return d
}

export interface SignalRead { signals: Signal[], provides: Details, partialPayment?: boolean }

/** A payment report that covers only part of the fee: the upfront share, with the balance still to come. */
const PART_PAID = /\badvance\b|\bone[- ]third\b|\ba third\b|\b1\/3\b|\bfirst (?:invoice|of (?:two|three|2|3))\b|\bpart(?:ial)? payment\b|\bpaid (?:the )?half\b|\bhalf (?:is |was )?(?:paid|sent)\b|\b(?:first|upfront|up-front|initial) (?:\d+ ?(?:%|percent)|half|payment|instal?lment|deposit)|\b(?:\d+ ?(?:%|percent)|half) (?:upfront|up front|deposit|now)|\bdeposit\b|(?:balance|the rest|remainder|remaining|second half)\b[^.!?\n]{0,40}\b(?:will|to follow|follows?|later|after|in \d+ days|net ?\d+|once|when)\b/i
const ALL_PAID = /\b(?:the other (?:half|\$?\d)(?! (?:comes|will|to follow|follows|later|after|once|when|is due|due|on\b))|the rest\b(?! (?:will|to follow|follows|later|after|in\b|within|net|on\b|when|once))|squared up|settled up|total paid|paid in full|in full|full (?:amount|fee|payment|\$|usd)|final (?:balance|payment|instal?lment)|(?:remaining|outstanding) (?:balance|amount|\$?\d)|balance (?:as well|too|has|is|was)|second half (?:has|is|was)|everything is paid|all paid|fully paid)\b/i
/** "don't mark us as all paid" says the opposite of "all paid". */
export const NOT_ALL_PAID = /\b(?:not|don'?t|do not|isn'?t|aren'?t|never|only)\b[^.!?\n]{0,30}\b(?:all paid|paid in full|in full|fully paid|square|settled)\b/gi
export const isPartialPayment = (body: string): boolean => PART_PAID.test(body) && !ALL_PAID.test(body.replace(NOT_ALL_PAID, ' '))

/** `body` is the email without quoted thread and signature; `full` keeps the signature, where contact details often are. */
/** The hand-written signal rules alone. */
export function readSignalsByRules(body: string, full: string, phase: 'negotiating' | 'agreed' = 'agreed'): SignalRead {
  body = despell(body)
  const signals = new Set<Signal>()
  const undenied = body.replace(/(?:\bnot|n't|\bnever)\s+(?:\w+\s+){0,4}?(?:cancel\w*|withdraw\w*|walk(?:ing)? away|pull(?:ing)? out|back(?:ing)? out|stop\b|pass\b|call(?:ing)? (?:it|this) off)[^.!?\n]{0,25}/gi, m => ' '.repeat(m.length))
    // "we'll pass on the exclusivity" turns down one part, not the deal
    .replace(/\bpass(?:ing)? on (?:the |that |this |an? |any |those |these )?(?:exclusivity|usage|spark|whitelist\w*|paid (?:ads?|usage|media)|add-?ons?|extras?\b|upgrade|rush|second|third|additional|live ?streams?|option [a-c]\b|bundle|raw footage|link in bio|revisions?|extension|longer|bigger|larger|\d+[- ](?:video|day|month))[^.!?\n]{0,25}/gi, m => ' '.repeat(m.length))
  // a clause that denies an event ("we did NOT send the product", "no content approved") or asks about one
  // ("from the day we approve?") does not report it
  const EVENTS = new Set<Signal>(['product_shipped', 'payment_sent', 'content_approved', 'contract_signed'])
  const asserted = body.replace(/[^.!?\n]+[.!?]*/g, sentence => {
    const asks = /\?\s*$/.test(sentence)
    return sentence.replace(/[^,;:]+(?:[,;:]|$)/g, clause => {
      const denied = /\b(?:did not|didn'?t|have not|haven'?t|has not|hasn'?t|(?:can'?t|cannot|can not|unable to)(?! wait)|not even|never|nobody|no (?:content|product|contract|payment|videos?|drafts?|parcel|money)|nothing (?:is|was|has been|got)|not (?:yet )?(?:been )?(?:approved?|shipped|sent|signed|paid|received))\b/i.test(clause) && !/\bnot only\b|\bno (?:changes?|notes?|edits?|problems?|worries|issues?|tweaks?)\b|\bnothing (?:to change|further|else|to add)\b/i.test(clause)
      const asked = asks && /^\s*(?:\d+[.)]\s*)?(?:and |or |so |but |also )?(?:did|has|have|is|are|was|were|when|where|what|which|who|how|can|could|do|does|will|would|should|from|if|whether|once|after)\b/i.test(clause)
      return denied || asked ? ' '.repeat(clause.length) : clause
    })
  })
  for (const [signal, re, veto] of [...RULES, ...MORE]) {
    const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
    for (const m of (signal === 'cancel' ? undenied : EVENTS.has(signal) ? asserted : body).matchAll(new RegExp(re.source, flags.includes('i') ? flags : flags + 'i'))) {
      const lineStart = Math.max(body.lastIndexOf('\n', m.index), body.lastIndexOf('. ', m.index), body.lastIndexOf('? ', m.index)) + 1
      if (veto && veto.test(body.slice(lineStart, m.index).toLowerCase())) continue
      if (signal === 'cancel') {
        // "is there a kill fee if we have to cancel after signing?" asks about cancelling; it does not cancel
        const end = body.slice(m.index).search(/[.!?\n]/)
        const sentence = body.slice(lineStart, end < 0 ? body.length : m.index + end + 1).toLowerCase()
        if (/\b(?:if|in case|should (?:we|either|the)|what happens|kill fee|cancellation (?:policy|terms|clause|fee))\b/.test(sentence) && /\?|\bif\b/.test(sentence)) continue
      }
      signals.add(signal)
      break
    }
  }
  if (isNonEnglish(body)) signals.add('non_english')
  // a bare name on the last line is the signature, not part of the message
  const unsigned = (body.trim() ? body : full).trim().replace(/\n\s*-*\s*[A-Z][a-zA-Z'.-]+(?: [A-Z][a-zA-Z'.-]+){0,2}\s*$/, '')
  const flat = unsigned.replace(/\s+/g, ' ').trim()
  if (flat.length > 0 && flat.length < 220 && !/[一-鿿぀-ヿ가-힯]/.test(flat) && THANKS_ONLY.test(flat.replace(/[^\w\s']/g, ' ').replace(/\s+/g, ' ').trim())) signals.add('thanks')
  if (flat.length > 0 && flat.length < 240 && !/[?]/.test(flat) && /\b(?:thanks?|thank you|thx|ty|much obliged|appreciated?|cheers|gracias|obrigad[oa]|merci|danke|grazie)\b/i.test(flat)
    && !/\b(?:please|pls|plz|could|can you|would you|need|send|let (?:me|us) know|when|but|however|although|unfortunately|attached|invoice (?:is|was)|paid|payment|shipped|signed|approved?|cancel|not|no|won't|can't|call|change|instead|still|waiting|yet|another|close|contact\w*|remove|retirer|entfernen|go up|post|invoices?|quoting|direction|soumettre|\d)\b/i.test(flat.replace(/\b(?:nothing (?:further|else|more) (?:is )?needed|no (?:worries|problem|rush))\b/gi, ''))) signals.add('thanks')
  if (/^\W*(?:ok(?:ay)?,? )?(?:never ?mind|nvm|ignore (?:that|my last(?: (?:email|message))?)|scratch that|disregard(?: that)?|forget it)\W*$/i.test(flat)) signals.add('thanks')
  // a question is never just a thank-you, and "stop emailing me" is not hostility on its own
  if (/\?/.test(body)) signals.delete('thanks')
  if (signals.has('cancel')) signals.delete('stall')
  // "I'll follow up once I hear back" is a promise to write later, not a nudge for our reply
  if (signals.has('chase') && !/\?/.test(body) && /\b(?:i|we)(?:'ll| will) (?:follow up|circle back|check in|be in touch|get back)/i.test(body)) { signals.delete('chase'); signals.add('stall') }
  // "the agreement is on its way" is paperwork, not a parcel
  if (signals.has('contract_sent') && signals.has('product_shipped') && !/\b(?:package|parcel|product|samples?|box|kit|tracking|shipped|dispatched|delivered)\b/i.test(body)) signals.delete('product_shipped')
  // "sent the invoice to finance" passes paper along; it pays nothing
  if (signals.has('payment_sent') && /\bsent (?:\w+ ){0,3}invoice\b/i.test(body) && !/\b(?:paid|payment|deposit|wired?|transferr?ed|funds|processed|released|settled)\b|\$\s?\d/i.test(body)) signals.delete('payment_sent')
  // money or paperwork "on its way" is not a parcel, and neither is a story about some earlier shipment
  if (signals.has('product_shipped') && !/\btracking\b|\b(?:1Z[0-9A-Z]{16}|9[2-5]\d{20,24})\b/i.test(body)) {
    const sentences = body.split(/(?<=[.!?])\s+|\n/).filter(x => /shipped|dispatched|mailed|sent out|\b(?:sent|posted) (?:the|your|ur|u the|you the|some|\d+) [a-z]{3,}(?![^.!?\n]*\b(?:ago|last (?:week|month))\b)|(?:parcel|package|box|order|shipment|product|samples?|kit)\b[^.!?\n]{0,20}(?:went|gone) out|delivered|on (?:its|the|their) way|in transit|en route|in the mail|verschickt|versendet|exp[ée]di[ée]|enviado/i.test(x))
    const real = sentences.filter(x => !/\b(?:last time|previously|in the past|back then|the last (?:creator|campaign))\b/i.test(x)
      && !(/\b(?:payment|funds|deposit|invoice|wire|transfer|contract|agreement|paperwork)\b[^.!?\n]{0,60}on (?:its|the|their) way/i.test(x) && !/\b(?:package|parcel|product|samples?|box|kit|order|shipment)\b/i.test(x)))
    if (!real.length) signals.delete('product_shipped')
  }
  // "that's not what we signed" refers to the contract, it does not report a signature
  if (signals.has('contract_signed') && /\bsigned nothing\b|\bnothing (?:is |has been |was )?signed\b|\b(?:not|n't|never|nobody|no one)(?: has| have)?(?: yet)? signed\b/i.test(body) && !/\b(?:countersigned|fully executed|signed (?:copy|and returned))\b/i.test(body)) signals.delete('contract_signed')
  if (signals.has('contract_signed') && /\b(?:to|of|in|under|per|with|from) the (?:already )?signed (?:agreement|contract)\b/i.test(body) && !/\b(?:countersigned|fully executed|signed (?:copy|and returned)|have signed|'ve signed|has signed|signed (?:it|today|yesterday|this morning))\b/i.test(body)) signals.delete('contract_signed')
  {
    // a signed copy asked for or thanked for, and a video "signed off", are not the brand signing the agreement
    const rest = body.replace(/\b(?:return|send|sending|need|await\w*|thank(?:s| you) for|got|received|expect\w*)(?: (?:us|me|back|over))? (?:a|the|your|one) (?:counter)?signed (?:copy|version|agreement|contract)\b|\bsigned off\b|\bunterschrieben zur[uü]ck\b|\bfor (?:\w+\.? ){0,3}signature\b/gi, ' ')
    if (signals.has('contract_signed') && rest !== body && !/\b(?:counter)?sign(?:ed|é|ée|iert)\b|\bfully executed\b|\bsignature on\b|\be-?signature to\b/i.test(rest)) signals.delete('contract_signed')
  }
  if (signals.has('contract_signed') && /\b(?:what|than|as) we signed\b/i.test(body) && !/\b(?:countersigned|fully executed|signed (?:copy|and returned)|have signed|'ve signed|has signed)\b/i.test(body)) signals.delete('contract_signed')
  // a contract promised for later has not been sent
  if (signals.has('contract_sent') && /\b(?:send(?:ing)?|shar(?:e|ing))\b[^.!?\n]{0,50}\b(?:contract|agreement|paperwork)\b[^.!?\n]{0,30}\b(?:once|when|after|next week|as soon as)\b/i.test(body) && !/\b(?:attached|just sent|have sent|'ve sent|was sent|been sent|docusign|hellosign|pandadoc)\b/i.test(body)) signals.delete('contract_sent')
  // a request to change something is about the content only if it names a part of the content
  if (signals.has('revision_request') && !/\b(?:video|clip|draft|intro|hook|caption|voice ?over|audio|shot|scene|ending|text|music|sound|cta|logo|link|hashtags?|cut|edit|footage|thumbnail|re-?shoot|re-?record|revisions?|second|seconds|frame|opening|outro|on screen|on camera|shown|visible|line|code|music|start|end|bottle|tin|product|dial)\b/i.test(body)) signals.delete('revision_request')
  // "still waiting on your answer" is them chasing us, not them stalling
  if (signals.has('stall') && /\b(?:waiting|wait) (?:on|for|to hear)\b[^.!?\n]{0,20}\b(?:you|your)\b/i.test(body) && !/\b(?:get back to you|circle back|need (?:approval|sign)|run (?:it|this) (?:by|past))\b/i.test(body)) { signals.delete('stall'); signals.add('chase') }
  if (signals.has('hostile') || signals.has('unsubscribe')) { signals.delete('stall'); signals.delete('handoff'); signals.delete('revision_request') }
  // returning a signed copy is not sending one to sign; an approval with edits attached is not an approval yet
  // "I can have it sent via DocuSign", "shall I send ours?" is an offer to send, not a contract sent
  if (signals.has('contract_sent') && /\b(?:can|could|will|would|may|shall|should|going to|happy to|able to|want me to|like me to)\s+(?:i\s+|we\s+)?(?:have|get|send|share|arrange|email|forward)\b[^.!?\n]{0,60}\b(?:sent|send|shared?|over|across|docusign|pandadoc|hellosign|contract|agreement|ours|it)\b/i.test(body) && !/\b(?:attached|just sent|have sent|'ve sent|has sent|was sent|been sent|sent (?:it |this |that |the \w+ )?(?:today|yesterday|this morning|earlier|just now|on \w+day)|you should (?:have|see)|in your inbox|is on its way|please (?:sign|review and sign|e-?sign|countersign)|link to sign)\b/i.test(body)) signals.delete('contract_sent')
  if (signals.has('contract_signed') && !/\b(?:please sign|for (?:your )?(?:e-?)?signature|sign and return|to sign|link to sign)\b/i.test(body)) signals.delete('contract_sent')
  applyQualifiers(signals, body)
  if (signals.has('revision_request')) signals.delete('content_approved')
  // before agreement a new number is a counter-offer, not a change to agreed terms
  if (phase !== 'agreed') signals.delete('change_terms')
  if (signals.has('change_terms') && !/\b(?:cancel|withdraw|call (?:it|this) off|pull out|terminate)\b/i.test(body)) signals.delete('cancel')
  // cue words are read with slips put right, but a name, address or number is kept only if it is in the email as written
  const provides = readDetails(despell(full))
  const written = full.replace(/\s+/g, ' ')
  for (const k of Object.keys(provides) as (keyof Details)[]) if (!written.toLowerCase().includes(provides[k]!.replace(/\s+/g, ' ').toLowerCase())) delete provides[k]
  return { signals: [...signals], provides }
}

/** "Approved subject to legal, please do not post yet" is not an approval: nothing may go live on it. */
const CONDITIONAL_APPROVAL = /\bsubject to\b|\bpending (?:legal|client|final|compliance|sign[- ]?off|approval)\b|\b(?:do not|don'?t|please don'?t|not to) (?:post|publish|go live|share)\b[^.!?\n]{0,50}\b(?:until|till|before|yet)\b|\bnothing (?:will |should |is to )?(?:go(?:es)? live|be posted)\b[^.!?\n]{0,30}\buntil\b|\bhold off (?:on )?(?:posting|publishing)\b|\b(?:legal|compliance|the client) (?:has|have) not (?:yet )?(?:signed off|approved|cleared)\b|\bnot (?:yet )?(?:final|signed off|cleared)\b/i
/** "Approved!! oh wait, one more thing: can she swap the song" asks for a change after all. */
const ONE_MORE_CHANGE = /\b(?:oh wait|wait,? (?:one|actually)|one (?:more|last|final) (?:teeny |tiny |small |little |quick |wee )?(?:thing|tweak|change|note|edit|request|fix)|just (?:one|1) (?:more )?(?:thing|tweak|change|note|edit)|actually,? (?:can|could) (?:she|you|maya|we)|except (?:for )?(?:the|that|one))\b[^]{0,160}\b(?:can|could|would) (?:she|you|maya|we)\b|\b(?:oh wait|one (?:more|last) (?:teeny |tiny |small |little |quick )?(?:thing|tweak|change))\b[^]{0,160}\b(?:swap|change|redo|re-?record|re-?shoot|trim|cut|replace|remove|fix)\b/i
/** "Scratch that, it did not go out. Ships tomorrow." takes back a shipping notice. */
export const SHIP_RETRACTED = /\b(?:(?:did not|didn'?t|have not|haven'?t|never) sen[dt] (?:the |any |a |you (?:the |a |any )?)?(?:product|parcel|package|box|samples?|anything)|not even (?:a |the )?(?:product|parcel|package) (?:was |has been )?(?:shipped|sent)|no (?:product|parcel|package) (?:was |has been |is )?(?:shipped|sent)|not shipped yet|not yet shipped|(?:hasn'?t|has not|haven'?t|didn'?t|did not|never) (?:actually )?(?:shipped|ship|gone? out|been (?:shipped|sent|dispatched)|left)|(?:it|they|that|the (?:parcel|package|box|order|product)) didn'?t go out|not (?:actually )?(?:shipped|dispatched|gone out|been sent)\b[^.!?\n]{0,20}\byet)\b/i
function applyQualifiers(signals: Set<Signal>, body: string): void {
  if (signals.has('payment_sent') && /\bsent (?:\w+ ){0,3}invoice\b/i.test(body) && !/\b(?:paid|payment|deposit|wired?|transferr?ed|funds|processed|released|settled)\b|\$\s?\d/i.test(body)) signals.delete('payment_sent')
  // "sorry, ignore that last one, it's some scam thing I meant to forward": the word is about someone else's email
  // impatience with the process ("this is getting a bit ridiculous, please send the contract") is not abuse
  if (signals.has('hostile') && /\b(?:this|it|that|the (?:process|situation|delay|wait|back and forth))\b (?:\w+ ){0,3}?(?:a bit |a little |getting |quite |really |becoming |slightly |kind of )*ridiculous\b/i.test(body)) {
    const rest = body.replace(/\bridiculous\b/gi, ' ')
    if (!RULES.some(([name, re]) => name === 'hostile' && re.test(rest))) signals.delete('hostile')
  }
  // a courier's proof of delivery ("signed by M. COOK") names no signer for the agreement
  if (signals.has('hostile') && /\b(?:sorry|apologies|ignore (?:that|the) last|meant to (?:fwd|forward|send))\b/i.test(body) && /\b(?:some|a|that was a|it'?s a|its a|looks like a|phishing) scam\b|\bscam (?:thing|email|message|text)\b|\bphishing\b/i.test(body) && !/\byou(?:'re| are| guys| people)?\b[^.?!\n]{0,20}\b(?:scam|fraud)/i.test(body)) signals.delete('hostile')
  // a phone number for the courier is a shipping detail, not a wish to talk
  if (signals.has('call_request') && /\b(?:phone|contact|mobile|telephone|tel\.?) (?:number|no\.?)\b[^.?!\n]{0,30}\b(?:courier|driver|delivery|carrier|dhl|ups|fedex|shipment|shipping|customs|parcel)\b|\b(?:courier|carrier|dhl|ups|fedex|customs|ems|delivery|shipping|driver)\b[^.?!\n]{0,40}\b(?:phone|contact|mobile|telephone) (?:number|no\.?)\b/i.test(body) && !/\b(?:call|zoom|teams|meet(?:ing)?|video chat|hop on)\b/i.test(body)) signals.delete('call_request')
  // "forget the caption, leave it as is": a change asked for and then dropped is not a revision request
  if (signals.has('revision_request') && /\b(?:forget|never ?mind|nvm|scrap|drop|ignore|skip) (?:the|that|my|about the) (?:\w+ ){0,3}(?:caption|change|edit|revision|request|tweak|note|thing)\b|\b(?:leave|keep) it as (?:it )?is\b|\bnot a (?:whole )?(?:new )?revision\b[^.!?\n]{0,40}\b(?:forget|fine|leave)|\bnot a revision request\b/i.test(body)) signals.delete('revision_request')
  // "will Maya sign our agreement template (attached again)?": the attachment is their contract, not a brief
  if (signals.has('attachment') && !signals.has('brief_sent') && !signals.has('contract_signed') && !signals.has('contract_sent')
    && /[^.!?\n]*\b(?:contract|agreement)\b[^.!?\n]{0,60}\battach|[^.!?\n]*\battach[^.!?\n]{0,60}\b(?:contract|agreement)\b/i.test(body) && !/\bbrief\b[^.!?\n]{0,40}\battach|\battach[^.!?\n]{0,40}\bbrief\b/i.test(body)) signals.add('contract_sent')
  // "did the deposit and signed contract show up?" asks about a signature already reported
  if (signals.has('contract_signed')) {
    const ASKS = /[^.!?\n]*\b(?:did|has|have)\b[^.!?\n]{0,60}\bsigned (?:contract|agreement|copy|paperwork)\b[^.!?\n]{0,40}\b(?:show(?:n)? up|arrived?|come through|landed?|reach(?:ed)? you|received?)\b[^.!?\n]*\??/gi
    if (ASKS.test(body) && !/\bsign/i.test(body.replace(ASKS, ' '))) signals.delete('contract_signed')
  }
  // asking whether an earlier change request got through is not a second request
  if (signals.has('revision_request') && /\b(?:the|that) (?:change|edit|fix|tweak|line)s? (?:i|we) (?:asked for|requested|mentioned|sent)\b|\bdid (?:that|it|my (?:note|change|request)) get (?:passed|sent|through)\b|\bstill needs the (?:change|edit|fix)\b/i.test(body) && !/\b(?:also|another|one more|in addition|plus)\b/i.test(body)) signals.delete('revision_request')
  if (signals.has('content_approved') && CONDITIONAL_APPROVAL.test(body)) { signals.delete('content_approved'); signals.add('stall') }
  // "I think the video is approved? Checking with my boss.": not an approval yet
  if (signals.has('content_approved') && /\bi (?:think|believe|assume|guess)\b[^.!?\n]{0,40}\bapproved\b|\bapproved\s*\?|\b(?:not sure|unsure|checking|need to check|will check|double[- ]check\w*|have to check|let me check)\b[^.!?\n]{0,40}\b(?:approved|approval|signed off)\b|\b(?:approved|approval)\b[^.!?\n]{0,6}[.?]\s*(?:checking|let me check|will confirm|need to confirm|confirming)\b/i.test(body)) { signals.delete('content_approved'); signals.add('stall') }
  // a payment that came back, or is only asked about, has not been made
  if (signals.has('payment_sent') && (/\b(?:returned|bounced|failed|rejected|declined|reversed|refused|sent back|kicked back|did(?:n'?t| not) go through|has(?:n'?t| not) gone through|was(?:n'?t| not) processed)\b/i.test(body)
    || (/^\W*(?:have|did|has|can|could) (?:you|u|she|maya)\b[^.!?\n]{0,40}\b(?:received?|got|get|gotten|see|seen|confirm)\b[^.!?\n]*\?/i.test(body.trim()) && !/\b(?:we|i|finance|accounts)(?:'ve| have)? (?:just |already |now )?(?:sent|paid|wired|transferred|released)\b/i.test(body))
    // "We paid $700. Wait, no, $70. Typo.": the amount is in doubt, so nothing is recorded
    || (/\b(?:wait|oops|correction|typo|scratch that|i mean|i meant|sorry,? (?:no|i meant))\b/i.test(body) && new Set((body.match(/\$\s?\d[\d,]*(?:\.\d\d)?/g) ?? []).map(x => x.replace(/[^\d.]/g, ''))).size >= 2))) signals.delete('payment_sent')
  if (signals.has('content_approved') && ONE_MORE_CHANGE.test(body)) signals.add('revision_request')
  if (SHIP_RETRACTED.test(body)) signals.delete('product_shipped')
  if (signals.has('product_shipped')) {
    const about = body.split(/(?<=[.!?])\s+|\n+/).filter(s => /\b(?:ship(?:ped|ping|ment)?|sent|dispatch(?:ed)?|posted|went out|on its way|tracking|picked up|mailed)\b/i.test(s))
    if (about.length && about.every(s => /\?\s*$/.test(s) || /^\s*if not\b/i.test(s))) signals.delete('product_shipped')
  }
}

/** Signals that end or change a deal. On these the rules and the trained reader must agree; otherwise a person looks. */
const FINAL: Signal[] = ['cancel', 'unsubscribe', 'change_terms']
/**
 * Rule hits the trained reader may overrule. Leaving each author out in turn, dropping a rule hit it scored
 * below 0.1 was right 6 times in 7 for revision requests and wrong more often than right for every other signal.
 */
const DROPPABLE: Signal[] = ['revision_request']
/** Wording that leaves no doubt a change to the content is being asked for. */
const STRONG_REVISION = /\b(?:(?:hook|intro|opening|caption|audio|pacing) (?:is|feels|seems) (?:\w+ ){0,2}?(?:weak|off|flat|slow|wrong)|needs? (?:a |one |another )(?:change|fix|edit|tweak|correction) (?:to|on|in)\b|open (?:on|with) the \w+,? not\b|(?:have|has|need|needs|want|wants|request\w*|asking for|here (?:is|are)) (?:[\w-]+ ){0,3}?(?:round of (?:changes|revisions|edits|feedback)|revisions?\b|changes\b|edits\b|tweaks?\b)|please (?:move|fix|change|crop|re-?shoot|redo|re-?edit|swap|cut|trim)|can (?:she|maya|you) (?:redo|re-?shoot|re-?edit|swap|fix|change))/i
const ADD = 0.5
const DROP = 0.1
const FINAL_KEEP = 0.3
const FINAL_SUSPECT = 0.7

/**
 * Inside a thread the trained reader (src/reader/learned.ts) checks the rules: it adds signals the rules missed
 * and drops ones it is sure are not there. `contested` lists deal-ending signals the two disagree on.
 */
export function readSignals(body: string, full: string, phase: 'negotiating' | 'agreed' = 'agreed', inThread = false): SignalRead & { contested: Signal[] } {
  const rules = readSignalsByRules(body, full, phase)
  const p = inThread ? predictSignals(full, phase, rules.signals) : null
  if (!p) return { ...rules, contested: [], partialPayment: rules.signals.includes('payment_sent') && isPartialPayment(despell(body)) }
  const signals = new Set(rules.signals)
  const contested: Signal[] = []
  for (const s of LEARNED_SIGNALS) {
    const prob = p[s]
    if (prob === undefined) continue
    if (FINAL.includes(s)) {
      if (s === 'change_terms' && phase !== 'agreed') continue
      if (signals.has(s) ? prob < FINAL_KEEP : prob >= FINAL_SUSPECT) { signals.delete(s); contested.push(s) }
    } else if (prob >= ADD) signals.add(s)
    else if (prob < DROP && DROPPABLE.includes(s) && !STRONG_REVISION.test(body)) signals.delete(s)
  }
  // the trained reader alone may not report money as sent when no sentence says so outright
  if (signals.has('payment_sent') && !rules.signals.includes('payment_sent')) {
    const says = body.split(/(?<=[.!?])\s+|\n/).some(x => !/\?\s*$/.test(x) && !/\b(?:not|n't|never|nothing|without|until|no invoice|before we|once we|pays? only)\b/i.test(x)
      && /\b(?:paid|sent|wired|transferred|remitted|settled|processed|released|initiated|went (?:out|through)|gone (?:out|through)|cleared|done|made|pushed|submitted|scheduled|approved|left (?:our|the|my) (?:account|bank)|has left|debited|pagad[oa]s?|pagamos|pagu[eé]|transferencia|transferido|bezahlt|[uü]berwiesen|pay[eé]e?|vir[eé]|pagato|bonifico|betaald|overgemaakt|on (?:its|the) way|in (?:today'?s|this week'?s|the next) (?:run|batch))\b/i.test(x))
    const unpaid = /\b(?:not|n't|no|without|nothing|until|only against)\b[^.?!\n]{0,40}\b(?:invoice|paid|pays?|payment|received|money)\b|\b(?:invoice|payment|money)\b[^.?!\n]{0,30}\b(?:not|n't|never|nothing)\b/i.test(body)
    if (!says && unpaid) signals.delete('payment_sent')
  }
  // nor may it report anything as done from a sentence that says it was not
  const NEG_EVENT: Partial<Record<Signal, RegExp>> = {
    content_approved: /(?:\bnot\b|n't\b|\b(?:cannot|unable to|never|nobody)\b)[^.?!\n,;]{0,25}\bapprov/i,
    payment_sent: /(?:\bnot\b|n't\b|\bnever\b)[^.?!\n,;]{0,15}\b(?:sent|paid|wired|transferred|gone (?:out|through)|processed)\b/i,
    brief_sent: /\bbrief\b[^.?!\n,;]{0,20}(?:\bnot\b|n't\b|\bnever\b)|(?:\bnot\b|n't\b|\bnever\b)[^.?!\n,;]{0,20}\b(?:sent|ready|finished|done)\b[^.?!\n,;]{0,15}\bbrief\b/i,
    product_shipped: /(?:\bnot\b|n't\b|\bnever\b)[^.?!\n,;]{0,15}\b(?:shipped|sent|dispatched|posted|gone out)\b/i,
    contract_signed: /(?:\bnot\b|n't\b|\b(?:never|nobody)\b)[^.?!\n,;]{0,15}\b(?:signed|countersigned)\b/i,
  }
  const plain = body.replace(/\b(?:can'?t|cannot|couldn'?t) (?:wait|thank you enough|be (?:happier|better))\b|\bnot only\b|\b(?:why|no reason) not\b/gi, ' ')
  for (const [sig, re] of Object.entries(NEG_EVENT) as [Signal, RegExp][]) {
    if (signals.has(sig) && !rules.signals.includes(sig) && re.test(plain)) signals.delete(sig)
  }
  // the same consistency rules as the hand-written reader
  if (signals.has('hostile') || signals.has('unsubscribe')) { signals.delete('stall'); signals.delete('handoff'); signals.delete('revision_request') }
  applyQualifiers(signals, body)
  if (signals.has('revision_request')) signals.delete('content_approved')
  if (signals.size > (signals.has('non_english') ? 2 : 1)) signals.delete('thanks')
  return { signals: [...signals], provides: rules.provides, contested, partialPayment: signals.has('payment_sent') && isPartialPayment(despell(body)) }
}
