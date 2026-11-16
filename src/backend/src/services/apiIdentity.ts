import { API_ROUTE } from '@plan/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Random identifier of the database, made once (with the session secret it names this API) */
export const SETTING_INSTANCE = 'instance_uid';
export const INSTANCE_UID_BYTES = 24;

const hmac = (key: string, message: string): string => createHmac('sha256', key).update(message).digest('base64url');
const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** A challenge of the app: what /api/instance accepts as «nonce» */
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** «<account>.<expiry in seconds>.<signature>» */
const MEDIA_PATTERN = /^(\d{1,15})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

/**
 * REQ_API_CHAIN: who this API is, so the app can tell it apart from another one answering at an
 * address of PUBLIC_API_URL (a staging copy, an old server, a mistyped DNS record).
 *  · instance: derived from the session secret and a random identifier of the database; the same
 *    for every replica, different for any other installation. The site server writes it in the
 *    page, and the app pins it.
 *  · proof: for a signed-in account, HMAC(proofKey, «proof:» + challenge) where the proofKey
 *    (derived from the session secret) was given to the app with its session: only this API can
 *    answer a fresh challenge, and the challenge travels without the session.
 *  · media keys: short-lived signed keys for the addresses of pictures and files (<img>, links)
 *    when the API is on another origin and no cookie travels («?media=»). They end with the
 *    session's version (signing out everywhere, a new password), after API_ROUTE.mediaTtlS, and
 *    with the generation of the data (a restore): they name the account by its stable uid too, so
 *    a numeric id is never enough to read another account's files.
 */
export class ApiIdentity {
  private id: string | null = null;

  constructor(
    /** The random identifier of the database (made once by whoever asks first: app_settings) */
    private readonly databaseUid: () => Promise<string>,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  async instance(): Promise<string> {
    if (this.id) return this.id;
    this.id = hmac(this.secret, `instance:${await this.databaseUid()}`).slice(0, API_ROUTE.instanceLength);
    return this.id;
  }

  /** The key the app of an account keeps to check the proofs of other addresses */
  async proofKey(userId: number): Promise<string> {
    return hmac(this.secret, `api-proof:${await this.instance()}:${userId}`);
  }

  async proof(userId: number, nonce: string): Promise<string> {
    return hmac(await this.proofKey(userId), `proof:${nonce}`);
  }

  mediaToken(u: MediaAccount, generation: string): string {
    const exp = Math.floor(this.now() / 1000) + API_ROUTE.mediaTtlS;
    return `${u.id}.${exp}.${this.mediaSignature(u, generation, exp)}`;
  }

  /** The account of a media key that has not expired (its signature is checked by mediaValid) */
  mediaAccount(raw: unknown): number | null {
    const m = typeof raw === 'string' ? MEDIA_PATTERN.exec(raw) : null;
    if (!m) return null;
    const id = Number(m[1]);
    const exp = Number(m[2]);
    if (!Number.isSafeInteger(id) || id <= 0 || exp * 1000 <= this.now()) return null;
    return id;
  }

  /** The key was made by this API for this account (its uid) at its current session version and data generation */
  mediaValid(raw: string, u: MediaAccount, generation: string): boolean {
    const m = MEDIA_PATTERN.exec(raw);
    if (!m || Number(m[1]) !== u.id) return false;
    return same(m[3] ?? '', this.mediaSignature(u, generation, Number(m[2])));
  }

  private mediaSignature(u: MediaAccount, generation: string, exp: number): string {
    return hmac(this.secret, `media:${u.id}:${u.uid}:${u.token_version}:${generation}:${exp}`);
  }
}

/** What a media key is bound to: the account (numeric id and stable uid) and its session version */
export interface MediaAccount {
  id: number;
  uid: string;
  token_version: number;
}
