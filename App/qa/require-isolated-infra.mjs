#!/usr/bin/env node
/** Refuse a deceptively green integration run outside the disposable QA stack. */
const expected = {
  QA_REAL_INFRA: 'isolated-action-plan-qa-v1',
  QA_DB_HOST: 'qa-db',
  QA_S3_ENDPOINT: 'http://qa-s3:7070',
  QA_SMTP_HOST: 'qa-smtp',
  QA_DB_PASSWORD: 'qa-local-postgres-not-production',
  QA_S3_ACCESS: 'qa-access-only',
  QA_S3_SECRET: 'qa-local-s3-secret-not-production',
};
const forbidden = ['DATABASE_URL', 'S3_ENDPOINT', 'DOCKER_HOST', 'COMPOSE_PROJECT_NAME'];
if (Object.entries(expected).some(([name, value]) => process.env[name] !== value) ||
    forbidden.some((name) => Boolean(process.env[name]))) {
  console.error('Real infrastructure QA is allowed only inside disposable qa/compose.yml; use npm run qa:dev:docker:coverage on the host');
  process.exitCode = 2;
}
