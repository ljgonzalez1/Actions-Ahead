/** All responses omit password and username; empty credentials in a save preserve existing encrypted credentials. */
export interface SmtpStatus {
  version: number;
  enabled: boolean;
  verified: boolean;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authentication: boolean;
  hasCredentials: boolean;
  from: string;
  fromName: string;
  testRecipient: string | null;
  challengeExpiresAt: string | null;
  attemptsRemaining: number | null;
  keyConfigured: boolean;
}
export interface SmtpDraft {
  version: number;
  enabled: boolean;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authentication: boolean;
  username: string;
  password: string;
  from: string;
  fromName: string;
}
