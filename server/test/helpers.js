import { randomBytes } from 'node:crypto';

/**
 * Testler gerçek PostgreSQL ister ve tabloları boşaltır: yalnızca TEST_DATABASE_URL ile çalışır,
 * geliştirme veritabanına (DATABASE_URL) asla dokunmaz. Önce bu veritabanına migration uygulayın.
 */
export const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL tanımlı değil';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://unused@localhost:1/unused',
  DATABASE_SSL: 'false',
  CLIENT_ORIGIN: 'http://localhost:5173',
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  GOOGLE_CLIENT_ID: 'test',
  GOOGLE_CLIENT_SECRET: 'test',
  GOOGLE_REDIRECT_URI: 'http://localhost:5173/cb',
});

export const { pool, query } = await import('../src/db/pool.js');
const { encrypt } = await import('../src/utils/crypto.js');

/** Boş veritabanında Google'a bağlı tek kullanıcı oluşturur, kimliğini döner. */
export async function resetWithUser() {
  await query('TRUNCATE users CASCADE');
  const { rows: [u] } = await query("INSERT INTO users (email, name, password_hash) VALUES ('test@example.com', 'Test', 'x') RETURNING id");
  await query(
    `INSERT INTO google_connections (user_id, access_token_enc, refresh_token_enc, token_expires_at, scope)
     VALUES ($1, $2, $2, now() + interval '1 day', 'webmasters')`,
    [u.id, encrypt('token')],
  );
  return u.id;
}
