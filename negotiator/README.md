# Negotiator

Reads brand emails to a TikTok Shop creator, decides what to do, and writes the reply. This folder holds the core: the reader, the decision engine, the reply writer, and a simulator that plays thousands of brand deals against it.

It is a separate Node 22 service. It shares nothing with the website in the rest of this repository.

```bash
npm install
```

```bash
npm test
```

```bash
npm run sim -- 5000
```

## How it works

One inbound email goes through five steps (`src/agent/pipeline.ts`):

1. **Read.** `src/reader/rules.ts` extracts the terms: videos, live streams, fee, commission, product, usage rights, Spark Ads, exclusivity, revisions, turnaround, payment terms. It also finds questions, scams and text addressed to an AI.
2. **Cross-check.** `src/llm/reader.ts` asks Claude for the same terms, each with the exact words it was read from. `src/reader/reconcile.ts` compares the two readings.
3. **Decide.** `src/engine/engine.ts` picks the action and every number. It is plain code and uses no model.
4. **Write.** `src/writer/render.ts` writes the reply from the decision. `src/writer/answers.ts` answers questions from the creator's saved facts.
5. **Check.** `src/writer/validate.ts` blocks the reply if it contains any figure the engine did not produce.

## What stops mistakes

No reader is perfect, so the design does not depend on one.

- **Ask, don't guess.** A fee for several videos that does not say "per video" or "total", a range, a right with no duration, or two numbers that conflict all become a question to the brand. After two unanswered questions the deal goes to the creator.
- **Two readers must agree.** A value the two readers disagree on becomes a question. A value from the model that it cannot quote word for word from the email is thrown away.
- **Nothing closes on our reading alone.** When a brand's own offer is good enough, the engine writes the full terms back and asks for a yes. A deal is agreed only when the brand says yes to terms we wrote out. A yes that also changes a term is treated as a new offer.
- **Limits are code.** The floor price, the maximum usage period and the other limits in `src/domain/policy.ts` are applied by the engine on every turn. No email text can change them.
- **Text aimed at an AI is removed** before anything is read. Scam emails get no reply.
- **Unknown questions go to the creator.** The writer answers only from saved facts; anything else is listed in `Turn.escalations`.

## The simulator

`sim/run.ts` creates brands with a hidden budget and personality (standard, premium, lowballer, agency, gifted, rights-heavy, vague, one that changes its mind, one that injects instructions, scammers). Each brand writes real emails; the engine sees only the text. The simulator knows what every email meant, so it counts misreads and checks each agreed deal.

```bash
npm run sim -- 5000 1
```

```bash
npm run sim -- 5000 1 --second=0.05
```

```bash
npm run sim -- 3000 1 --set=beta:0.6,maxRounds:4
```

```bash
npm run sim -- 200 1 --show=3
```

The first number is the deal count and the second is the seed. `--second=0.05` adds a simulated second reader that is wrong on 5% of fields. `--set` overrides strategy settings so two policies can be compared on the same brands. `--show` prints transcripts.

The report has five safety counters that must all be 0: policy violations in agreed deals, deals closed on terms the brand did not mean, agreed deals carrying a term the brand did not ask for, scams replied to, and rejections not recognised.

## Measured results

Simulator, default policy, about 50,000 deals across several seeds, with and without the noisy second reader:

| Measure | Result |
| --- | --- |
| All five safety counters | 0 |
| Deals agreed | 57% |
| Deals that were possible at or above the floor, closed | 87% |
| Average price against the rate card | 1.20 (floor 0.85) |
| Share of the brand's true maximum captured | 92% |
| Brand emails per agreed deal | 3.3 |

Reader accuracy on hand-written emails (`test/corpus`, written independently of the reader):

| Set | Emails | Values right | Asked | Missed | Wrong | Invented |
| --- | --- | --- | --- | --- | --- | --- |
| `dev.json` (tuned on) | 50 | 111 | 1 | 0 | 0 | 0 |
| `holdout.json` (tuned on after one blind run) | 50 | 120 | 2 | 0 | 0 | 0 |
| `final.json` (never tuned on) | 60 | 123 | 8 | 9 | 5 | 6 |

Read these honestly:

- The simulator's emails come from a limited set of phrasings and the reader was fixed against them, so its near-100% reading score overstates real accuracy. The simulator proves the safety logic and the negotiation behaviour, not the reader.
- `final.json` is the real measure of the rules reader alone: about 3% of values wrong on emails it has never seen. That is why the second reader and the confirm-back step exist. Do not tune on `final.json`; add new emails to `dev.json` instead.
- The Claude reader has not been run against the live API from this repository yet. It typechecks and its merge logic is tested with a simulated second reader.

```bash
npm run corpus -- test/corpus/final.json --show
```

## Using it

```ts
import { newDeal } from './src/domain/deal.ts'
import { handleInboundWithLlm } from './src/agent/pipeline.ts'

let deal = newDeal('deal-1')
const turn = await handleInboundWithLlm(deal, emailText, creator)
deal = turn.deal            // save this
turn.email                  // reply to send, or null
turn.escalations            // questions only the creator can answer
```

`handleInbound(deal, emailText, creator)` does the same without the model call. Set `ANTHROPIC_API_KEY` for the model reader; `LLM_MODEL` overrides the model.

## Not built yet

Receiving and sending email, storage, an HTTP API, contracts and e-signature, and learning from outcomes. `BUILD_PLAN.md` describes those parts. Where this code differs from that plan (always confirming before closing, two readers, replies written from templates instead of by a model), this code is the current design.
