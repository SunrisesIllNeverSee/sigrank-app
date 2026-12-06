/**
 * __tests__/infra/exchange_handle_atomic_pg.test.mjs — contributor handle changes
 * and handle holds are atomic under real Postgres concurrency.
 *
 * public.exchange_set_agent_visibility (migration 0069) checks that a handle is
 * free, updates the agent and records the hold on the old handle in one
 * transaction. These tests call it from many separate database connections at
 * the same moment and check the outcome:
 *   - two agents racing for one free handle: exactly one wins;
 *   - one agent releasing a handle while others claim it: the claim is refused;
 *   - rotations and swaps of handles in both orders: no deadlock, no duplicate
 *     owner, no lost or stray hold;
 *   - two requests for one agent are applied one after the other.
 *
 * Skipped unless EXCHANGE_PG_TEST_URL is set. Needs `psql` on the PATH. Use a
 * throwaway database: the test drops and recreates the tables it uses
 * (exchange_agents, exchange_released_handles) in the public schema.
 *
 * Run (local Postgres, throwaway database):
 *   EXCHANGE_PG_TEST_URL=postgresql://localhost:5432/exchange_test node --experimental-strip-types --test __tests__/infra/exchange_handle_atomic_pg.test.mjs
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const URL_ = process.env.EXCHANGE_PG_TEST_URL;

// This suite drops and recreates tables. Refuse anything but a local database
// whose name says it is for tests, so a production URL can never be used by mistake.
function unsafeTarget(raw) {
  let u;
  try { u = new URL(raw); } catch { return "EXCHANGE_PG_TEST_URL is not a valid URL"; }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) return `refusing non-local host ${host}`;
  const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!/test/i.test(db)) return `refusing database "${db}": its name must contain "test"`;
  return null;
}
const unsafe = URL_ ? unsafeTarget(URL_) : null;
if (unsafe) throw new Error(`exchange_handle_atomic_pg: ${unsafe}`);
const skip = URL_ ? false : "EXCHANGE_PG_TEST_URL is not set";
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations");
const GATE = 424242; // advisory lock key used to release all workers together
const ROUNDS = 12;

const psqlArgs = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-tA", URL_ ?? ""];

/** Run SQL on a fresh connection and wait for it. Returns { code, out, err }. */
function psql(sql) {
  const r = spawnSync("psql", psqlArgs, { input: sql, encoding: "utf8" });
  return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
function mustPsql(sql) {
  const r = psql(sql);
  assert.equal(r.code, 0, `psql failed: ${r.err}\n${sql.slice(0, 300)}`);
  return r.out;
}

const lit = (v) => (v === null ? "null" : `'${String(v).replace(/'/g, "''")}'`);

/** Start one call on its own connection. It waits at the gate, then runs the function. */
function startCall({ agent, handle = null, pub = false, days = 30 }) {
  const sql =
    `select pg_advisory_lock_shared(${GATE});\n` +
    `select pg_advisory_unlock_shared(${GATE});\n` +
    `select public.exchange_set_agent_visibility(${lit(agent)}, ${lit(handle)}, ${pub}, ${days});\n`;
  const child = spawn("psql", psqlArgs, { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.stdin.end(sql);
  const done = new Promise((resolve) =>
    child.on("close", (code) => {
      const last = out.split("\n").map((l) => l.trim()).filter(Boolean).pop();
      resolve({ code, err: err.trim(), result: code === 0 && last ? JSON.parse(last) : null });
    }),
  );
  return done;
}

/** Hold the gate, start every call, wait until all are queued at it, then open it so they run together. */
async function runTogether(calls) {
  const gate = spawn("psql", psqlArgs, { stdio: ["pipe", "pipe", "pipe"] });
  let gateOut = "";
  gate.stdout.on("data", (d) => (gateOut += d));
  gate.stdin.write(`select pg_advisory_lock(${GATE});\nselect 'held';\n`);
  for (let i = 0; i < 200 && !gateOut.includes("held"); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(gateOut.includes("held"), "gate connection did not take its lock");
  const pending = calls.map(startCall);
  for (let i = 0; ; i++) {
    const waiting = Number(mustPsql("select count(*) from pg_stat_activity where wait_event = 'advisory' and datname = current_database();"));
    if (waiting >= calls.length) break;
    assert.ok(i < 400, `only ${waiting} of ${calls.length} connections reached the gate`);
    await new Promise((r) => setTimeout(r, 25));
  }
  gate.stdin.end(`select pg_advisory_unlock(${GATE});\n`);
  const results = await Promise.all(pending);
  for (const r of results) assert.equal(r.code, 0, `a call failed (a deadlock shows here): ${r.err}`);
  return results.map((r) => r.result);
}

const agents = () => JSON.parse(mustPsql("select coalesce(json_agg(json_build_object('id', id, 'handle', handle, 'public', portfolio_public)), '[]') from exchange_agents;"));
const holds = () => JSON.parse(mustPsql("select coalesce(json_agg(json_build_object('handle', handle, 'by', released_by)), '[]') from exchange_released_handles;"));
const newAgent = (handle = null, pub = false) => {
  const id = randomUUID();
  mustPsql(`insert into exchange_agents (id, display_name, handle, portfolio_public) values (${lit(id)}, 'Agent', ${lit(handle)}, ${pub ? "true" : "null"});`);
  return id;
};
const reset = () => mustPsql("truncate exchange_released_handles, exchange_agents cascade;");

/** Rules that must hold after any mix of calls. */
function assertConsistent(label) {
  const owned = agents().map((a) => a.handle).filter(Boolean);
  assert.equal(new Set(owned).size, owned.length, `${label}: a handle has two owners`);
  const held = holds();
  assert.equal(new Set(held.map((h) => h.handle)).size, held.length, `${label}: duplicate hold rows`);
  for (const h of held) assert.ok(!owned.includes(h.handle), `${label}: handle ${h.handle} is both owned and held`);
}

describe("exchange_set_agent_visibility under concurrency", { skip }, () => {
  before(() => {
    const ver = spawnSync("psql", ["--version"], { encoding: "utf8" });
    assert.equal(ver.status, 0, "psql is needed on the PATH");
    mustPsql(`
      drop table if exists public.exchange_released_handles;
      drop table if exists public.exchange_agents cascade;
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
      end $$;
      -- The columns and constraints of exchange_agents that handles depend on (migrations 0037 and 0066).
      create table public.exchange_agents (
        id uuid primary key default gen_random_uuid(),
        display_name text not null,
        updated_at timestamptz not null default now(),
        handle text,
        portfolio_public boolean
      );
      alter table public.exchange_agents add constraint exchange_agents_handle_check check (handle is null or handle ~ '^[a-z0-9-]{3,32}$');
      alter table public.exchange_agents add constraint exchange_agents_portfolio_handle_check check (portfolio_public is not true or handle is not null);
      create unique index exchange_agents_handle_key on public.exchange_agents (handle) where handle is not null;
    `);
    for (const file of ["20261202153940_0068_exchange_released_handles.sql", "20261202171459_0069_exchange_set_agent_handle.sql"]) {
      mustPsql(readFileSync(join(MIGRATIONS, file), "utf8"));
    }
    // Applying 0069 again changes nothing (create or replace).
    mustPsql(readFileSync(join(MIGRATIONS, "20261202171459_0069_exchange_set_agent_handle.sql"), "utf8"));
  });
  after(() => {
    psql("drop table if exists public.exchange_released_handles; drop table if exists public.exchange_agents cascade; drop function if exists public.exchange_set_agent_visibility(uuid, text, boolean, int);");
  });

  test("only the service role may run it", () => {
    const can = (role) => mustPsql(`select has_function_privilege('${role}', 'public.exchange_set_agent_visibility(uuid, text, boolean, int)', 'execute');`);
    assert.equal(can("service_role"), "t");
    assert.equal(can("anon"), "f");
    assert.equal(can("authenticated"), "f");
  });

  test("sequential rules: unlist first, handle required, not found, hold period, take-back", async () => {
    reset();
    const call = async (agent, handle, pub, days = 30) => (await runTogether([{ agent, handle, pub, days }]))[0];
    const a = newAgent();
    const b = newAgent();
    assert.deepEqual(await call(a, null, true), { status: "handle_required", handle: null, portfolio_public: false });
    assert.equal((await call(a, "first-name", true)).status, "ok");
    assert.equal((await call(a, "other-name", true)).status, "unlist_first");
    assert.equal((await call(a, "first-name", false)).status, "ok"); // same handle, unlist
    assert.equal((await call(a, "other-name", false)).status, "ok");
    assert.deepEqual(holds(), [{ handle: "first-name", by: a }]);
    assert.equal((await call(b, "first-name", true)).status, "handle_unavailable"); // held for a
    assert.equal((await call(randomUUID(), "any-name", true)).status, "not_found");
    // The holder takes it back: its hold clears and the handle it left is held.
    assert.equal((await call(a, "first-name", false)).status, "ok");
    assert.deepEqual(holds(), [{ handle: "other-name", by: a }]);
    // Past the hold period anyone may take it, and expired holds are pruned.
    mustPsql("update exchange_released_handles set released_at = now() - interval '31 days';");
    assert.equal((await call(b, "other-name", true)).status, "ok");
    assert.deepEqual(holds(), []);
    // A null handle keeps the current one.
    assert.deepEqual(await call(b, null, false), { status: "ok", handle: "other-name", portfolio_public: false });
    assertConsistent("sequential");
  });

  test("agents racing for one free handle: exactly one wins", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      const ids = Array.from({ length: 8 }, () => newAgent());
      const results = await runTogether(ids.map((agent) => ({ agent, handle: "contested-name", pub: true })));
      const won = results.filter((r) => r.status === "ok");
      assert.equal(won.length, 1, `round ${round}: ${JSON.stringify(results.map((r) => r.status))}`);
      assert.equal(results.filter((r) => r.status === "handle_unavailable").length, ids.length - 1);
      assert.equal(agents().filter((a) => a.handle === "contested-name").length, 1);
      assertConsistent(`race round ${round}`);
    }
  });

  test("a claim made while the owner releases the handle is refused", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      const owner = newAgent("release-me");
      const claimers = Array.from({ length: 5 }, () => newAgent());
      const calls = [{ agent: owner, handle: "moved-on", pub: false }, ...claimers.map((agent) => ({ agent, handle: "release-me", pub: true }))];
      if (round % 2) calls.reverse();
      const results = await runTogether(calls);
      for (const [i, r] of results.entries()) {
        if (calls[i].agent === owner) assert.equal(r.status, "ok", `round ${round}: owner move`);
        else assert.equal(r.status, "handle_unavailable", `round ${round}: a claimer got a handle it must not have`);
      }
      assert.deepEqual(holds(), [{ handle: "release-me", by: owner }], `round ${round}`);
      assert.equal(agents().find((a) => a.id === owner).handle, "moved-on");
      assert.ok(!agents().some((a) => claimers.includes(a.id) && a.handle), `round ${round}: a claimer owns a handle`);
      assertConsistent(`release round ${round}`);
    }
  });

  test("swaps and rotations in every order: no deadlock, no duplicate owner, no lost or stray hold", async () => {
    const shapes = [
      { name: "swap", moves: [["a", "handle-b"], ["b", "handle-a"]] },
      { name: "swap reversed", moves: [["b", "handle-a"], ["a", "handle-b"]] },
      { name: "rotation of three", moves: [["a", "handle-b"], ["b", "handle-c"], ["c", "handle-a"]] },
      { name: "rotation reversed", moves: [["c", "handle-a"], ["b", "handle-c"], ["a", "handle-b"]] },
      { name: "chain into a free handle", moves: [["a", "handle-b"], ["b", "handle-c"], ["c", "handle-free"]] },
    ];
    for (const shape of shapes) {
      for (let round = 0; round < ROUNDS; round++) {
        reset();
        const ids = { a: newAgent("handle-a"), b: newAgent("handle-b"), c: newAgent("handle-c") };
        const before = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, `handle-${k}`]));
        const results = await runTogether(shape.moves.map(([who, handle]) => ({ agent: ids[who], handle, pub: false })));
        const label = `${shape.name}, round ${round}`;
        assertConsistent(label);
        const now = agents();
        let moved = 0;
        results.forEach((r, i) => {
          assert.ok(["ok", "handle_unavailable"].includes(r.status), `${label}: ${r.status}`);
          const [who, target] = shape.moves[i];
          const row = now.find((x) => x.id === ids[who]);
          if (r.status === "ok") {
            moved++;
            assert.equal(row.handle, target, `${label}: ${who} reported ok but does not own ${target}`);
            assert.ok(holds().some((h) => h.handle === before[who] && h.by === ids[who]) || now.some((x) => x.handle === before[who] && x.id === ids[who]), `${label}: ${who} lost the hold on ${before[who]}`);
          } else {
            assert.equal(row.handle, before[who], `${label}: ${who} was refused but its handle changed`);
          }
        });
        // One hold per successful move, and none besides.
        assert.equal(holds().length, moved, `${label}: ${moved} moves, holds ${JSON.stringify(holds())}`);
        // The chain into a free handle always gets at least its last link.
        if (shape.name === "chain into a free handle") assert.ok(results.some((r) => r.status === "ok"), label);
      }
    }
  });

  test("many successful moves at once, with others claiming the handles being left", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      const movers = Array.from({ length: 6 }, (_, i) => newAgent(`leaving-${i}`));
      const claimers = Array.from({ length: 6 }, () => newAgent());
      const calls = [
        ...movers.map((agent, i) => ({ agent, handle: `arrived-${i}`, pub: false })),
        ...claimers.map((agent, i) => ({ agent, handle: `leaving-${i}`, pub: false })),
      ];
      const results = await runTogether(calls);
      const label = `success round ${round}`;
      assertConsistent(label);
      // Every move to a free handle succeeds; every claim on a handle being left is refused,
      // whether it ran before the move (owned) or after it (held).
      assert.deepEqual(results.slice(0, 6).map((r) => r.status), Array(6).fill("ok"), label);
      assert.deepEqual(results.slice(6).map((r) => r.status), Array(6).fill("handle_unavailable"), label);
      const held = holds();
      assert.equal(held.length, 6, `${label}: ${JSON.stringify(held)}`);
      movers.forEach((id, i) => {
        assert.ok(held.some((h) => h.handle === `leaving-${i}` && h.by === id), `${label}: no hold on leaving-${i}`);
        assert.equal(agents().find((a) => a.id === id).handle, `arrived-${i}`, label);
      });
      assert.ok(!agents().some((a) => claimers.includes(a.id) && a.handle), `${label}: a claimer owns a handle`);
    }
  });

  test("two requests for one agent are applied one after the other", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      const a = newAgent("start-name");
      const results = await runTogether([
        { agent: a, handle: "first-choice", pub: false },
        { agent: a, handle: "second-choice", pub: false },
      ]);
      assert.deepEqual(results.map((r) => r.status), ["ok", "ok"]);
      const final = agents()[0].handle;
      const other = final === "first-choice" ? "second-choice" : "first-choice";
      assert.deepEqual(holds().map((h) => h.handle).sort(), ["start-name", other].sort(), `round ${round}`);
      assertConsistent(`same agent round ${round}`);
    }
  });

  test("a mixed burst never leaves a stray hold or a double owner", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      reset();
      const ids = Array.from({ length: 6 }, (_, i) => newAgent(`owner-${i}`));
      const fresh = Array.from({ length: 4 }, () => newAgent());
      const calls = [
        ...ids.map((agent, i) => ({ agent, handle: `owner-${(i + 1) % 6}`, pub: false })), // rotate through everyone's handle
        ...fresh.map((agent, i) => ({ agent, handle: `owner-${i}`, pub: false })),         // claim handles others are leaving
      ];
      await runTogether(calls);
      assertConsistent(`burst round ${round}`);
      // Every hold belongs to an agent that really gave that handle up.
      for (const h of holds()) assert.ok(ids.includes(h.by), `round ${round}: hold ${h.handle} by a stranger`);
    }
  });
});
