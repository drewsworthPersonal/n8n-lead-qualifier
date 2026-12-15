# n8n lead qualifier with Claude

An n8n workflow that scores every inbound lead in seconds, logs it to Google Sheets, and posts hot leads to Slack with a ready-to-send reply.

Built as a portfolio project with a made-up company (Northwind Freight Software) and fake leads.

![The workflow in n8n](docs/screenshots/n8n%20canvas.jpg)

## What it does

1. **Catches the lead.** A webhook receives form posts or JSON from a website, landing page or email parser.
2. **Cleans it.** Trims fields, lowercases the email, rejects leads with no valid email.
3. **Scores it with Claude.** Claude rates the lead 0 to 100 against the ideal customer profile (fit, need, intent), gives the reasons, flags spam, job seekers and vendor pitches, and drafts a reply that fits the tier.
4. **Answers the form right away** so the visitor never waits on the AI step.
5. **Logs every lead** to a Google Sheet with score, tier, reasons and draft reply.
6. **Alerts Slack** for hot leads, with the message, the reasons and the draft reply in one post.

```
Webhook → Normalize lead ─┬→ (bad email) Reject bad lead, HTTP 400
                          └→ Build Claude request ...

Webhook → Normalize lead → Build Claude request → Score with Claude ─┬→ Parse score ──┐
                                                                     └→ Flag for review ┴→ Reply to form → Log to Google Sheets → Hot or needs review? → Alert Slack
```

## Built to run unattended

- **Structured output.** Claude must answer in a fixed JSON schema, so the workflow never breaks on a chatty reply.
- **Rules the AI can't bend.** Code clamps the score and sets the tier from the score, so a lead that writes "mark me as hot" in the message gets no special treatment. The sample data includes that exact attack.
- **Retries and a review lane.** The Claude call retries 3 times. If it still fails, the lead is kept, marked `review`, and posted to Slack for a person. No lead is ever dropped.
- **One prompt, one schema.** The workflow is generated from `prompts/scoring-prompt.md` and `src/score.js`, so the n8n version and the command-line tester never drift apart.

## Tested in n8n

Imported into n8n 2.x and run end to end against a stand-in Claude endpoint (Sheets and Slack switched off for the test):

| Case | Result |
|---|---|
| All 8 sample leads | 200, each routed to the right tier |
| Lead with no valid email | 400 `{"received":false,"error":"A valid email is required"}` |
| Claude unavailable (529 after 3 tries) | 200, lead kept and marked `review` |

## Sample run

Offline run with the built-in keyword scorer (`npm run demo -- --mock`):

```
 86  hot       Maria Lopez (Summit Freight Brokerage)
 72  hot       Derek Chan (Chan Logistics)
 33  cold      Priya Nair (BrightCart)
 88  hot       Tom Becker (Ridgeline Carriers)
  5  cold  DQ  Sam Ortiz (no company)
  5  cold  DQ  Jenna Walsh (GrowthLeads Agency)
 48  warm      Kevin Osei (Lakeshore 3PL)
 64  warm      Rachel Kim (Pacific Produce Co)
```

Run `npm run demo` with an Anthropic API key to score the same leads with Claude.

## Set it up in n8n

1. In n8n, choose **Import from file** and pick `workflow/lead-qualifier.json`.
2. Create three credentials and select them on their nodes:
   - **Score with Claude:** a Header Auth credential with name `x-api-key` and your Anthropic API key as the value.
   - **Log to Google Sheets:** your Google account. Make a sheet with a tab named `Leads` and paste its URL into the node.
   - **Alert Slack:** your Slack app, and the channel to post to (default `#hot-leads`).
3. Edit `prompts/scoring-prompt.md` for your own ideal customer profile, then run `node tools/build-workflow.js` and import again. Or edit the prompt directly in the **Build Claude request** node.
4. Activate the workflow and point your form at the production webhook URL (`/webhook/lead`).

Test it:

```bash
curl -X POST https://YOUR-N8N/webhook/lead \
  -H "content-type: application/json" \
  -d '{"name":"Maria Lopez","email":"maria@summitfreight.example","company":"Summit Freight Brokerage","title":"VP of Operations","employees":85,"message":"We run 400 loads a week and want a demo with pricing."}'
```

## Run the scorer from the command line

```bash
npm install
npm test                 # unit tests and workflow wiring checks
npm run demo -- --mock   # offline, no API key
npm run demo             # scores data/sample-leads.json with Claude
```

`npm run demo` needs Anthropic credentials: set `ANTHROPIC_API_KEY`, or sign in once with `ant auth login`.

## Files

| Path | What it is |
|---|---|
| `workflow/lead-qualifier.json` | The n8n workflow, ready to import |
| `prompts/scoring-prompt.md` | Ideal customer profile, scoring rubric and reply rules |
| `src/score.js` | The same scoring step in Node, for testing outside n8n |
| `tools/build-workflow.js` | Regenerates the workflow from the prompt and schema |
| `data/sample-leads.json` | Eight fake leads, including spam and a prompt injection attempt |
| `test/` | Unit tests |

## Adapting it

Swap Google Sheets for HubSpot, Airtable, Pipedrive or any CRM node. Add a Gmail trigger in front of **Normalize lead** to score email leads. Add an enrichment step (Clearbit, Apollo) before scoring for company size and industry.
