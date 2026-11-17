import workspace from '../../../package.json' with { type: 'json' };

/**
 * The version of Action Plan: the `version` of src/package.json, the one place where it is written.
 * `npm run version:set -- <x.y.z>` (from src/) changes it and every file that carries a copy.
 */
export const APP_VERSION: string = workspace.version;
