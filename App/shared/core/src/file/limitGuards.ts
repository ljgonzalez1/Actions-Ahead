/**
 * Allocation-free, inclusive boundaries for v8 plan imports. These guards are deliberately
 * independent of YAML parsing and database access, so their exact boundaries can be tested
 * without constructing gigabyte-sized request payloads or million-node graphs.
 * Passing a guard does NOT establish that the corresponding large import has completed.
 */
export const FILE_STEP_DECLARATIONS_MAX = 16_384;
export const COMBINED_EXPANDED_STEPS_MAX = 1_048_576;
export const YAML_BYTES_MAX = 67_108_864;
export const HTTP_BODY_BYTES_MAX = 134_217_728;

export function withinInclusiveLimit(count: number, maximum: number): boolean {
  return Number.isSafeInteger(count) && count >= 0 && Number.isSafeInteger(maximum) && maximum >= 0 && count <= maximum;
}

export function countBeforeExpansion(instances: Iterable<number>, maximum: number): { count: number; allowed: boolean } {
  let count = 0;
  if (!(maximum === Number.POSITIVE_INFINITY || withinInclusiveLimit(0, maximum))) return { count, allowed: false };
  for (const amount of instances) {
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(count + amount)) {
      return { count, allowed: false };
    }
    count += amount;
    // Stop early, before any node expansion or allocation. Exact >maximum count need not
    // be calculated to reject the import, and a hostile iterator may otherwise be infinite.
    if (count > maximum) return { count, allowed: false };
  }
  return { count, allowed: true };
}

export function requestBodyMaximum(maxYamlBytes: number, multiplier: number, jsonSlackBytes: number): number {
  if (!withinInclusiveLimit(maxYamlBytes, YAML_BYTES_MAX) || !Number.isFinite(multiplier) || multiplier < 1 ||
      !withinInclusiveLimit(jsonSlackBytes, HTTP_BODY_BYTES_MAX)) throw new RangeError('Invalid upload limits');
  return Math.min(HTTP_BODY_BYTES_MAX, Math.ceil(maxYamlBytes * multiplier + jsonSlackBytes));
}
