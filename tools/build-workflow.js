// Builds workflow/lead-qualifier.json from the shared prompt and schema,
// so the n8n workflow and the command-line scorer never drift apart.
// Usage: node tools/build-workflow.js
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SYSTEM_PROMPT, SCORE_SCHEMA, MODEL } from "../src/score.js";

const root = fileURLToPath(new URL("..", import.meta.url));

const normalizeCode = `// Accepts the webhook body (form post or JSON) and returns one clean lead.
const body = $input.first().json.body ?? $input.first().json;
const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());
const email = clean(body.email).toLowerCase();
if (!email.includes("@")) {
  throw new Error("Lead has no valid email");
}
return [{
  json: {
    received_at: new Date().toISOString(),
    name: clean(body.name),
    email,
    company: clean(body.company),
    title: clean(body.title),
    employees: body.employees === undefined || body.employees === "" ? null : Number(body.employees),
    source: clean(body.source) || "website form",
    message: clean(body.message).slice(0, 4000),
  },
}];`;

const buildRequestCode = `// Builds the Claude Messages API request. Prompt and schema come from prompts/scoring-prompt.md.
const SYSTEM_PROMPT = ${JSON.stringify(SYSTEM_PROMPT)};
const SCHEMA = ${JSON.stringify(SCORE_SCHEMA)};
const lead = $input.first().json;
const leadText = [
  "<lead>",
  "Name: " + lead.name,
  "Email: " + lead.email,
  "Company: " + lead.company,
  "Title: " + lead.title,
  "Employees: " + (lead.employees ?? "unknown"),
  "Source: " + lead.source,
  "Message: " + lead.message,
  "</lead>",
].join("\\n");
return [{
  json: {
    request: {
      model: ${JSON.stringify(MODEL)},
      max_tokens: 4000,
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: leadText }],
    },
  },
}];`;

const parseCode = `// Reads Claude's JSON answer, clamps the score and makes the tier follow the rubric.
const lead = $('Normalize lead').first().json;
const res = $input.first().json;
let parsed = null;
let error = "";
if (res.stop_reason === "refusal") error = "model declined";
else if (res.stop_reason === "max_tokens") error = "response cut off";
else {
  try {
    const text = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    parsed = JSON.parse(text);
  } catch (e) {
    error = "unreadable response";
  }
}
const raw = Math.max(0, Math.min(100, Math.round(Number(parsed?.score) || 0)));
const disqualified = Boolean(parsed?.disqualified);
const score = disqualified ? Math.min(raw, 39) : raw;
const tier = disqualified ? "cold" : score >= 70 ? "hot" : score >= 40 ? "warm" : "cold";
return [{
  json: {
    ...lead,
    score,
    tier: error ? "review" : tier,
    disqualified,
    reasons: (parsed?.reasons || []).slice(0, 4).join("; "),
    reply_draft: disqualified ? "" : String(parsed?.reply_draft ?? ""),
    needs_review: Boolean(error),
    error,
    model: res.model || "",
  },
}];`;

const reviewCode = `// Claude call failed after retries. Keep the lead and flag it for a person.
const lead = $('Normalize lead').first().json;
return [{
  json: {
    ...lead,
    score: 0,
    tier: "review",
    disqualified: false,
    reasons: "",
    reply_draft: "",
    needs_review: true,
    error: String($input.first().json.error?.message || $input.first().json.error || "Claude request failed"),
    model: "",
  },
}];`;

const node = (name, type, typeVersion, position, parameters, extra = {}) => ({
  parameters,
  id: crypto.randomUUID(),
  name,
  type,
  typeVersion,
  position,
  ...extra,
});

const nodes = [
  node("Lead webhook", "n8n-nodes-base.webhook", 2, [0, 300], {
    httpMethod: "POST",
    path: "lead",
    responseMode: "responseNode",
    options: {},
  }, { webhookId: crypto.randomUUID() }),
  node("Normalize lead", "n8n-nodes-base.code", 2, [220, 300], { jsCode: normalizeCode }, { onError: "continueErrorOutput" }),
  node("Reject bad lead", "n8n-nodes-base.respondToWebhook", 1.1, [440, 500], {
    respondWith: "json",
    responseBody: '={{ JSON.stringify({ received: false, error: "A valid email is required" }) }}',
    options: { responseCode: 400 },
  }),
  node("Build Claude request", "n8n-nodes-base.code", 2, [440, 300], { jsCode: buildRequestCode }),
  node("Score with Claude", "n8n-nodes-base.httpRequest", 4.2, [660, 300], {
    method: "POST",
    url: "https://api.anthropic.com/v1/messages",
    authentication: "genericCredentialType",
    genericAuthType: "httpHeaderAuth",
    sendHeaders: true,
    headerParameters: {
      parameters: [
        { name: "anthropic-version", value: "2026-10-21" },
        { name: "anthropic-beta", value: "server-side-fallback-2026-07-01" },
        { name: "content-type", value: "application/json" },
      ],
    },
    sendBody: true,
    specifyBody: "json",
    jsonBody: "={{ JSON.stringify($json.request) }}",
    options: { timeout: 120000 },
  }, {
    credentials: { httpHeaderAuth: { id: "REPLACE_ME", name: "Anthropic API key (x-api-key header)" } },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 3000,
    onError: "continueErrorOutput",
  }),
  node("Parse score", "n8n-nodes-base.code", 2, [880, 220], { jsCode: parseCode }),
  node("Flag for review", "n8n-nodes-base.code", 2, [880, 420], { jsCode: reviewCode }),
  node("Reply to form", "n8n-nodes-base.respondToWebhook", 1.1, [1100, 300], {
    respondWith: "json",
    responseBody: "={{ JSON.stringify({ received: true, tier: $json.tier }) }}",
    options: {},
  }),
  node("Log to Google Sheets", "n8n-nodes-base.googleSheets", 4.5, [1320, 300], {
    operation: "append",
    documentId: { __rl: true, mode: "url", value: "https://docs.google.com/spreadsheets/d/REPLACE_ME" },
    sheetName: { __rl: true, mode: "name", value: "Leads" },
    columns: { mappingMode: "autoMapInputData", value: {}, matchingColumns: [], schema: [] },
    options: {},
  }, {
    credentials: { googleSheetsOAuth2Api: { id: "REPLACE_ME", name: "Google Sheets account" } },
  }),
  node("Hot or needs review?", "n8n-nodes-base.if", 2, [1540, 300], {
    conditions: {
      options: { caseSensitive: true, leftValue: "", typeValidation: "loose" },
      conditions: [
        { id: crypto.randomUUID(), leftValue: "={{ $json.tier }}", rightValue: "hot", operator: { type: "string", operation: "equals" } },
        { id: crypto.randomUUID(), leftValue: "={{ $json.tier }}", rightValue: "review", operator: { type: "string", operation: "equals" } },
      ],
      combinator: "or",
    },
    options: {},
  }),
  node("Alert Slack", "n8n-nodes-base.slack", 2.2, [1760, 220], {
    select: "channel",
    channelId: { __rl: true, mode: "name", value: "#hot-leads" },
    text: "={{ $json.tier === 'review' ? ':warning: Lead needs a manual look: ' + $json.name + ' (' + $json.email + '). ' + $json.error : ':fire: Hot lead (' + $json.score + '/100): ' + $json.name + ', ' + $json.title + ' at ' + $json.company + '\\n>' + $json.message + '\\n*Why:* ' + $json.reasons + '\\n*Draft reply:*\\n' + $json.reply_draft }}",
    otherOptions: {},
  }, {
    credentials: { slackApi: { id: "REPLACE_ME", name: "Slack account" } },
  }),
];

const link = (to) => ({ node: to, type: "main", index: 0 });
const connections = {
  "Lead webhook": { main: [[link("Normalize lead")]] },
  "Normalize lead": { main: [[link("Build Claude request")], [link("Reject bad lead")]] },
  "Build Claude request": { main: [[link("Score with Claude")]] },
  "Score with Claude": { main: [[link("Parse score")], [link("Flag for review")]] },
  "Parse score": { main: [[link("Reply to form")]] },
  "Flag for review": { main: [[link("Reply to form")]] },
  "Reply to form": { main: [[link("Log to Google Sheets")]] },
  "Log to Google Sheets": { main: [[link("Hot or needs review?")]] },
  "Hot or needs review?": { main: [[link("Alert Slack")], []] },
};

const workflow = {
  name: "Lead qualifier with Claude",
  nodes,
  connections,
  settings: { executionOrder: "v1" },
  pinData: {},
  active: false,
};

mkdirSync(`${root}/workflow`, { recursive: true });
writeFileSync(`${root}/workflow/lead-qualifier.json`, JSON.stringify(workflow, null, 2) + "\n");
console.log(`Wrote workflow/lead-qualifier.json (${nodes.length} nodes)`);
