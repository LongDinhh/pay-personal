export const APP_VERSION = '1.6.0';
export const DEFAULT_UPSTREAM_REPO = 'ptn1411/pay-personal';

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function normalizeUpstreamRepo(raw?: string | null): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || clean.includes('..') || !GITHUB_REPO_RE.test(clean)) {
    return DEFAULT_UPSTREAM_REPO;
  }
  return clean;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const match = String(raw || '')
    .trim()
    .match(/^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ? match[4].trim() : null,
  };
}

export function isNewerSemver(currentVersion: string, candidateVersion: string): boolean {
  const cur = parseSemver(currentVersion);
  const cand = parseSemver(candidateVersion);
  if (!cur || !cand) return false;
  // Never nudge stable installs onto pre-releases unless current itself is a pre-release
  if (cand.prerelease && !cur.prerelease) return false;

  if (cand.major !== cur.major) return cand.major > cur.major;
  if (cand.minor !== cur.minor) return cand.minor > cur.minor;
  if (cand.patch !== cur.patch) return cand.patch > cur.patch;
  if (cur.prerelease && !cand.prerelease) return true;
  return false;
}
