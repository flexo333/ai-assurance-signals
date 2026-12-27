import { test } from "node:test";
import assert from "node:assert/strict";
import { planSeeds, pickRechecks, mergeRecheck, sourceHosts } from "./seeds.js";
import { canonicalUrl, itemId } from "./text-pure.js";

const sources = [
  { id: "itnews", authority: "news", homepage: "https://www.itnews.com.au/" },
  { id: "anz", authority: "industry", homepage: "https://www.anz.com.au/newsroom/", hosts: ["bluenotes.anz.com"], sector: "financial-services" },
  { id: "apra", authority: "official", homepage: "https://www.apra.gov.au/", sector: "financial-services" },
  { id: "oaic", authority: "official", homepage: "https://www.oaic.gov.au/", status: "blocked" },
  { id: "nist", authority: "standards", homepage: "https://www.nist.gov/" },
  { id: "nab", authority: "industry", homepage: "https://www.nab.com.au/news", status: "pending" },
];

test("sourceHosts: homepage host plus extra hosts", () => {
  assert.deepEqual([...sourceHosts(sources[1])].sort(), ["anz.com.au", "bluenotes.anz.com"]);
});

test("planSeeds keeps seeds on their source's host, skips known, rejects the rest", () => {
  const known = new Set([itemId(canonicalUrl("https://www.itnews.com.au/news/known-1"))]);
  const { seeds, rejected } = planSeeds(
    [
      { url: "https://www.anz.com.au/bluenotes/2026/November/ai-in-action-at-anz/", source: "anz" },
      { url: "https://bluenotes.anz.com/posts/x", source: "anz", published: "2026-11-17", title: " Curated title " },
      { url: "https://www.itnews.com.au/news/known-1", source: "itnews" },
      { url: "https://evil.example.com/x", source: "itnews" }, // not the source's host
      { url: "https://www.oaic.gov.au/x", source: "oaic" }, // blocked
      { url: "https://x.example/y", source: "nope" }, // unknown source
      { url: "https://www.nab.com.au/news/x", source: "nab" }, // pending: not fetched until verified
      { url: "https://www.anz.com.au/bluenotes/2026/November/ai-in-action-at-anz/", source: "anz" }, // duplicate
    ],
    sources,
    known,
  );
  assert.deepEqual(seeds.map((s) => s.sourceId), ["anz", "anz"]);
  assert.equal(rejected.length, 4);
  assert.ok(seeds.every((s) => s.id && s.url));
  assert.equal(seeds[1].publishedAt, "2026-11-17T00:00:00.000Z");
  assert.equal(seeds[0].publishedAt, undefined);
  assert.equal(seeds[1].title, "Curated title");
  assert.ok(!("title" in seeds[0]));
});

test("pickRechecks: old-prompt irrelevant news/industry/FS items, newest first, limited", () => {
  const mk = (id, sourceId, promptVersion, o = {}) => ({ id, sourceId, url: `https://x/${id}`, title: id, status: "irrelevant", publishedAt: `2026-11-${id.slice(-2)}T00:00:00Z`, provenance: { promptVersion }, ...o });
  const items = [
    mk("a10", "itnews", 2),
    mk("a12", "itnews", 2),
    mk("a11", "apra", 1), // official, but an FS source
    mk("a13", "nist", 2), // standards, not FS: not re-checked
    mk("a14", "itnews", 3), // already v3
    mk("a15", "itnews", 2, { status: "unvetted" }), // never re-checked
    mk("a16", "oaic", 2), // blocked
    mk("a17", "itnews", 2, { recheck: { promptVersion: 3, failedAt: "2026-11-25" } }), // tried, page gone
  ];
  assert.deepEqual(pickRechecks(items, sources, { limit: 0, promptVersion: 3 }), []);
  const r = pickRechecks(items, sources, { limit: 2, promptVersion: 3 });
  assert.deepEqual(r.map((x) => x.id), ["a12", "a11"]);
  assert.ok(r.every((x) => x.recheck && x.publishedAt && x.url));
  assert.equal(pickRechecks(items, sources, { limit: 10, promptVersion: 3 }).length, 3);
  // An undated item keeps an explicit null, so the re-check replaces it in place.
  const undated = pickRechecks([mk("a18", "itnews", 2, { publishedAt: undefined, fetchedAt: "2026-10-30T00:00:00Z" })], sources, { limit: 1, promptVersion: 3 });
  assert.equal(undated[0].publishedAt, null);
  assert.ok("publishedAt" in JSON.parse(JSON.stringify(undated[0])));
});

test("#55: pickRechecks backfills published items from any source, before irrelevant ones", () => {
  const mk = (id, sourceId, status, o = {}) => ({ id, sourceId, url: `https://x/${id}`, title: id, status, publishedAt: `2026-11-${id.slice(-2)}T00:00:00Z`, provenance: { promptVersion: 3 }, ...o });
  const items = [
    mk("b10", "itnews", "irrelevant", { provenance: { promptVersion: 2 } }),
    mk("b17", "itnews", "irrelevant"), // v3: scope unchanged since, so not re-checked (#61)
    mk("b11", "nist", "summarised"), // standards source: picked because it is published
    mk("b12", "itnews", "headline-only"),
    mk("b13", "nist", "irrelevant"), // standards, irrelevant: not re-checked
    mk("b14", "itnews", "summarised", { provenance: { promptVersion: 4 } }), // current
    mk("b15", "itnews", "summarised", { recheck: { promptVersion: 4, keptOver: "irrelevant" } }), // already kept on re-check
    mk("b16", "oaic", "summarised"), // blocked
  ];
  assert.deepEqual(pickRechecks(items, sources, { limit: 10, promptVersion: 4 }).map((x) => x.id), ["b12", "b11", "b10"]);
  assert.deepEqual(pickRechecks(items, sources, { limit: 1, promptVersion: 4 }).map((x) => x.id), ["b12"]);
});

test("#61: pickRechecks puts published items with no risk tags first", () => {
  const mk = (id, promptVersion, risks, status = "summarised") => ({ id, sourceId: "itnews", url: `https://x/${id}`, title: id, status, publishedAt: `2026-11-${id.slice(-2)}T00:00:00Z`, provenance: { promptVersion }, classification: risks ? { risks } : {} });
  const items = [
    mk("c10", 3, null), // older, no risks: first
    mk("c11", 1, null, "headline-only"),
    mk("c20", 4, ["2.2"]), // newer, has risks: needs only v5 fields
    mk("c21", 4, []), // tagged with no risks
    mk("c22", 2, null, "irrelevant"),
  ];
  assert.deepEqual(pickRechecks(items, sources, { limit: 10, promptVersion: 5 }).map((x) => x.id), ["c11", "c10", "c21", "c20", "c22"]);
});

test("#55: mergeRecheck never downgrades a published item, but adds its risks", () => {
  const opts = { promptVersion: 4, now: "2026-11-29T00:00:00Z" };
  const prev = { id: "x", status: "summarised", summary: "S", classification: { theme: "regulator-guidance", significance: 4 }, provenance: { promptVersion: 3 } };
  const summarised = { id: "x", status: "summarised", summary: "S2", classification: { theme: "regulator-guidance", risks: ["2.2"] }, provenance: { promptVersion: 4 } };
  const headline = { id: "x", status: "headline-only", classification: { theme: "regulator-guidance", risks: ["7.4"] }, provenance: { promptVersion: 4 } };
  const irrelevant = { id: "x", status: "irrelevant", provenance: { promptVersion: 4 } };

  assert.equal(mergeRecheck(prev, summarised, opts), summarised); // success: normal save
  assert.equal(mergeRecheck(undefined, irrelevant, opts), irrelevant); // nothing stored
  assert.equal(mergeRecheck({ ...prev, status: "headline-only" }, headline, opts), headline); // same rank: fresh record

  const kept = mergeRecheck(prev, headline, opts);
  assert.equal(kept.status, "summarised");
  assert.equal(kept.summary, "S");
  assert.deepEqual(kept.classification, { theme: "regulator-guidance", significance: 4, risks: ["7.4"] });
  assert.deepEqual(kept.provenance, { promptVersion: 3 }); // content still from v3
  assert.deepEqual(kept.recheck, { promptVersion: 4, keptOver: "headline-only", at: "2026-11-29T00:00:00Z" });

  const keptIrr = mergeRecheck({ ...prev, status: "headline-only" }, irrelevant, opts);
  assert.equal(keptIrr.status, "headline-only");
  assert.deepEqual(keptIrr.classification.risks, []);
  assert.deepEqual(pickRechecks([{ ...keptIrr, sourceId: "itnews", url: "u" }], sources, { limit: 5, promptVersion: 4 }), []); // not picked again
});

test("v5: mergeRecheck keeps a published item but adds its subject jurisdictions", () => {
  const prev = { id: "x", status: "summarised", classification: { theme: "international", risks: ["2.2"] }, provenance: { promptVersion: 4 } };
  const next = { id: "x", status: "headline-only", classification: { theme: "international", risks: ["2.2"], jurisdictions: ["EU"] }, provenance: { promptVersion: 5 } };
  const kept = mergeRecheck(prev, next, { promptVersion: 5, now: "2026-12-08T00:00:00Z" });
  assert.equal(kept.status, "summarised");
  assert.deepEqual(kept.classification.jurisdictions, ["EU"]);
  const keptIrr = mergeRecheck(prev, { id: "x", status: "irrelevant" }, { promptVersion: 5 });
  assert.equal("jurisdictions" in keptIrr.classification, false);
});
