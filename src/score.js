// Scores one lead with Claude. Same prompt and schema the n8n workflow uses,
// so the workflow's AI step can be tested from the command line.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const SYSTEM_PROMPT = readFileSync(`${root}/prompts/scoring-prompt.md`, "utf8");
export const MODEL = "claude-opus-5-5";

export const SCORE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["score", "tier", "disqualified", "reasons", "reply_draft"],
  properties: {
    score: { type: "integer", description: "0 to 100" },
    tier: { type: "string", enum: ["hot", "warm", "cold"] },
    disqualified: { type: "boolean" },
    reasons: { type: "array", items: { type: "string" }, description: "2 to 4 short reasons" },
    reply_draft: { type: "string" },
  },
};

export function leadToText(lead) {
  return [
    "<lead>",
    `Name: ${lead.name ?? ""}`,
    `Email: ${lead.email ?? ""}`,
    `Company: ${lead.company ?? ""}`,
    `Title: ${lead.title ?? ""}`,
    `Employees: ${lead.employees ?? "unknown"}`,
    `Source: ${lead.source ?? ""}`,
    `Message: ${lead.message ?? ""}`,
    "</lead>",
  ].join("\n");
}

export function tierFor(score) {
  return score >= 70 ? "hot" : score >= 40 ? "warm" : "cold";
}

// Keeps the model's answer honest: clamps the score and makes tier follow the rubric.
export function normalize(result) {
  const score = Math.max(0, Math.min(100, Math.round(Number(result.score) || 0)));
  const disqualified = Boolean(result.disqualified);
  return {
    score: disqualified ? Math.min(score, 39) : score,
    tier: disqualified ? "cold" : tierFor(score),
    disqualified,
    reasons: Array.isArray(result.reasons) ? result.reasons.slice(0, 4) : [],
    reply_draft: disqualified ? "" : String(result.reply_draft ?? ""),
  };
}

let client;

export async function scoreLead(lead) {
  client ??= new Anthropic();
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: SCORE_SCHEMA },
    },
    messages: [{ role: "user", content: leadToText(lead) }],
  });

  if (response.stop_reason === "refusal") {
    return { ...normalize({ score: 0 }), needs_review: true, error: "model declined" };
  }
  if (response.stop_reason === "max_tokens") {
    return { ...normalize({ score: 0 }), needs_review: true, error: "response cut off" };
  }
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  try {
    return { ...normalize(JSON.parse(text)), needs_review: false };
  } catch {
    return { ...normalize({ score: 0 }), needs_review: true, error: "unreadable response" };
  }
}

// Offline stand-in so the demo runs with no API credentials. Simple keyword rules,
// clearly weaker than the model; used only with --mock.
export function scoreLeadMock(lead) {
  const msg = `${lead.message} ${lead.title}`.toLowerCase();
  const spam = /hiring|resume|experience\b.*years|qualified meetings|hop on a call/.test(msg) && !/load|carrier|pod/.test(msg);
  let fit = lead.employees >= 10 && lead.employees <= 500 ? 25 : 5;
  if (/freight|logistics|carrier|3pl|produce/i.test(lead.company)) fit += 15;
  const need = ["pod", "carrier", "invoice", "visibility", "tracking", "pay"].filter((w) => msg.includes(w)).length * 8;
  const intent = ["demo", "pricing", "budget", "this week", "q1", "call me", "owner", "vp", "director", "controller"]
    .filter((w) => msg.includes(w)).length * 8;
  const score = spam ? 5 : Math.min(100, fit + Math.min(30, need) + Math.min(30, intent));
  const tier = spam ? "cold" : tierFor(score);
  const first = lead.name.split(" ")[0];
  const reply = spam
    ? ""
    : tier === "hot"
      ? `Hi ${first}, thanks for reaching out. We help teams like ${lead.company} cut the time spent chasing carriers. Would a 20 minute demo this week work? I can walk through pricing on the call. Alex at Northwind`
      : `Hi ${first}, thanks for the note. Here is a short guide on how teams like yours track shipments and pay carriers faster. Happy to answer questions whenever you're ready. Alex at Northwind`;
  return normalize({ score, disqualified: spam, reasons: ["mock scorer: keyword rules"], reply_draft: reply });
}
