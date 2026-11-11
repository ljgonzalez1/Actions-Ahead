import { FILE_LIMITS } from '@plan/config';

/**
 * Size of the YAML of a delivery (AP2_LIMITE_YAML): at most FILE_LIMITS.yamlBytes (64 MiB =
 * 67 108 864 bytes) of UTF-8, the sum of every file or part, measured BEFORE decoding, parsing or
 * expanding anything. Exactly the limit is accepted; one byte more is refused. The browser checks
 * File.size early; the API checks the bytes it received and is the authority. This limit is the
 * YAML data, apart from the HTTP body limit of the gateway (AP2_LIMITE_NGINX).
 */

export interface YamlByteCheck {
  ok: boolean;
  totalBytes: number;
  limitBytes: number;
  /** How many bytes over the limit (0 when within) */
  overByBytes: number;
  /** Name of the largest file ('' without files): the one to look at first */
  largest: string;
  /** Files whose size is not a non-negative integer (the check fails) */
  invalidNames: string[];
}

/**
 * Bytes of a text in UTF-8 without encoding it (no buffer): 1 byte below U+0080, 2 below U+0800,
 * 4 for a surrogate pair and 3 otherwise; a lone surrogate counts 3, like the U+FFFD that
 * TextEncoder writes for it.
 */
export function measureUtf8Bytes(text: string): number {
  let bytes = 0;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** The sum of the sizes of a delivery against the limit (inclusive) */
export function checkYamlByteLimit(files: ReadonlyArray<{ name: string; sizeBytes: number }>, limitBytes: number = FILE_LIMITS.yamlBytes): YamlByteCheck {
  let totalBytes = 0;
  let largest = '';
  let largestBytes = -1;
  const invalidNames: string[] = [];
  for (const f of files) {
    if (!Number.isSafeInteger(f.sizeBytes) || f.sizeBytes < 0) {
      invalidNames.push(f.name);
      continue;
    }
    totalBytes += f.sizeBytes;
    if (f.sizeBytes > largestBytes) {
      largestBytes = f.sizeBytes;
      largest = f.name;
    }
  }
  const overByBytes = Math.max(0, totalBytes - limitBytes);
  return { ok: overByBytes === 0 && invalidNames.length === 0, totalBytes, limitBytes, overByBytes, largest, invalidNames };
}

/** The same check for texts (pasted YAML or files already read as text) */
export function checkYamlTextBytes(texts: ReadonlyArray<{ name: string; text: string }>, limitBytes: number = FILE_LIMITS.yamlBytes): YamlByteCheck {
  return checkYamlByteLimit(
    texts.map((t) => ({ name: t.name, sizeBytes: measureUtf8Bytes(t.text) })),
    limitBytes,
  );
}
