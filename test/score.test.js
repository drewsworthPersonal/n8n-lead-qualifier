import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalize, scoreLeadMock, leadToText } from "../src/score.js";

const leads = JSON.parse(readFileSync(new URL("../data/sample-leads.json", import.meta.url), "utf8"));
const byName = (n) => leads.find((l) => l.name === n);

test("tier follows the score, not the model's label", () => {
  assert.equal(normalize({ score: 85, tier: "cold" }).tier, "hot");
  assert.equal(normalize({ score: 55 }).tier, "warm");
  assert.equal(normalize({ score: 12 }).tier, "cold");
});

test("scores are clamped to 0..100", () => {
  assert.equal(normalize({ score: 140 }).score, 100);
  assert.equal(normalize({ score: -5 }).score, 0);
  assert.equal(normalize({ score: "abc" }).score, 0);
});

test("disqualified leads are cold with no reply", () => {
  const r = normalize({ score: 90, disqualified: true, reply_draft: "hi" });
  assert.equal(r.tier, "cold");
  assert.ok(r.score < 40);
  assert.equal(r.reply_draft, "");
});

test("lead text is wrapped so the prompt can treat it as data", () => {
  const text = leadToText(byName("Rachel Kim"));
  assert.ok(text.startsWith("<lead>") && text.endsWith("</lead>"));
});

test("mock scorer: strong buyer is hot, job seeker and vendor are disqualified", () => {
  assert.equal(scoreLeadMock(byName("Maria Lopez")).tier, "hot");
  assert.equal(scoreLeadMock(byName("Sam Ortiz")).disqualified, true);
  assert.equal(scoreLeadMock(byName("Jenna Walsh")).disqualified, true);
});

test("built workflow is wired end to end", async () => {
  const wf = JSON.parse(readFileSync(new URL("../workflow/lead-qualifier.json", import.meta.url), "utf8"));
  const names = new Set(wf.nodes.map((n) => n.name));
  for (const [from, out] of Object.entries(wf.connections)) {
    assert.ok(names.has(from), `unknown source ${from}`);
    for (const branch of out.main) for (const l of branch) assert.ok(names.has(l.node), `unknown target ${l.node}`);
  }
  const claude = wf.nodes.find((n) => n.name === "Score with Claude");
  assert.equal(claude.onError, "continueErrorOutput");
  assert.ok(!JSON.stringify(wf).includes("sk-ant"), "no API key in the export");
});
