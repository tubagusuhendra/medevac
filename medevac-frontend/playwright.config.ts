import { defineConfig, devices } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

// E2E runs the real backend against TEST_DATABASE_URL (reset + seeded each run), never the dev DB (CLAUDE.md rule 15).
const env = parseEnv(readFileSync('../medevac-backend/.env', 'utf8'))
const testDb = env.TEST_DATABASE_URL
if (!testDb || !env.SEED_USER_PASSWORD) throw new Error('medevac-backend/.env needs TEST_DATABASE_URL and SEED_USER_PASSWORD')
if (new URL(testDb).pathname === new URL(env.DATABASE_URL ?? '').pathname) throw new Error('TEST_DATABASE_URL points at the dev database')
// Attachments go to a separate test bucket (P1.02), never the dev bucket.
const testBucket = env.TEST_S3_BUCKET
if (!testBucket || testBucket === env.S3_BUCKET) throw new Error('medevac-backend/.env needs TEST_S3_BUCKET, different from S3_BUCKET')
process.env.E2E_PASSWORD = env.SEED_USER_PASSWORD

const API = 'http://localhost:8001'
const WEB = 'http://localhost:5174'

export default defineConfig({
  testDir: 'e2e',
  // One flow, cases move between roles: run in order.
  workers: 1,
  timeout: 120_000,
  use: { baseURL: WEB, trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: [
    {
      command: 'uv run alembic downgrade base && uv run alembic upgrade head && uv run python -m seed && uv run uvicorn app.main:app --port 8001',
      cwd: '../medevac-backend',
      url: `${API}/health`,
      env: { DATABASE_URL: testDb, S3_BUCKET: testBucket, CORS_ORIGINS: JSON.stringify([WEB]) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npx vite --port 5174 --strictPort --bypass-lock',
      url: WEB,
      env: { VITE_API_BASE_URL: API },
      reuseExistingServer: false,
    },
  ],
})
