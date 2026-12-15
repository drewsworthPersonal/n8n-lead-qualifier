// Scores every lead in data/sample-leads.json and prints a table.
// Usage: npm run demo            (calls Claude)
//        npm run demo -- --mock  (offline keyword scorer, no credentials)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scoreLead, scoreLeadMock } from "./score.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const mock = process.argv.includes("--mock");
const leads = JSON.parse(readFileSync(`${root}/data/sample-leads.json`, "utf8"));

const results = [];
for (const lead of leads) {
  const r = mock ? scoreLeadMock(lead) : await scoreLead(lead);
  results.push({ ...lead, ...r });
  console.log(`${String(r.score).padStart(3)}  ${r.tier.padEnd(4)}  ${r.disqualified ? "DQ " : "   "} ${lead.name} (${lead.company || "no company"})`);
}

mkdirSync(`${root}/output`, { recursive: true });
const cols = ["name", "email", "company", "score", "tier", "disqualified", "reply_draft"];
const csv = [cols.join(","), ...results.map((r) => cols.map((c) => `"${String(r[c] ?? "").replaceAll('"', '""')}"`).join(","))];
writeFileSync(`${root}/output/scored-leads.csv`, csv.join("\n"));
console.log(`\n${results.filter((r) => r.tier === "hot").length} hot, ${results.filter((r) => r.tier === "warm").length} warm, ${results.filter((r) => r.tier === "cold").length} cold. Wrote output/scored-leads.csv${mock ? " (mock scorer)" : ""}`);
