export default () => ({
  port: parseInt(process.env.PORT ?? '3001', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3000',
  // Comma-separated list of browser origins allowed to call the API with credentials.
  // FRONTEND_URL is always allowed; this is for extra origins (staging, a second domain).
  corsOrigins: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  timezone: process.env.FOOD_COURT_TIMEZONE ?? 'America/Chicago',
  supabase: {
    url: process.env.SUPABASE_URL ?? '',
    anonKey: process.env.SUPABASE_ANON_KEY ?? '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
    jwtSecret: process.env.SUPABASE_JWT_SECRET ?? '',
    storageBucket: process.env.SUPABASE_STORAGE_BUCKET ?? 'food-village-images',
  },
  database: {
    url: process.env.DATABASE_URL ?? '',
  },
});

/**
 * Required environment. Runs at module load via ConfigModule's `validate` hook, so a
 * misconfigured deploy fails to boot instead of silently signing and verifying tokens
 * with an empty secret — which anyone can reproduce.
 */
export function validateEnv(env: Record<string, unknown>): Record<string, unknown> {
  const nodeEnv = (env.NODE_ENV as string) ?? 'development';
  const isProduction = nodeEnv === 'production';
  const errors: string[] = [];

  const required = (key: string, minLength = 1) => {
    const value = env[key];
    if (typeof value !== 'string' || value.trim().length < minLength) {
      errors.push(
        minLength > 1
          ? `${key} is required and must be at least ${minLength} characters`
          : `${key} is required`,
      );
    }
  };

  // A 32-character floor keeps a placeholder like "secret" out of the signing path.
  required('SUPABASE_JWT_SECRET', 32);
  required('DATABASE_URL');

  if (isProduction) {
    required('SUPABASE_URL');
    required('SUPABASE_SERVICE_ROLE_KEY');
    required('FRONTEND_URL');
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n  - ${errors.join('\n  - ')}\n` +
        'See .env.example for the full list.',
    );
  }

  return env;
}
