import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAnalysis, buildUserPrompt, ANALYSIS_SCHEMA } from "./prompt.js";
import { generateWithFallback, isRetryableModelError, isTransientServerError, orderModels, ModelHealth, Pacer, rpmFor } from "./gemini.js";

test("parseAnalysis normalises and clamps", () => {
  const a = parseAnalysis(
    JSON.stringify({
      is_ai_governance: true,
      headline: " OAIC guidance ",
      summary: "S",
      why_it_matters: "W",
      quotes: [{ text: " q ", supports: "why_it_matters" }, { text: "r", supports: "bogus" }],
      theme: "nonsense",
      audiences: ["boards", "aliens"],
      au_relevance: 9,
      significance: "4",
      is_consultation: true,
      closing_date: "31 Jan 2027",
      dates_mentioned: [{ date: "2026-12-10", what: "ADM transparency commences" }, { date: "", what: "x" }],
    }),
  );
  assert.equal(a.headline, "OAIC guidance");
  assert.deepEqual(a.quotes, [{ text: "q", supports: "why_it_matters" }, { text: "r", supports: "summary" }]);
  assert.equal(a.theme, "news-commentary");
  assert.equal(a.item_kind, "other"); // missing/unknown kind → "other"
  assert.deepEqual(a.audiences, ["boards"]);
  assert.equal(a.au_relevance, 3);
  assert.equal(a.significance, 4);
  assert.equal(a.closing_date, null); // not ISO → dropped, never guessed
  assert.equal(a.dates_mentioned.length, 1);
});

test("parseAnalysis rejects malformed payloads", () => {
  assert.equal(parseAnalysis("not json"), null);
  assert.equal(parseAnalysis("{}"), null);
});

test("schema requires grounding fields", () => {
  for (const f of ["quotes", "summary", "why_it_matters", "is_ai_governance", "item_kind"]) assert.ok(ANALYSIS_SCHEMA.required.includes(f));
});

test("buildUserPrompt fences the source text", () => {
  const p = buildUserPrompt({ source: { name: "OAIC", authority: "official", jurisdiction: "AU-federal" }, item: { title: "T", url: "u", text: "BODY" } });
  assert.match(p, /SOURCE TEXT START ---\nBODY\n--- SOURCE TEXT END/);
});

test("generateWithFallback advances on 404, reports quota exhaustion", async () => {
  const calls = [];
  const ai = (behaviour) => ({
    models: {
      generateContent: async ({ model }) => {
        calls.push(model);
        return behaviour(model);
      },
    },
  });
  const notFound = Object.assign(new Error("not found"), { status: 404 });
  const quota = Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 });

  const ok = await generateWithFallback(
    ai((m) => {
      if (m === "a") throw notFound;
      return { text: '{"x":1}' };
    }),
    { chain: ["a", "b"], attempts: 1, parse: JSON.parse },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.model, "b");
  assert.deepEqual(ok.value, { x: 1 });
  assert.equal(ok.attempts, 2);
  assert.deepEqual(ok.errors.map((e) => [e.model, e.status]), [["a", 404]]);

  const exhausted = await generateWithFallback(
    ai(() => {
      throw quota;
    }),
    { chain: ["a", "b"], attempts: 1 },
  );
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.quotaExhausted, true);
  assert.equal(isRetryableModelError(notFound), false);
});

test("orderModels: Flash Lite first (newest), then Flash; zero-quota families excluded", () => {
  const raw = [
    "models/gemini-2.5-flash", "models/gemini-3.8-flash", "models/gemini-3.6-flash", "models/gemini-3-flash",
    "models/gemini-3.5-flash-lite", "models/gemini-3.1-flash-lite", "models/gemini-flash-lite-latest", "models/gemini-flash-latest",
    "models/gemini-omni-1.2-flash", "models/gemini-omni-flash-preview", "models/gemini-3.8-flash-tts",
    "models/gemini-robotics-er-2-flash-preview", "models/gemini-3.1-flash-image", "models/gemini-3.9-flash-preview",
  ].map((name) => ({ name, supportedActions: ["generateContent"] }));
  assert.deepEqual(orderModels(raw), [
    "models/gemini-3.5-flash-lite", "models/gemini-3.1-flash-lite", "models/gemini-flash-lite-latest",
    "models/gemini-3.8-flash", "models/gemini-3.6-flash", "models/gemini-3-flash", "models/gemini-2.5-flash",
    "models/gemini-flash-latest", "models/gemini-3.9-flash-preview",
  ]);
  assert.deepEqual(orderModels([]), []);
});

test("orderModels drops retired models still advertised by models.list()", () => {
  const raw = ["models/gemini-3.1-flash-lite", "models/gemini-2.5-flash-lite", "models/gemini-2.5-flash"].map((name) => ({ name, supportedActions: ["generateContent"] }));
  assert.deepEqual(orderModels(raw), ["models/gemini-3.1-flash-lite", "models/gemini-2.5-flash"]);
});

test("Pacer spaces calls per model at its free-tier RPM", async () => {
  let t = 0;
  const slept = [];
  const p = new Pacer({ now: () => t, sleepFn: async (ms) => { slept.push(ms); t += ms; }, headroom: 1 });
  await p.wait("models/gemini-3.5-flash-lite"); // first call: no wait
  await p.wait("models/gemini-3.5-flash-lite"); // 15 RPM → 4000 ms
  await p.wait("models/gemini-3.8-flash"); // different model: no wait
  t += 1000;
  await p.wait("models/gemini-3.8-flash"); // 5 RPM → 12000 ms, 1000 already elapsed
  assert.deepEqual(slept, [4000, 11000]);
  assert.equal(rpmFor("models/gemini-3.1-flash-lite"), 15);
  assert.equal(rpmFor("models/gemini-2.5-flash"), 5);
});

test("ModelHealth: 404 dead, 429 exhausted, 503 cools down then recovers", () => {
  let t = 0;
  const h = new ModelHealth({ cooldownMs: 1000, now: () => t });
  const chain = ["a", "b", "c", "d"];
  h.record([
    { model: "a", status: 429, message: "You exceeded your current quota" },
    { model: "b", status: 503, message: "high demand" },
    { model: "c", status: 404, message: "This model is no longer available" },
  ]);
  assert.deepEqual(h.available(chain), ["d"]);
  h.record([{ model: "d", status: 429, message: "quota" }]);
  assert.deepEqual(h.available(chain), []);
  assert.equal(h.nextRecoveryMs(chain), 1000);
  t = 1001;
  assert.deepEqual(h.available(chain), ["b"]);
  h.record([{ model: "b", status: 429, message: "quota" }]);
  assert.equal(h.nextRecoveryMs(chain), null); // nothing can recover this run → stop
});

test("#31: v3 schema carries deployment, financial-services and is_financial_services", async () => {
  const { PROMPT_VERSION, ITEM_KINDS, THEMES, SYSTEM_PROMPT } = await import("./prompt.js");
  assert.ok(PROMPT_VERSION >= 3);
  assert.ok(ITEM_KINDS.includes("deployment"));
  assert.ok(THEMES.includes("financial-services"));
  assert.equal(ANALYSIS_SCHEMA.properties.is_financial_services.type, "BOOLEAN");
  assert.ok(ANALYSIS_SCHEMA.required.includes("is_financial_services"));
  assert.ok(ANALYSIS_SCHEMA.propertyOrdering.includes("is_financial_services"));
  assert.match(SYSTEM_PROMPT, /Financial Services AI signal/);
  assert.match(SYSTEM_PROMPT, /trialling Copilot/);
});

test("#31: parseAnalysis keeps FS flag; theme implies it; missing → false", () => {
  const base = { is_ai_governance: true, headline: "h", summary: "s", why_it_matters: "w", quotes: [] };
  const p = (o) => parseAnalysis(JSON.stringify({ ...base, ...o }));
  const apra = p({ item_kind: "regulator-guidance", theme: "regulator-guidance", is_financial_services: true });
  assert.equal(apra.item_kind, "regulator-guidance");
  assert.equal(apra.is_financial_services, true);
  assert.equal(p({ item_kind: "deployment", theme: "financial-services" }).is_financial_services, true);
  assert.equal(p({ item_kind: "deployment", theme: "financial-services" }).item_kind, "deployment");
  assert.equal(p({ theme: "policy-legislation" }).is_financial_services, false);
  assert.equal(p({ theme: "policy-legislation", is_financial_services: "yes" }).is_financial_services, false);
});

test("#21: generateWithFallback separates 5xx/overload retries from call budget", async () => {
  assert.equal(isTransientServerError(Object.assign(new Error("high demand"), { status: 503 })), true);
  assert.equal(isTransientServerError(Object.assign(new Error("internal"), { status: 500 })), true);
  assert.equal(isTransientServerError(new Error("generateContent timed out after 90000ms")), true);
  assert.equal(isTransientServerError(new Error("empty response")), false);
  assert.equal(isTransientServerError(Object.assign(new Error("quota"), { status: 429 })), false);
  assert.equal(isTransientServerError(Object.assign(new Error("not found"), { status: 404 })), false);

  const busy = Object.assign(new Error("This model is currently experiencing high demand"), { status: 503 });
  const seen = [];
  const mkAi = (fn) => ({
    models: {
      generateContent: async ({ model }) => {
        seen.push(model);
        return fn(model);
      },
    },
  });

  // 503 on "a" does not consume `budget: 1`, so "b" runs and succeeds.
  const ok = await generateWithFallback(
    mkAi((m) => {
      if (m === "a") throw busy;
      return { text: '{"ok":true}' };
    }),
    { chain: ["a", "b"], budget: 1, retryBudget: 1, parse: JSON.parse },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.model, "b");
  assert.equal(ok.attempts, 1);
  assert.equal(ok.retries, 1);

  // retryBudget: 1 allows 1 retry ("b") after "a" 503s, then stops before "c".
  seen.length = 0;
  const capped = await generateWithFallback(
    mkAi((m) => {
      if (m !== "c") throw busy;
      return { text: "ok" };
    }),
    { chain: ["a", "b", "c"], budget: 5, retryBudget: 1 },
  );
  assert.equal(capped.ok, false);
  assert.equal(capped.budgetExhausted, true);
  assert.equal(capped.retryBudgetExhausted, true);
  assert.equal(capped.attempts, 0);
  assert.equal(capped.retries, 2);
  assert.deepEqual(seen, ["a", "b"]);

  // retryBudget: 0 still allows a healthy first call, and stops immediately on a 503.
  const zeroOk = await generateWithFallback(mkAi(() => ({ text: "ok" })), { chain: ["a", "b"], budget: 1, retryBudget: 0 });
  assert.equal(zeroOk.ok, true);
  assert.equal(zeroOk.attempts, 1);
  assert.equal(zeroOk.retries, 0);

  seen.length = 0;
  const zeroBusy = await generateWithFallback(mkAi(() => { throw busy; }), { chain: ["a", "b"], budget: 1, retryBudget: 0 });
  assert.equal(zeroBusy.ok, false);
  assert.equal(zeroBusy.retryBudgetExhausted, true);
  assert.deepEqual(seen, ["a"]);
});

test("#21: ModelHealth backs off exponentially on consecutive 503s and resets on recordSuccess", () => {
  let t = 0;
  const h = new ModelHealth({ cooldownMs: 1000, now: () => t });
  const chain = ["b"];
  const hit = () => h.record([{ model: "b", status: 503, message: "high demand" }]);

  hit();
  assert.equal(h.nextRecoveryMs(chain), 1000);
  t += 1000;
  assert.deepEqual(h.available(chain), ["b"]);

  hit();
  assert.equal(h.nextRecoveryMs(chain), 2000);
  t += 2000;

  hit();
  assert.equal(h.nextRecoveryMs(chain), 4000);
  t += 4000;

  hit();
  assert.equal(h.nextRecoveryMs(chain), 5000); // clamped at maxCooldownMs (5 * cooldownMs)
  t += 5000;

  h.recordSuccess("b");
  hit();
  assert.equal(h.nextRecoveryMs(chain), 1000); // strike counter reset
});

test("#55: risks parse keeps known register ids, deduped, at most 3; default []", async () => {
  const { PROMPT_VERSION } = await import("./prompt.js");
  assert.ok(PROMPT_VERSION >= 4);
  const ids = ["1.1", "2.2", "4.3", "7.3"];
  const p = (risks) => parseAnalysis(JSON.stringify({ is_ai_governance: true, risks }), ids).risks;
  assert.deepEqual(p(["2.2", "9.9", "2.2", "7.3"]), ["2.2", "7.3"]);
  assert.deepEqual(p(["1.1", "2.2", "4.3", "7.3"]), ["1.1", "2.2", "4.3"]);
  assert.deepEqual(p(undefined), []);
  assert.deepEqual(p("2.2"), []);
  assert.deepEqual(parseAnalysis(JSON.stringify({ is_ai_governance: true, risks: ["2.2"] })).risks, []); // no register → no tags
});

test("#55: prompt and schema carry the register's ids", async () => {
  const { buildSystemPrompt, buildAnalysisSchema } = await import("./prompt.js");
  const { loadRisks } = await import("./risks.js");
  const risks = await loadRisks();
  assert.equal(risks.length, 24);
  assert.ok(risks.every((r) => r.id && r.name && r.gist && r.gist.length < 320));
  const prompt = buildSystemPrompt(risks);
  for (const r of risks) assert.ok(prompt.includes(`  ${r.id} ${r.name}: `), r.id);
  assert.match(prompt, /substantively addresses/);
  assert.ok(!buildSystemPrompt().includes("- risks:"));
  const schema = buildAnalysisSchema(risks.map((r) => r.id));
  assert.deepEqual(schema.properties.risks.items.enum, risks.map((r) => r.id));
  assert.ok(schema.required.includes("risks") && schema.propertyOrdering.includes("risks"));
  assert.equal(buildAnalysisSchema([]), ANALYSIS_SCHEMA); // an empty enum is invalid for Gemini
  assert.equal(ANALYSIS_SCHEMA.properties.risks, undefined);
});

test("v5: jurisdictions in the schema; parse keeps known codes, deduped, at most 3; default []", async () => {
  const { JURISDICTIONS, PROMPT_VERSION, SYSTEM_PROMPT } = await import("./prompt.js");
  assert.ok(PROMPT_VERSION >= 5);
  assert.deepEqual(ANALYSIS_SCHEMA.properties.jurisdictions.items.enum, JURISDICTIONS);
  assert.ok(ANALYSIS_SCHEMA.required.includes("jurisdictions"));
  assert.ok(ANALYSIS_SCHEMA.propertyOrdering.includes("jurisdictions"));
  assert.match(SYSTEM_PROMPT, /NOT the source's jurisdiction/);
  const p = (jurisdictions) => parseAnalysis(JSON.stringify({ is_ai_governance: true, jurisdictions })).jurisdictions;
  assert.deepEqual(p(["EU"]), ["EU"]);
  assert.deepEqual(p(["au", "AU", "Mars", "UK", "US", "SG"]), ["AU", "UK", "US"]);
  assert.deepEqual(p("AU"), []);
  assert.deepEqual(p(undefined), []);
});
