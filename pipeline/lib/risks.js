// Risk register loader (#55): the ids, names and gists the analysis prompt
// tags items with. Actions side only; nothing is read at import time (the
// Lambda package has no data/ directory).

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
export const RISK_REGISTER_PATH = resolve(here, "../../data/risk-register.yaml");

/** [{ id, name, gist }]; gist is the first sentence of MIT's definition. */
export async function loadRisks(path = RISK_REGISTER_PATH) {
  const { risks } = parse(await readFile(path, "utf8"));
  return risks.map((r) => ({ id: String(r.id), name: r.name, gist: String(r.definition).split(/(?<=\.)\s/)[0] }));
}
