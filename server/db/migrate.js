'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { Pool } = require('pg')
const { insertAggregate, transaction } = require('./store')

// 003 依赖 001 建立的 xl_users 表：存量库直接应用，全新库在 001 之后补跑
async function applyNotify(client) {
  const notify = await client.query('SELECT 1 FROM xl_schema_migrations WHERE version = 3')
  if (notify.rowCount) return
  const file = '003_notify.sql'
  await client.query(fs.readFileSync(path.join(__dirname, 'migrations', file), 'utf8'))
  await client.query('INSERT INTO xl_schema_migrations (version, filename) VALUES (3, $1)', [file])
}

async function migrate(pool) {
  const migrated = await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('xinli-migrations'))")
    await client.query(`
      CREATE TABLE IF NOT EXISTS xl_schema_migrations (
        version INTEGER PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)
    const completed = await client.query('SELECT 1 FROM xl_schema_migrations WHERE version = 1')
    const conversations = await client.query('SELECT 1 FROM xl_schema_migrations WHERE version = 2')
    if (!conversations.rowCount) {
      const file = '002_conversations.sql'
      await client.query(fs.readFileSync(path.join(__dirname, 'migrations', file), 'utf8'))
      await client.query('INSERT INTO xl_schema_migrations (version, filename) VALUES (2, $1)', [file])
    }
    if (completed.rowCount) {
      await applyNotify(client)
      return 0
    }

    const oldTable = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'xl_plans' AND column_name = 'data'
       ) AS is_legacy`,
    )
    let legacyRows = []
    if (oldTable.rows[0].is_legacy) {
      const archive = await client.query("SELECT to_regclass('xl_plans_legacy') IS NOT NULL AS exists")
      if (archive.rows[0].exists) throw new Error('xl_plans_legacy 已存在，迁移已停止以保护数据库记录')
      await client.query('ALTER TABLE xl_plans RENAME TO xl_plans_legacy')
      const result = await client.query('SELECT id, data FROM xl_plans_legacy ORDER BY id')
      legacyRows = result.rows
    }

    const schema = fs.readFileSync(path.join(__dirname, 'migrations', '001_schema.sql'), 'utf8')
    await client.query(schema)
    for (const row of legacyRows) await insertAggregate(client, row.id, row.data)
    await client.query(
      'INSERT INTO xl_schema_migrations (version, filename) VALUES (1, $1)',
      ['001_schema.sql'],
    )
    await applyNotify(client)
    return legacyRows.length
  })
  if (migrated) console.log('Migrated and retained', migrated, 'legacy plans in xl_plans_legacy.')
}

if (require.main === module) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  migrate(pool)
    .then(() => console.log('PostgreSQL schema is ready.'))
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
    .finally(() => pool.end())
}

module.exports = { migrate }
