import { runCommand } from './cli/commands.ts';

/**
 * Entry point of the API image: «node server.mjs [command]».
 *   serve (default)   HTTP server (several instances run behind the gateway)
 *   migrate           migrations, secrets, administrator and first user (once, before serving)
 *   backup            the PostgreSQL backup worker (its own container, REQ_BACKUP_SYNC)
 *   check <file>      checks a tasks.yaml
 *   docs [folder]     rewrites the prompt.docx of data/examples/<es|en|pt>/
 *   db:export / db:import / db:rollback / uid [n]
 */
runCommand(process.argv.slice(2)).catch((e: unknown) => {
  console.error(`[plan] ERROR: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
