import { readFileSync } from 'node:fs';

/**
 * Docker Swarm secrets are files, never entries in a service's environment or image.
 * The direct environment setting and its *_FILE counterpart must not both be populated:
 * silently choosing one would make rotations and emergency revocations ambiguous.
 */
export const FILE_SECRETS = [
  'ADMIN_PASSWORD', 'INITIAL_USER_PASSWORD', 'DB_PASSWORD', 'JWT_SECRET',
  'GATEWAY_SECRET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'SMTP_PASSWORD',
  'VAPID_PRIVATE_KEY',
] as const;

export function resolveSecretFiles(input: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...input };
  for (const name of FILE_SECRETS) {
    const path = env[`${name}_FILE`]?.trim();
    if (!path) continue;
    if (env[name]) throw new Error(`${name} and ${name}_FILE cannot both be configured`);
    let contents: string;
    try {
      contents = readFileSync(path, 'utf8');
    } catch {
      // Never print a secret path containing sensitive tenant or host information.
      throw new Error(`${name}_FILE cannot be read`);
    }
    // Swarm secrets may be created with a trailing newline. Preserve every
    // other character, in particular punctuation inside passwords.
    const value = contents.replace(/\r?\n$/, '');
    if (!value || /[\r\n\0]/.test(value)) throw new Error(`${name}_FILE must contain one nonempty line`);
    env[name] = value;
  }
  return env;
}
