/**
 * Names of the YAML files of a delivery (AP2_YAML_TXT), the same rules in the browser (choosing
 * files) and in the API (a direct call to the importer).
 *
 * Accepted: «.yaml» and «.yml» in any case. Some systems save the text of an assistant as
 * «tasks.yaml.txt»: only the LAST «.txt» is removed («tasks.yaml.txt» → «tasks.yaml»,
 * «plan.part2.YAML.TXT» → «plan.part2.YAML»), and only when what remains ends in .yaml or .yml.
 * Any other «.txt» («notas.txt», «plan.json.txt», «x.yaml.txt.txt») is not YAML and is refused.
 * The normalized name is only used to validate (extension, part names) and to show the file; the
 * bytes of the file are never changed. Two files whose normalized names are equal without regard
 * to case («tasks.yaml» and «TASKS.yaml.txt») collide: the delivery is refused, never overwritten.
 */

export type YamlNameResult = { ok: true; name: string; original: string; changed: boolean } | { ok: false; code: 'upload-extension'; params: { name: string } };

export type YamlNamesResult =
  { ok: true; files: Array<{ name: string; original: string; changed: boolean }> } | { ok: false; code: 'upload-extension'; params: { name: string } } | { ok: false; code: 'upload-name-collision'; params: { name: string; other: string } };

const YAML_EXT = /\.ya?ml$/i;
const TXT_EXT = /\.txt$/i;

/** «carpeta/tasks.yaml.txt» → «tasks.yaml» (or a refusal for anything that is not YAML) */
export function normalizeYamlFileName(name: string): YamlNameResult {
  const original = name;
  const cleaned = String(name ?? '')
    .normalize('NFC')
    .trim();
  const base = (cleaned.split(/[\\/]/).pop() ?? '').trim();
  let candidate = base;
  if (!YAML_EXT.test(candidate)) {
    if (!TXT_EXT.test(candidate)) return { ok: false, code: 'upload-extension', params: { name: base || cleaned } };
    candidate = candidate.slice(0, -'.txt'.length);
    if (!YAML_EXT.test(candidate)) return { ok: false, code: 'upload-extension', params: { name: base } };
  }
  // Something must come before the extension («.yaml» alone is not a file name)
  if (!candidate.replace(YAML_EXT, '').trim()) return { ok: false, code: 'upload-extension', params: { name: base || cleaned } };
  return { ok: true, name: candidate, original, changed: candidate !== original };
}

/** Groups of names (as given) that normalize to the same name, compared without case (only groups of two or more) */
export function findYamlNameCollisions(names: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const n of names) {
    const r = normalizeYamlFileName(n);
    if (!r.ok) continue;
    const key = r.name.toLowerCase();
    const list = groups.get(key);
    if (list) list.push(n);
    else groups.set(key, [n]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Every name of a delivery normalized, or the first problem (an extension that is not YAML, or a collision) */
export function normalizeYamlFileNames(names: readonly string[]): YamlNamesResult {
  const files: Array<{ name: string; original: string; changed: boolean }> = [];
  const byKey = new Map<string, string>();
  for (const n of names) {
    const r = normalizeYamlFileName(n);
    if (!r.ok) return r;
    const key = r.name.toLowerCase();
    const other = byKey.get(key);
    if (other !== undefined) return { ok: false, code: 'upload-name-collision', params: { name: n, other } };
    byKey.set(key, n);
    files.push({ name: r.name, original: r.original, changed: r.changed });
  }
  return { ok: true, files };
}
