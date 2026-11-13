import { API_ROUTE, NETWORK_SETTINGS } from '@plan/config';
import type { NetworkListView, NetworkSettingsView } from '@plan/core';
import type { Log } from '../bootstrap.ts';
import { apiAddressesFrom, corsOriginsFrom, originOf, type ServerConfig } from '../config/env.ts';
import { hostOf, isHostAllowed, parseAllowedHosts, type AllowedHosts } from '../config/hosts.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, nowIso, parseJson, setSetting } from '../db/util.ts';
import type { Actor, Audit } from './audit.ts';
import { AppError } from './errors.ts';

/** The lists of the administration (null: the one of .env) */
export const SETTING_NETWORK = 'network';

interface Stored {
  allowedHosts: string[] | null;
  apiAddresses: string[] | null;
  corsOrigins: string[] | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

const EMPTY: Stored = { allowedHosts: null, apiAddresses: null, corsOrigins: null, updatedAt: null, updatedBy: null };

/** What every request reads: the effective lists */
export interface NetworkView {
  allowedHosts: AllowedHosts;
  corsOrigins: '*' | string[];
  /** Origins that may use the session cookie (the site's and those of the CORS list) */
  credentialed: string[];
  apiAddresses: string[];
}

type ListName = 'allowedHosts' | 'apiAddresses' | 'corsOrigins';

const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, NETWORK_SETTINGS.entriesMax) : null);

const invalid = (field: ListName, value: string, reason: string) =>
  new AppError(400, 'network-invalid', `The list «${field}» is not valid: ${reason}`, { params: { field, value: value.slice(0, 300), reason: reason.slice(0, 300) } });

/**
 * REQ_NETWORK_PANEL: the network settings the administration can change without editing .env: the
 * allowed hosts (ALLOWED_HOSTS), the addresses of the API (PUBLIC_API_URL, REQ_API_CHAIN) and the
 * CORS origins (CORS_ORIGINS). A list saved in the panel replaces the one of .env until it is
 * restored. API_BASE_PATH (the API belongs to its database), the trusted proxies of the gateway
 * and the cookie stay in .env only. Every replica reads the lists again every
 * NETWORK_SETTINGS.refreshMs (and at once after saving them itself); the site server learns them
 * from /api/instance and from the answers of the API to the hosts it asks about.
 */
export class NetworkSettings {
  private stored: Stored = EMPTY;
  private view: NetworkView;

  constructor(
    private readonly db: Db,
    private readonly cfg: ServerConfig,
    private readonly log: Log,
    private readonly audit: Audit,
  ) {
    this.view = this.compose(EMPTY);
  }

  /** The lists in force (synchronous: every request reads them) */
  current(): NetworkView {
    return this.view;
  }

  /** Reads the lists of the administration again (a broken value leaves the previous ones) */
  async refresh(): Promise<void> {
    try {
      const raw = parseJson<Record<string, unknown>>(await getSetting(this.db.kysely, SETTING_NETWORK), {});
      const stored: Stored = {
        allowedHosts: strings(raw['allowedHosts']),
        apiAddresses: strings(raw['apiAddresses']),
        corsOrigins: strings(raw['corsOrigins']),
        updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'] : null,
        updatedBy: typeof raw['updatedBy'] === 'string' ? raw['updatedBy'] : null,
      };
      this.view = this.compose(stored);
      this.stored = stored;
    } catch (e) {
      this.log.warn(`Network settings of the administration not applied (the previous ones stay): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The panel: every list as .env has it, as the administration saved it, and in force */
  panel(requestHost: string | undefined): NetworkSettingsView {
    const list = (env: string[], custom: string[] | null, effective: string[]): NetworkListView => ({ env, custom, effective });
    const v = this.view;
    const envCors = this.cfg.corsOrigins === '*' ? ['*'] : this.cfg.corsOrigins;
    return {
      allowedHosts: list([...this.cfg.allowedHosts.list], this.stored.allowedHosts, [...v.allowedHosts.list]),
      apiAddresses: list(this.cfg.apiAddresses, this.stored.apiAddresses, v.apiAddresses),
      corsOrigins: list(envCors, this.stored.corsOrigins, v.corsOrigins === '*' ? ['*'] : v.corsOrigins),
      apiBasePath: this.cfg.apiBasePath,
      publicUrl: this.cfg.publicUrl,
      currentHost: hostOf(requestHost).slice(0, 300),
      updatedAt: this.stored.updatedAt,
      updatedBy: this.stored.updatedBy,
    };
  }

  /**
   * Saves the lists of the administration (a list left out keeps its value; null restores the one of
   * .env). Refused when a list is not valid, or when the allowed hosts would leave out the address
   * the administrator is using right now (they would lock themselves out of the panel).
   */
  async save(by: Actor, body: Record<string, unknown>, requestHost: string | undefined, ip: string | null): Promise<NetworkSettingsView> {
    const next: Stored = { ...this.stored };
    const changed: string[] = [];
    for (const field of ['allowedHosts', 'apiAddresses', 'corsOrigins'] as const) {
      if (!(field in body)) continue;
      const raw = body[field];
      if (raw === null) {
        next[field] = null;
        changed.push(`${field}: .env`);
        continue;
      }
      if (!Array.isArray(raw) || raw.length > NETWORK_SETTINGS.entriesMax || raw.some((x) => typeof x !== 'string' || x.length > NETWORK_SETTINGS.entryMax))
        throw invalid(field, '', `a list of at most ${NETWORK_SETTINGS.entriesMax} texts of at most ${NETWORK_SETTINGS.entryMax} characters`);
      const items = [...new Set((raw as string[]).map((x) => x.trim()).filter(Boolean))];
      if (!items.length) throw invalid(field, '', 'the list is empty (restore the value of .env instead)');
      next[field] = items;
      changed.push(`${field}: ${items.length}`);
    }
    // Every list is checked as .env would be, together (the API addresses need allowed hosts)
    let view: NetworkView;
    try {
      view = this.compose(next, true);
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw invalid('allowedHosts', '', e instanceof Error ? e.message : String(e));
    }
    if (requestHost && !isHostAllowed(view.allowedHosts, requestHost))
      throw new AppError(400, 'network-locked', 'The allowed hosts must keep the address you are using now', { params: { host: hostOf(requestHost).slice(0, 300) } });
    const stamp = nowIso();
    const stored: Stored = { ...next, updatedAt: stamp, updatedBy: by.username };
    await setSetting(this.db.kysely, SETTING_NETWORK, JSON.stringify(stored));
    this.stored = stored;
    this.view = view;
    await this.audit.log(by, 'network-settings', changed.join('; ').slice(0, 500), ip);
    return this.panel(requestHost);
  }

  /** The lists of .env with those of the administration on top; `strict` reports which one is wrong */
  private compose(s: Stored, strict = false): NetworkView {
    const attempt = <T>(field: ListName, fn: () => T, fallback: () => T): T => {
      try {
        return fn();
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (strict) throw invalid(field, '', reason);
        this.log.warn(`Network settings: the list «${field}» of the administration is not valid (${reason}); the one of .env is used`);
        return fallback();
      }
    };
    const allowedHosts = s.allowedHosts ? attempt('allowedHosts', () => parseAllowedHosts(s.allowedHosts!.join(',')), () => this.cfg.allowedHosts) : this.cfg.allowedHosts;
    const corsOrigins = s.corsOrigins ? attempt('corsOrigins', () => corsOriginsFrom(s.corsOrigins!.join(','), 'corsOrigins'), () => this.cfg.corsOrigins) : this.cfg.corsOrigins;
    const apiAddresses = s.apiAddresses
      ? attempt('apiAddresses', () => apiAddressesFrom(s.apiAddresses!.join(','), allowedHosts, 'apiAddresses'), () => this.envApi(allowedHosts))
      : this.envApi(allowedHosts);
    const site = this.cfg.publicUrl ? [originOf(this.cfg.publicUrl)] : [];
    const credentialed = [...new Set([...site, ...(corsOrigins === '*' ? [] : corsOrigins.map((o) => o.toLowerCase()))])];
    return { allowedHosts, corsOrigins, credentialed, apiAddresses };
  }

  /** The addresses of .env, without those whose host the administration no longer allows */
  private envApi(allowed: AllowedHosts): string[] {
    const kept = this.cfg.apiAddresses.filter((a) => a === API_ROUTE.self || allowed.any || isHostAllowed(allowed, hostOf(a)));
    return kept.length ? kept : [API_ROUTE.self];
  }
}

