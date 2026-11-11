import { COMPRESSION } from '@plan/config';
import { unzip, zip, type AsyncZippable } from 'fflate';

/**
 * Full files are stored as a zip archive with a single entry (deflate when it saves space, stored
 * otherwise: photos and PDFs are already compressed). Thumbnails are never compressed.
 */

export type Compression = 'zip';

const zipAsync = (files: AsyncZippable): Promise<Uint8Array> => new Promise((ok, ko) => zip(files, (err, out) => (err ? ko(err) : ok(out))));
const unzipAsync = (data: Uint8Array): Promise<Record<string, Uint8Array>> => new Promise((ok, ko) => unzip(data, (err, out) => (err ? ko(err) : ok(out))));

export async function pack(name: string, data: Uint8Array): Promise<{ data: Buffer; compression: Compression }> {
  const deflated = await zipAsync({ [name]: [data, { level: COMPRESSION.level as 6 }] });
  if (deflated.length <= data.length * (1 - COMPRESSION.minGain)) return { data: Buffer.from(deflated), compression: 'zip' };
  const stored = await zipAsync({ [name]: [data, { level: 0 }] });
  return { data: Buffer.from(stored), compression: 'zip' };
}

export async function unpack(data: Uint8Array): Promise<Buffer> {
  const files = await unzipAsync(data);
  const first = Object.values(files)[0];
  if (!first) throw new Error('Empty archive');
  return Buffer.from(first);
}
