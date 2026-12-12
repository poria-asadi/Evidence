import { env } from 'cloudflare:workers';

export type NewAccount = {
  email: string; username: string; firstName: string; lastName: string;
  fieldOfStudy: string; educationLevel: string; passwordHash: string;
  passwordSalt: string; passwordIterations: number;
};

// Email verification is off unless explicitly enabled. Set
// REQUIRE_EMAIL_VERIFICATION=true (with Resend configured) to turn it back on.
export function emailVerificationRequired(): boolean {
  return env.REQUIRE_EMAIL_VERIFICATION === 'true';
}

/** Creates the user, credentials, demo subscription and wallet. Returns the new user id,
 * or null when the email or username is already taken. */
export async function createAccount(account: NewAccount, emailVerifiedAt: number | null): Promise<string | null> {
  const userId = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO users (id, email, display_name, first_name, last_name,
        field_of_study, education_level, email_verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(userId, account.email, `${account.firstName} ${account.lastName}`, account.firstName,
          account.lastName, account.fieldOfStudy, account.educationLevel, emailVerifiedAt, now),
      env.DB.prepare(`INSERT INTO account_credentials
        (user_id, username, password_hash, password_salt, password_iterations, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(userId, account.username, account.passwordHash, account.passwordSalt,
          account.passwordIterations, now),
      env.DB.prepare(`INSERT INTO subscriptions (user_id, plan, status, updated_at)
        VALUES (?, 'demo', 'demo', ?)`)
        .bind(userId, now),
      env.DB.prepare('INSERT INTO account_wallets (user_id, balance_irt, updated_at) VALUES (?, 0, ?)')
        .bind(userId, now),
    ]);
  } catch {
    return null;
  }
  return userId;
}
