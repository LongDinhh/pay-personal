import type { RealtimeHub } from './realtime';

export interface Env {
  BACKUP_R2?: R2Bucket;
  BACKUP_S3_ENDPOINT?: string;
  BACKUP_S3_BUCKET?: string;
  BACKUP_S3_PREFIX?: string;
  BACKUP_S3_REGION?: string;
  BACKUP_S3_ACCESS_KEY_ID?: string;
  BACKUP_S3_SECRET_ACCESS_KEY?: string;
  DB: D1Database;
  ASSETS?: Fetcher;
  AI?: Ai;
  REALTIME_HUB?: DurableObjectNamespace<RealtimeHub>;
  ADMIN_PASSWORD?: string;
  STAFF_ACCOUNTS_ENABLED?: string;
  SESSION_SECRET?: string;
  INGEST_SECRET?: string;
  LADIPAGE_WEBHOOK_URL?: string;
  APP_TITLE?: string;
  ALLOW_LOCAL_WEBHOOKS?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  GOOGLE_CLIENT_ID?: string;
  ADMIN_ALLOWED_EMAILS?: string;
  GOOGLE_TTS_API_KEY?: string;
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  CF_AI_CATALOG_TOKEN?: string;
  WORKER_NAME?: string;
  UPSTREAM_REPO?: string;
}
