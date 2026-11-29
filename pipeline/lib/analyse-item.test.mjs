import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseItem, failedItemAction } from "./analyse-item.js";

const TEXT = "APRA has written to all regulated entities setting out its expectations for the use of artificial intelligence. Boards remain accountable for AI risk and must ensure appropriate oversight of models used in decision-making.";
const source = { name: "APRA", authority: "official", jurisdiction: "AU-federal" };
const item = { id: "abc", sourceId: "apra", url: "https://apra.gov.au/x", title: "AI letter", publishedAt: "2026-11-20T00:00:00Z", text: TEXT, textSha256: "h", textSource: "article" };

const reply = (o) => ({ text: JSON.stringify({ is_ai_governance: true, headline: "APRA sets AI expectations", summary: "S", why_it_matters: "W", theme: "regulator-guidance", audiences: ["boards"], au_relevance: 3, significance: 4, is_consultation: false, closing_date: "2027-01-31", dates_mentioned: [], ...o }) });
const fakeAi = (replies) => {
  let i = 0;
  return { calls: () => i, models: { generateContent: async () => replies[Math.min(i++, replies.length - 1)] } };
};
const GOOD = [
  { text: "setting out its expectations for the use of artificial intelligence", supports: "summary" },
  { text: "Boards remain accountable for AI risk and must ensure appropriate oversight", supports: "why_it_matters" },
];
const BAD = [{ text: "APRA has banned the use of AI by banks entirely", supports: "summary" }];

test("grounded first time → summarised with quotes and provenance", async () => {
  const ai = fakeAi([reply({ quotes: GOOD })]);
  const r = await analyseItem(ai, { source, item, chain: ["m"] });
  assert.equal(r.record.status, "summarised");
  assert.equal(r.calls, 1);
  assert.equal(r.record.quotes.length, 2);
  assert.equal(r.record.provenance.model, "m");
  assert.equal(r.record.classification.significance, 4);
});

test("ungrounded, then grounded on retry → summarised after 2 calls", async () => {
  const ai = fakeAi([reply({ quotes: BAD }), reply({ quotes: GOOD })]);
  const r = await analyseItem(ai, { source, item, chain: ["m"] });
  assert.equal(r.record.status, "summarised");
  assert.equal(r.calls, 2);
  assert.equal(r.record.provenance.attempts, 2);
});

test("ungrounded twice → headline-only with NO generated text or dates kept", async () => {
  const ai = fakeAi([reply({ quotes: BAD, summary: "Fabricated claim" })]);
  const r = await analyseItem(ai, { source, item, chain: ["m"] });
  assert.equal(r.record.status, "headline-only");
  assert.equal(r.record.reason, "grounding-failed");
  const json = JSON.stringify(r.record);
  assert.ok(!json.includes("Fabricated claim"));
  assert.ok(!json.includes("banned"));
  assert.equal(r.record.classification.closing_date, null);
  assert.equal(r.record.summary, undefined);
});

test("irrelevant and empty-text items", async () => {
  const irrelevant = await analyseItem(fakeAi([{ text: JSON.stringify({ is_ai_governance: false, headline: "", summary: "", why_it_matters: "", quotes: [], theme: "news-commentary", audiences: [], au_relevance: 0, significance: 1, is_consultation: false }) }]), { source, item, chain: ["m"] });
  assert.equal(irrelevant.record.status, "irrelevant");
  const empty = await analyseItem(fakeAi([]), { source, item: { ...item, text: "" }, chain: ["m"] });
  assert.equal(empty.record.status, "unvetted"); // never published
  assert.equal(empty.calls, 0);
});

test("model failure → no record (retried next run), quota flag propagated", async () => {
  const ai = { models: { generateContent: async () => { throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 }); } } };
  const r = await analyseItem(ai, { source, item, chain: ["m"] });
  assert.equal(r.record, null);
  assert.equal(r.quotaExhausted, true);
});

test("dates without a verbatim quote stating them are dropped even when the summary is grounded", async () => {
  const text = `${TEXT} Submissions close on 30 January 2027 and the standard commences on 1 July 2027.`;
  const ai = fakeAi([
    reply({
      quotes: GOOD,
      is_consultation: true,
      closing_date: "2027-01-31", // invented (source says 30 January)
      closing_date_quote: "Submissions close on 30 January 2027",
      dates_mentioned: [
        { date: "2027-07-01", what: "Standard commences", quote: "the standard commences on 1 July 2027" },
        { date: "2027-03-01", what: "Invented milestone", quote: "a milestone in March 2027" },
      ],
    }),
  ]);
  const r = await analyseItem(ai, { source, item: { ...item, text }, chain: ["m"] });
  assert.equal(r.record.status, "summarised");
  assert.equal(r.record.classification.closing_date, null);
  assert.deepEqual(r.record.dates_mentioned.map((d) => d.date), ["2027-07-01"]);

  const ok = await analyseItem(fakeAi([reply({ quotes: GOOD, closing_date: "2027-01-30", closing_date_quote: "Submissions close on 30 January 2027" })]), { source, item: { ...item, text }, chain: ["m"] });
  assert.equal(ok.record.classification.closing_date, "2027-01-30");
});

test("every real request counts against the budget, fallbacks included", async () => {
  let n = 0;
  const ai = {
    models: {
      generateContent: async ({ model }) => {
        n++;
        if (model === "gone") throw Object.assign(new Error("not found"), { status: 404 });
        return reply({ quotes: GOOD });
      },
    },
  };
  const r = await analyseItem(ai, { source, item, chain: ["gone", "m"] });
  assert.equal(r.record.status, "summarised");
  assert.equal(r.calls, 2);
  assert.equal(n, 2);

  n = 0;
  const capped = await analyseItem(ai, { source, item, chain: ["gone", "m"], budget: 1 });
  assert.equal(capped.record, null);
  assert.equal(capped.calls, 1);
  assert.equal(n, 1);
});

test("#21: 503 retries count against retryBudget (not budget), and grounding retry skips broken models", async () => {
  const callsByModel = new Map();
  let mReplies = [reply({ quotes: GOOD })];
  let mi = 0;
  const ai = {
    models: {
      generateContent: async ({ model }) => {
        callsByModel.set(model, (callsByModel.get(model) || 0) + 1);
        if (model.startsWith("busy")) throw Object.assign(new Error("high demand"), { status: 503 });
        return mReplies[Math.min(mi++, mReplies.length - 1)];
      },
    },
  };

  // budget: 1 still succeeds when the lead model 503s and the fallback succeeds.
  const ok = await analyseItem(ai, { source, item, chain: ["busy", "m"], budget: 1, retryBudget: 1 });
  assert.equal(ok.record.status, "summarised");
  assert.equal(ok.calls, 1);
  assert.equal(ok.retries, 1);

  // Corrective grounding retry goes straight to "m" instead of re-hitting "busy".
  callsByModel.clear();
  mReplies = [reply({ quotes: BAD }), reply({ quotes: GOOD })];
  mi = 0;
  const retried = await analyseItem(ai, { source, item, chain: ["busy", "m"], budget: 2, retryBudget: 1 });
  assert.equal(retried.record.status, "summarised");
  assert.equal(retried.calls, 2);
  assert.equal(retried.retries, 1);
  assert.equal(callsByModel.get("busy"), 1);
  assert.equal(callsByModel.get("m"), 2);

  // Sustained 503s stop once retryBudget is exhausted without calling later models.
  callsByModel.clear();
  const capped = await analyseItem(ai, { source, item, chain: ["busy1", "busy2", "m"], budget: 5, retryBudget: 1 });
  assert.equal(capped.record, null);
  assert.equal(capped.calls, 0);
  assert.equal(capped.retries, 2);
  assert.equal(capped.retryBudgetExhausted, true);
  assert.equal(callsByModel.get("m"), undefined);
});

test("#21: an all-models 503 wave or unreadable replies fail the item, not the run", () => {
  const limits = { calls: 5, retries: 10, max: 120, maxRetries: 60 };
  const busy = { record: null, quotaExhausted: true, modelErrors: [{ model: "m", status: 503, message: "high demand" }] };
  assert.equal(failedItemAction({ res: busy, noModels: false, ...limits }), "fail");
  assert.equal(failedItemAction({ res: busy, noModels: true, ...limits }), "skip");
  assert.equal(failedItemAction({ res: { ...busy, retryBudgetExhausted: true }, noModels: false, ...limits }), "skip");
  assert.equal(failedItemAction({ res: busy, noModels: false, ...limits, calls: 120 }), "skip");
  assert.equal(failedItemAction({ res: busy, noModels: false, ...limits, retries: 60 }), "skip");
});

test("#55: risks tags land in classification, unknown ids dropped", async () => {
  const risks = [{ id: "2.2", name: "Security", gist: "g" }, { id: "7.4", name: "Transparency", gist: "g" }];
  let config;
  const ai = { models: { generateContent: async (req) => { config = req.config; return reply({ quotes: GOOD, risks: ["7.4", "1.1"] }); } } };
  const r = await analyseItem(ai, { source, item, chain: ["m"], risks });
  assert.deepEqual(r.record.classification.risks, ["7.4"]);
  assert.deepEqual(config.responseSchema.properties.risks.items.enum, ["2.2", "7.4"]);
  assert.match(config.systemInstruction, /7\.4 Transparency: g/);
});
