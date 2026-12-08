import { test } from "node:test";
import assert from "node:assert/strict";
import { consultations, keyDates, isFinancialServices, fsGroupOf, sectionOf, editionItemCount, editionLabel, loadRiskRegister, riskStories, hasRisk } from "./data.js";

const TODAY = "2026-11-29";
const consult = (id, extra = {}, cls = {}) => ({
  id,
  status: "summarised",
  publishedAt: "2026-11-20T00:00:00Z",
  ...extra,
  classification: { is_consultation: true, ...cls },
});

test("consultations: open (closing today counts), closed, undated within 60 days of `today`", () => {
  const items = [
    consult("later", {}, { closing_date: "2027-01-15" }),
    consult("today", {}, { closing_date: TODAY }),
    consult("closed", {}, { closing_date: "2026-11-28" }),
    consult("undated-recent", { publishedAt: "2026-10-15T00:00:00Z" }),
    consult("undated-old", { publishedAt: "2026-09-01T00:00:00Z" }),
    consult("irrelevant", { status: "irrelevant" }, { closing_date: "2027-01-01" }),
    { id: "not-consult", status: "summarised", classification: { closing_date: "2027-01-01" } },
  ];
  const r = consultations(items, TODAY);
  assert.deepEqual(r.open.map((i) => i.id), ["today", "later"]);
  assert.deepEqual(r.closed.map((i) => i.id), ["closed"]);
  assert.deepEqual(r.undated.map((i) => i.id), ["undated-recent"]);
});

test("keyDates: curated + grounded official dates, deduped, upcoming vs past 12 months", () => {
  const curated = [
    { date: "2026-12-10", title: "Privacy Act tranche 2 commences" },
    { date: "2026-03-01", title: "Old but recent" },
    { date: "2025-06-01", title: "Too old" },
    { date: "sometime", title: "Bad date" },
  ];
  const items = [
    {
      status: "summarised", authority: "official", headline: "H", sourceName: "OAIC", url: "u",
      dates_mentioned: [
        { date: "2026-12-10", what: "privacy act tranche 2 commences", quote: "q" }, // dup (case-insensitive)
        { date: "2027-02-01", what: "Guidance takes effect", quote: "q" },
      ],
    },
    { status: "summarised", authority: "news", dates_mentioned: [{ date: "2027-03-01", what: "News date" }] },
    { status: "headline-only", authority: "official", dates_mentioned: [{ date: "2027-04-01", what: "Ungrounded" }] },
  ];
  const r = keyDates(curated, items, TODAY);
  assert.deepEqual(r.upcoming.map((d) => d.title), ["Privacy Act tranche 2 commences", "Guidance takes effect"]);
  assert.equal(r.upcoming[1].auto, true);
  assert.deepEqual(r.recent.map((d) => d.title), ["Old but recent"]);
});

test("isFinancialServices: model flag, FS theme, or FS-sector source", () => {
  assert.ok(isFinancialServices({ classification: { is_financial_services: true } }));
  assert.ok(isFinancialServices({ classification: { theme: "financial-services" } }));
  assert.ok(isFinancialServices({ sourceId: "nab", classification: {} }, new Map([["nab", "financial-services"]])));
  assert.ok(!isFinancialServices({ sourceId: "abc", classification: { theme: "public-sector" } }));
});

test("fsGroupOf: official/regulatory → regulators; industry/vendor/deployment → deployments; else news", () => {
  assert.equal(fsGroupOf({ authority: "official", classification: {} }), "regulators");
  assert.equal(fsGroupOf({ authority: "news", classification: { item_kind: "consultation" } }), "regulators");
  assert.equal(fsGroupOf({ authority: "industry", classification: {} }), "deployments");
  assert.equal(fsGroupOf({ authority: "news", classification: { item_kind: "incident" } }), "deployments");
  assert.equal(fsGroupOf({ authority: "news", classification: { item_kind: "commentary" } }), "news");
});

test("sectionOf: regulation first, then FS (incl. source sector), then the edition rule", () => {
  const apra = { authority: "official", jurisdiction: "AU", classification: { item_kind: "regulator-guidance", theme: "regulator-guidance", is_financial_services: true } };
  assert.equal(sectionOf(apra), "regulator-guidance");
  const bankPost = { authority: "industry", sourceId: "nab", jurisdiction: "AU", classification: { theme: "public-sector" } };
  assert.equal(sectionOf(bankPost, new Map([["nab", "financial-services"]])), "financial-services");
  assert.equal(sectionOf({ authority: "lab", classification: { theme: "standards-frameworks" } }), "frontier-labs");
});

test("editionItemCount counts grouped coverage; editionLabel formats the week", () => {
  const e = { topSignals: [{ id: "a", also: ["b", "c"] }], sections: [{ items: [{ id: "d" }], more: [{ id: "e" }] }] };
  assert.equal(editionItemCount(e), 5);
  assert.equal(editionLabel("2026-W48"), "Week 48, 2026");
});

test("loadRiskRegister: 24 risks, slugs, domains and APRA sources resolve", () => {
  const { risks, domains, sources } = loadRiskRegister();
  assert.equal(risks.length, 24);
  assert.equal(new Set(risks.map((r) => r.slug)).size, risks.length);
  const r = risks.find((x) => x.id === "2.2");
  assert.equal(r.slug, "2-2");
  assert.equal(r.domain, "2");
  for (const x of risks) {
    assert.ok(domains[x.domain], `domain for ${x.id}`);
    assert.ok(["introduced", "heightened"].includes(x.nature), `nature for ${x.id}`);
    for (const a of x.apra) assert.ok(sources[a.source], `source ${a.source} for ${x.id}`);
  }
});

test("riskStories: publishable items tagged with the id, newest first; missing risks = []", () => {
  const items = [
    { id: "old", status: "summarised", classification: { risks: ["2.2"] }, publishedAt: "2026-10-01T00:00:00Z" },
    { id: "new", status: "headline-only", classification: { risks: ["1.1", "2.2"] }, publishedAt: "2026-11-01T00:00:00Z" },
    { id: "irrelevant", status: "irrelevant", classification: { risks: ["2.2"] }, publishedAt: "2026-11-02T00:00:00Z" },
    { id: "other", status: "summarised", classification: { risks: ["1.1"] }, publishedAt: "2026-11-03T00:00:00Z" },
    { id: "untagged", status: "summarised", publishedAt: "2026-11-04T00:00:00Z" },
  ];
  const data = { items, itemsById: new Map(items.map((i) => [i.id, i])), alsoOf: new Map(), leadOf: new Map() };
  assert.deepEqual(riskStories("2.2", data).map((s) => s.lead.id), ["new", "old"]);
  assert.deepEqual(riskStories("9.9", data), []);
  assert.ok(!hasRisk(items[4], "2.2"));
});

test("v5: jurisdiction stories use the subject jurisdiction, falling back to the source's", async () => {
  const { jurisdictionStories, jurisdictionOverview, progressGroupOf } = await import("./data.js");
  const it = (id, jurisdiction, cls = {}) => ({ id, status: "summarised", authority: "news", jurisdiction, publishedAt: `2026-11-${id.length + 10}T00:00:00Z`, classification: cls });
  const items = [
    it("eu", "AU-federal", { jurisdictions: ["EU"], item_kind: "legislation" }), // AU outlet on the EU AI Act
    it("both", "AU-federal", { jurisdictions: ["AU", "EU"], item_kind: "regulator-guidance" }),
    it("old", "AU-federal", { item_kind: "commentary" }), // untagged: by source
    it("irr", "EU", { jurisdictions: ["EU"] }),
  ];
  items[3].status = "irrelevant";
  const data = { items, itemsById: new Map(items.map((i) => [i.id, i])), alsoOf: new Map(), leadOf: new Map() };
  assert.deepEqual(jurisdictionStories("EU", data).map((s) => s.lead.id), ["both", "eu"]);
  assert.deepEqual(jurisdictionStories("AU", data).map((s) => s.lead.id), ["both", "old"]);
  assert.equal(progressGroupOf(items[0]), "law");
  assert.equal(progressGroupOf(items[2]), "other");
  const au = jurisdictionOverview(data).find((j) => j.code === "AU");
  assert.deepEqual(au.counts, { law: 0, guidance: 1, policy: 0, standards: 0, other: 1 });
  assert.equal(au.untagged, 1);
  assert.equal(au.slug, "au");
  assert.equal(jurisdictionOverview(data).some((j) => j.code === "US"), false);
});
