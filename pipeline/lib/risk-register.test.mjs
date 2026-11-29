import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

const reg = parse(await readFile(new URL("../../data/risk-register.yaml", import.meta.url), "utf8"));

test("risk register: 24 unique MIT subdomain ids, each in a known domain", () => {
  const ids = reg.risks.map((r) => r.id);
  assert.equal(new Set(ids).size, 24);
  for (const id of ids) assert.ok(reg.domains[id.split(".")[0]], `domain for ${id}`);
});

test("risk register: valid enums, and every APRA mapping is sourced and quoted", () => {
  for (const r of reg.risks) {
    assert.ok(["introduced", "heightened"].includes(r.nature), `${r.id} nature`);
    assert.ok(["low", "medium", "high"].includes(r.fs_relevance), `${r.id} fs_relevance`);
    assert.ok(r.name && r.definition, `${r.id} name/definition`);
    for (const a of r.apra) {
      assert.ok(reg.sources[a.source], `${r.id} unknown source ${a.source}`);
      assert.ok(a.category && a.standard && a.evidence, `${r.id} incomplete apra entry`);
    }
  }
});
