// Per-item analysis: one Gemini call (classify + summarise), the grounding
// gate, and one corrective retry. Returns the record to store (or null when
// the model call failed and the item should be retried on a later run).
// `ai` is injected so this is testable with a fake client.

import { verifyQuotes, verifyDate } from "./ground.js";
import { generateWithFallback, sleep, MODEL_CHAIN } from "./gemini.js";
import { buildSystemPrompt, buildAnalysisSchema, PROMPT_VERSION, parseAnalysis, buildUserPrompt } from "./prompt.js";

const configFor = (risks) => ({
  systemInstruction: buildSystemPrompt(risks),
  responseMimeType: "application/json",
  responseSchema: buildAnalysisSchema(risks.map((r) => r.id)),
  temperature: 0.2,
});

// Dates feed the consultations tracker and key-dates timeline, so each must be
// stated in a verbatim source quote (verifyDate) — otherwise it is dropped,
// even when the summary itself is grounded.
const groundedDates = (a, text) => ({
  closing_date: a.closing_date && verifyDate(a.closing_date, a.closing_date_quote, text) ? a.closing_date : null,
  closing_date_quote: a.closing_date && verifyDate(a.closing_date, a.closing_date_quote, text) ? a.closing_date_quote : null,
  dates_mentioned: (a.dates_mentioned || []).filter((d) => verifyDate(d.date, d.quote, text)),
});

const classificationOf = (a) => ({
  item_kind: a.item_kind,
  is_financial_services: a.is_financial_services,
  jurisdictions: a.jurisdictions,
  theme: a.theme,
  audiences: a.audiences,
  au_relevance: a.au_relevance,
  significance: a.significance,
  significance_reason: a.significance_reason,
  is_consultation: a.is_consultation,
  closing_date: a.closing_date,
  risks: a.risks,
});

/**
 * @param budget       max completed (200) or 4xx Gemini requests this item may use
 * @param retryBudget  max transient 5xx/overload retries this item may use (#21)
 * @param risks        risk register [{ id, name, gist }] to tag against (#55, lib/risks.js)
 * @returns { record, calls, retries, retryBudgetExhausted, quotaExhausted, error }
 *   calls = completed/4xx generateContent requests made; retries = transient 5xx/overload attempts.
 *   record.status: "summarised" | "headline-only" | "irrelevant" | "unvetted" (no source text); record null on model failure.
 */
export async function analyseItem(ai, { source, item, allowRetry = true, delayMs = 0, chain, budget = Infinity, retryBudget = Infinity, beforeCall, risks = [] } = {}) {
  const base = {
    id: item.id,
    sourceId: item.sourceId,
    sourceName: source.name,
    authority: source.authority,
    jurisdiction: source.jurisdiction,
    ...(source.sector ? { sector: source.sector } : {}),
    paywalled: !!source.paywalled,
    url: item.url,
    title: item.title,
    publishedAt: item.publishedAt,
    fetchedAt: item.fetchedAt,
  };
  // No text means no relevance check is possible: store as "unvetted" (so it
  // isn't re-fetched) but never publish it — not even headline-only.
  if (!item.text || item.text.trim().length < 40) {
    return { calls: 0, retries: 0, record: { ...base, status: "unvetted", reason: "no-source-text", provenance: { textSource: item.textSource, extractMethod: item.extractMethod } } };
  }

  let calls = 0;
  let retries = 0;
  let retryBudgetExhausted = false;
  const modelErrors = [];
  const failedModels = new Set();
  const baseChain = chain || MODEL_CHAIN;
  const config = configFor(risks);
  const riskIds = risks.map((r) => r.id);
  const call = async (retryNote) => {
    const healthy = baseChain.filter((m) => !failedModels.has(m));
    const r = await generateWithFallback(ai, {
      chain: healthy.length ? healthy : baseChain,
      contents: buildUserPrompt({ source, item, retryNote }),
      config,
      parse: (t) => parseAnalysis(t, riskIds),
      budget: budget - calls,
      retryBudget: retryBudget - retries,
      beforeCall,
    });
    calls += r.attempts ?? 0;
    retries += r.retries ?? 0;
    if (r.retryBudgetExhausted) retryBudgetExhausted = true;
    for (const e of r.errors || []) {
      modelErrors.push(e);
      if (e.model) failedModels.add(e.model);
    }
    return r;
  };

  let res = await call();
  if (!res.ok) return { calls, retries, retryBudgetExhausted, modelErrors, record: null, quotaExhausted: !!res.quotaExhausted, error: res.error };
  let a = res.value;
  const provenance = {
    model: res.model,
    promptVersion: PROMPT_VERSION,
    sourceSha256: item.textSha256,
    textChars: item.text.length,
    textSource: item.textSource,
    extractMethod: item.extractMethod,
    analysedAt: new Date().toISOString(),
    attempts: 1,
    ...(item.seed ? { via: item.seed } : {}),
  };
  if (!a.is_ai_governance) return { calls, retries, retryBudgetExhausted, modelErrors, record: { ...base, status: "irrelevant", provenance } };

  let grounding = verifyQuotes(a.quotes, item.text);
  if (!grounding.grounded && allowRetry && calls < budget && !retryBudgetExhausted) {
    const failed = grounding.checked.filter((c) => !c.found).map((c) => `"${c.text.slice(0, 80)}" (${c.reason})`);
    if (delayMs) await sleep(delayMs);
    provenance.attempts = 2;
    const retry = await call(
      `A previous attempt was rejected because its quotes were not exact copies of the source text: ${failed.join("; ") || "(missing a quote for summary or for why_it_matters)"}. Copy quotes character for character from the source text, with at least one supporting the summary and one supporting why_it_matters.`,
    );
    if (retry.ok && retry.value.is_ai_governance) {
      a = retry.value;
      provenance.model = retry.model;
      grounding = verifyQuotes(a.quotes, item.text);
    }
  }

  if (grounding.grounded) {
    const dates = groundedDates(a, item.text);
    return {
      calls,
      retries,
      retryBudgetExhausted,
      modelErrors,
      record: {
        ...base,
        status: "summarised",
        headline: a.headline,
        summary: a.summary,
        why_it_matters: a.why_it_matters,
        quotes: grounding.checked.map(({ text, supports }) => ({ text, supports })),
        dates_mentioned: dates.dates_mentioned,
        classification: { ...classificationOf(a), closing_date: dates.closing_date, closing_date_quote: dates.closing_date_quote },
        provenance,
      },
    };
  }
  // Ungrounded generated text (and any dates it claimed) is discarded — never stored or published.
  return {
    calls,
    retries,
    retryBudgetExhausted,
    modelErrors,
    record: {
      ...base,
      status: "headline-only",
      reason: "grounding-failed",
      classification: { ...classificationOf(a), closing_date: null },
      grounding: grounding.checked.map(({ found, reason, supports }) => ({ found, reason, supports })),
      provenance,
    },
  };
}

/**
 * What the run does with an item that got no record (#21).
 *   "skip": the run is out of models, calls or transient retries. The item
 *           stays unknown and is collected again next run.
 *   "fail": only this item failed; carry on with the next one.
 * res.quotaExhausted is deliberately ignored: it is also true when every model
 * answers 503 or an unreadable reply, which must not end the run. Real quota
 * exhaustion shows up as no available models (noModels).
 */
export function failedItemAction({ res, noModels, calls, retries, max, maxRetries }) {
  if (noModels || res?.retryBudgetExhausted || calls >= max || retries >= maxRetries) return "skip";
  return "fail";
}
