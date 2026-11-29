import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const projectRoot = new URL('../', import.meta.url)
const configPath = new URL('../supabase/config.toml', import.meta.url)
const testPath = new URL('./databaseIntegrity.test.sql', import.meta.url)
const config = readFileSync(configPath, 'utf8')
const projectId = config.match(/^\s*project_id\s*=\s*"([^"]+)"/m)?.[1]

if (!projectId) {
  throw new Error(`Could not read project_id from ${fileURLToPath(configPath)}.`)
}

const result = spawnSync(
  'docker',
  [
    'exec',
    '-i',
    `supabase_db_${projectId}`,
    'psql',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
  ],
  {
    input: readFileSync(testPath, 'utf8'),
    encoding: 'utf8',
  },
)

if (result.error) throw result.error
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
if (result.status !== 0) process.exitCode = result.status ?? 1
