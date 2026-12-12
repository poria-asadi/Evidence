import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import { requireSessionUser, type AccountUser } from '@/lib/auth';

// Admins are listed by username in ADMIN_USERNAMES (comma-separated). If it is
// unset, nobody can open the admin panel.
export function isAdmin(user: AccountUser): boolean {
  const admins = (env.ADMIN_USERNAMES ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  return admins.includes(user.username.toLowerCase());
}

/** Signed-out visitors go to sign-in; signed-in non-admins get a 404 so the panel stays hidden. */
export async function requireAdmin(returnTo: string): Promise<AccountUser> {
  const user = await requireSessionUser(returnTo);
  if (!isAdmin(user)) notFound();
  return user;
}

export type AdminOverview = {
  users: number; newUsers7d: number; newUsers30d: number; activeUsers7d: number;
  reviews: number; references: number; aiRequests: number; aiCostUsdNanos: number;
  aiCost30dUsdNanos: number; unpricedRequests: number;
};

export type AdminUserRow = {
  id: string; email: string; displayName: string; username: string | null;
  fieldOfStudy: string | null; educationLevel: string | null; emailVerifiedAt: number | null;
  createdAt: number; plan: string | null; status: string | null; balanceIrt: number | null;
  lastSignIn: number | null; lastAi: number | null; lastReviewUpdate: number | null;
  reviews: number; references: number; aiRequests: number; aiCostUsdNanos: number;
};

export type AdminReviewRow = {
  id: string; title: string | null; purpose: string; stage: string; ownerId: string;
  ownerUsername: string | null; ownerName: string; createdAt: number; updatedAt: number;
  references: number; screened: number; fullTexts: number; fullTextDecisions: number; extracted: number;
};

export type AdminUsageRow = {
  operation: string; model: string; requests: number; failed: number;
  costUsdNanos: number; unpriced: number; lastAt: number;
};

const DAY = 24 * 60 * 60 * 1000;

export async function adminOverview(): Promise<AdminOverview> {
  const now = Date.now();
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM users) AS users,
    (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers7d,
    (SELECT COUNT(*) FROM users WHERE created_at >= ?2) AS newUsers30d,
    (SELECT COUNT(*) FROM (
      SELECT user_id FROM ai_usage_events WHERE recorded_at >= ?1
      UNION SELECT user_id FROM account_sessions WHERE created_at >= ?1
      UNION SELECT owner_id FROM reviews WHERE updated_at >= ?1)) AS activeUsers7d,
    (SELECT COUNT(*) FROM reviews) AS reviews,
    (SELECT COUNT(*) FROM "references") AS "references",
    (SELECT COUNT(*) FROM ai_usage_events) AS aiRequests,
    (SELECT COALESCE(SUM(cost_usd_nanos), 0) FROM ai_usage_events) AS aiCostUsdNanos,
    (SELECT COALESCE(SUM(cost_usd_nanos), 0) FROM ai_usage_events WHERE recorded_at >= ?2) AS aiCost30dUsdNanos,
    (SELECT COUNT(*) FROM ai_usage_events WHERE cost_usd_nanos IS NULL) AS unpricedRequests`)
    .bind(now - 7 * DAY, now - 30 * DAY).first<AdminOverview>();
  return row!;
}

const USER_COLUMNS = `u.id, u.email, u.display_name AS displayName, c.username,
  u.field_of_study AS fieldOfStudy, u.education_level AS educationLevel,
  u.email_verified_at AS emailVerifiedAt, u.created_at AS createdAt,
  s.plan, s.status, w.balance_irt AS balanceIrt,
  (SELECT MAX(created_at) FROM account_sessions WHERE user_id = u.id) AS lastSignIn,
  (SELECT MAX(recorded_at) FROM ai_usage_events WHERE user_id = u.id) AS lastAi,
  (SELECT MAX(updated_at) FROM reviews WHERE owner_id = u.id) AS lastReviewUpdate,
  (SELECT COUNT(*) FROM reviews WHERE owner_id = u.id) AS reviews,
  (SELECT COUNT(*) FROM "references" r JOIN reviews v ON v.id = r.review_id WHERE v.owner_id = u.id) AS "references",
  (SELECT COUNT(*) FROM ai_usage_events WHERE user_id = u.id) AS aiRequests,
  (SELECT COALESCE(SUM(cost_usd_nanos), 0) FROM ai_usage_events WHERE user_id = u.id) AS aiCostUsdNanos
  FROM users u
  LEFT JOIN account_credentials c ON c.user_id = u.id
  LEFT JOIN subscriptions s ON s.user_id = u.id
  LEFT JOIN account_wallets w ON w.user_id = u.id`;

export async function adminUsers(): Promise<AdminUserRow[]> {
  const rows = await env.DB.prepare(`SELECT ${USER_COLUMNS} ORDER BY u.created_at DESC LIMIT 1000`)
    .all<AdminUserRow>();
  return rows.results;
}

export async function adminUser(userId: string): Promise<AdminUserRow | null> {
  return env.DB.prepare(`SELECT ${USER_COLUMNS} WHERE u.id = ?`).bind(userId).first<AdminUserRow>();
}

export async function adminReviews(ownerId?: string): Promise<AdminReviewRow[]> {
  const rows = await env.DB.prepare(`SELECT v.id, v.title, v.purpose, v.stage, v.owner_id AS ownerId,
    c.username AS ownerUsername, u.display_name AS ownerName,
    v.created_at AS createdAt, v.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM "references" WHERE review_id = v.id) AS "references",
    (SELECT COUNT(*) FROM screening_decisions WHERE review_id = v.id) AS screened,
    (SELECT COUNT(*) FROM full_text_files WHERE review_id = v.id) AS fullTexts,
    (SELECT COUNT(*) FROM full_text_decisions WHERE review_id = v.id) AS fullTextDecisions,
    (SELECT COUNT(DISTINCT reference_id) FROM extraction_records WHERE review_id = v.id) AS extracted
    FROM reviews v
    JOIN users u ON u.id = v.owner_id
    LEFT JOIN account_credentials c ON c.user_id = v.owner_id
    WHERE ?1 IS NULL OR v.owner_id = ?1
    ORDER BY v.updated_at DESC LIMIT 1000`).bind(ownerId ?? null).all<AdminReviewRow>();
  return rows.results;
}

export async function adminUsage(userId?: string): Promise<AdminUsageRow[]> {
  const rows = await env.DB.prepare(`SELECT operation, model, COUNT(*) AS requests,
    SUM(CASE WHEN http_status IS NOT NULL AND http_status >= 400 THEN 1 ELSE 0 END) AS failed,
    COALESCE(SUM(cost_usd_nanos), 0) AS costUsdNanos,
    SUM(CASE WHEN cost_usd_nanos IS NULL THEN 1 ELSE 0 END) AS unpriced,
    MAX(recorded_at) AS lastAt
    FROM ai_usage_events WHERE ?1 IS NULL OR user_id = ?1
    GROUP BY operation, model ORDER BY costUsdNanos DESC, requests DESC`)
    .bind(userId ?? null).all<AdminUsageRow>();
  return rows.results;
}

export async function adminRecentEvents(userId: string, limit = 50) {
  const rows = await env.DB.prepare(`SELECT id, operation, model, http_status AS httpStatus,
    cost_usd_nanos AS costUsdNanos, recorded_at AS recordedAt
    FROM ai_usage_events WHERE user_id = ? ORDER BY recorded_at DESC LIMIT ?`)
    .bind(userId, limit).all<{ id: string; operation: string; model: string; httpStatus: number | null;
      costUsdNanos: number | null; recordedAt: number }>();
  return rows.results;
}
