/**
 * Names of the YAML files of a delivery (REQ_YAML_TXT), the same rules in the browser (choosing
 * files) and in the API (a direct call to the importer).
 *
 * The extensions the app names are «.yaml» and «.yml» (any case). The name itself does not matter:
 * what decides is the content, which must follow the format. Text saved by a plain editor is also
 * taken, without being advertised: every final «.txt» goes, and what remains is read as YAML
 * («tasks.yaml.txt» → «tasks.yaml», «plan.part2.YAML.TXT» → «plan.part2.YAML», «my plan.txt» →
 * «my plan.yaml», «x.yaml.txt.txt» → «x.yaml»). Any other extension («.docx», «.json», «.md») is
 * refused. The normalized name is only used to validate (extension, part names) and to show the
 * file; the bytes are never changed. Two files whose normalized names are equal without regard to
 * case («tasks.yaml» and «TASKS.yaml.txt», or «tasks.yaml» and «tasks.txt») collide: the delivery is
 * refused, never overwritten.
 */

export type YamlNameResult = { ok: true; name: string; original: string; changed: boolean } | { ok: false; code: 'upload-extension'; params: { name: string } };

export type YamlNamesResult =
  { ok: true; files: Array<{ name: string; original: string; changed: boolean }> } | { ok: false; code: 'upload-extension'; params: { name: string } } | { ok: false; code: 'upload-name-collision'; params: { name: string; other: string } };

const YAML_EXT = /\.ya?ml$/i;
const TXT_EXT = /(\.txt)+$/i;

/** «folder/tasks.yaml.txt» → «tasks.yaml», «notes.txt» → «notes.yaml» (or a refusal for anything else) */
export function normalizeYamlFileName(name: string): YamlNameResult {
  const original = name;
  const cleaned = String(name ?? '')
    .normalize('NFC')
    .trim();
  const base = (cleaned.split(/[\\/]/).pop() ?? '').trim();
  let candidate = base;
  if (!YAML_EXT.test(candidate)) {
    if (!TXT_EXT.test(candidate)) return { ok: false, code: 'upload-extension', params: { name: base || cleaned } };
    candidate = candidate.replace(TXT_EXT, '');
    // Plain text: read as YAML (the content decides)
    if (!YAML_EXT.test(candidate)) candidate = `${candidate}.yaml`;
  }
  // Something must come before the extension («.yaml» or «.txt» alone is not a file name)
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
