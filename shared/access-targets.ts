/** Only constant identifiers can leave the executor, never arbitrary path components or values. */
export const accessTargets = [
  '.env.local', '.env.production', '.env.development', '.env.test', '.env',
  '.aws/credentials', '.codex/auth.json', '.claude/.credentials.json', '.cursor/cli-config.json',
  '.docker/config.json', '.npmrc', '.netrc', '.git-credentials',
  '.ssh/id_rsa', '.ssh/id_ed25519', '.ssh', '.aws', '.gnupg', '.kube/config', '.kube',
  'workbench.sqlite.key', 'workbench.sqlite', 'account_secrets', '.octoday.preferences.json',
  '.front-day.preferences.json', '.octoday', '.front-day',
  'OCTODAY_CONTEXT_TOKEN', 'FRONT_DAY_CONTEXT_TOKEN', 'OCTODAY_PAIR_CODE', 'OCTODAY_MANAGER_TOKEN',
  'OCTODAY_ADMIN_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY',
  'environment', 'browserCookies', 'browserPasswords', 'certificate', 'home', 'root', 'Desktop', 'Documents', 'Downloads',
] as const

export type AccessTarget = typeof accessTargets[number]
