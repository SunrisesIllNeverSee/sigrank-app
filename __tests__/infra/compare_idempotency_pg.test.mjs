import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as callbackExecFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const execFile = promisify(callbackExecFile);
/** Runs only when standalone PostgreSQL binaries (initdb, pg_ctl, psql) are on the PATH; it starts its own throwaway server in a temp dir. */
test('compare SQL: concurrency, replay, conflict, isolation, rollback, expiry', async (t) => {
  try { await execFile('initdb', ['--version']); await execFile('pg_ctl', ['--version']); }
  catch { t.skip('Standalone PostgreSQL binaries unavailable; no external database is used'); return; }
  const root = await mkdtemp(path.join(tmpdir(), 'ora-compare-sql-'));
  const data = path.join(root, 'data');
  let started = false;
  const sql = async (statement) => (await execFile('psql', ['-X', '-h', root, '-p', '5432', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], { env: { ...process.env, PGHOST: root, PGPORT: '5432', PGDATABASE: 'postgres', PGUSER: process.env.USER } })).stdout.trim();
  const key = 'a'.repeat(64), body = 'b'.repeat(64), other = 'c'.repeat(64);
  const call = (k = key, b = body) => sql(`set role service_role; select public.increment_compare_idempotently('${k}','${b}');`);
  try {
    await execFile('initdb', ['-D', data, '-A', 'trust', '--no-locale']);
    await execFile('pg_ctl', ['-D', data, '-l', path.join(root, 'server.log'), '-o', `-h '' -k ${root}`, 'start']);
    started = true;
    await sql('create role anon; create role authenticated; create role service_role bypassrls; create table public.site_counters(key text primary key, value bigint not null, updated_at timestamptz); insert into public.site_counters values (\'comparisons_ran\',0,now()); grant select,update on public.site_counters to service_role;');
    await sql(await readFile(new URL('../../supabase/migrations/20261209080748_0070_compare_idempotency.sql', import.meta.url), 'utf8'));
    const results = await Promise.all(Array.from({ length: 12 }, () => call()));
    assert.equal(results.filter(r => r.endsWith('created')).length, 1);
    assert.equal(results.filter(r => r.endsWith('replayed')).length, 11);
    assert.equal(await sql('select value from site_counters'), '1');
    assert.match(await call(key, other), /conflict$/);
    assert.equal(await sql('select value from site_counters'), '1');
    await call(other);
    assert.equal(await sql('select value from site_counters'), '2');
    await assert.rejects(sql(`set role anon; select public.increment_compare_idempotently('${key}','${body}')`), /permission denied/);
    await assert.rejects(sql('set role authenticated; select * from public.compare_idempotency'), /permission denied/);
    await sql("alter table site_counters add constraint test_failure check(value < 3)");
    await assert.rejects(call('d'.repeat(64)), /test_failure/);
    assert.equal(await sql("select count(*) from compare_idempotency where key_hash = repeat('d',64)"), '0');
    assert.equal(await sql('select value from site_counters'), '2');
    await sql('alter table site_counters drop constraint test_failure');
    assert.match(await call('d'.repeat(64)), /created$/);
    await sql(`update compare_idempotency set expires_at = now() - interval '1 second' where key_hash = '${key}'`);
    assert.match(await call(key, other), /created$/);
    assert.match(await call(key, other), /replayed$/);
    assert.equal(await sql('select value from site_counters'), '4');
    await sql("delete from site_counters where key='comparisons_ran'");
    await assert.rejects(call('e'.repeat(64)), /Comparison counter unavailable/);
    assert.equal(await sql("select count(*) from compare_idempotency where key_hash = repeat('e',64)"), '0');
  } finally {
    if (started) await execFile('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    await rm(root, { recursive: true, force: true });
  }
});
