/**
 * Minimal in-memory stand-in for the Supabase query builder, for Exchange tests.
 * No network, no credentials. Records every write so a test can assert that a
 * call wrote nothing.
 */
type Row = Record<string, any>;

export const memoryDb = (() => {
  const tables = new Map<string, Row[]>();
  const writes: Array<{ table: string; op: string }> = [];
  let n = 0;
  // Errors a test injects for a table (and optionally one operation). Each one fires once unless sticky.
  const faults: Array<{ table: string; op?: string; error: Row; sticky: boolean; columns?: RegExp }> = [];
  const rows = (table: string) => {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table)!;
  };
  function from(table: string) {
    let op = "select";
    let payload: Row | Row[] = {};
    const predicates: Array<(r: Row) => boolean> = [];
    const order: Array<{ key: string; ascending: boolean }> = [];
    let max = Infinity;
    let offset = 0;
    let head = false;
    let onConflict: string | undefined;
    let selected = "";
    function execute(single: boolean) {
      return Promise.resolve().then(() => {
        const fi = faults.findIndex((f) => f.table === table && (!f.op || f.op === op) && (!f.columns || f.columns.test(selected)));
        if (fi >= 0) {
          const f = faults[fi];
          if (!f.sticky) faults.splice(fi, 1);
          return { data: null, count: null, error: f.error };
        }
        let result = rows(table).filter((r) => predicates.every((p) => p(r)));
        if (op !== "select") writes.push({ table, op });
        if (op === "upsert") {
          const key = onConflict ?? "id";
          const incoming = Array.isArray(payload) ? payload : [payload];
          for (const r of incoming) {
            const existing = rows(table).find((x) => x[key] === (r as Row)[key]);
            if (existing) Object.assign(existing, structuredClone(r));
            else rows(table).push({ id: "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"), created_at: new Date().toISOString(), ...structuredClone(r) });
          }
          result = [];
        } else if (op === "insert") {
          result = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
            id: "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"),
            created_at: new Date().toISOString(),
            ...structuredClone(r),
          }));
          rows(table).push(...result);
        } else if (op === "update") {
          for (const r of result) Object.assign(r, structuredClone(payload));
        } else if (op === "delete") {
          tables.set(table, rows(table).filter((r) => !result.includes(r)));
        }
        const count = result.length;
        if (order.length) {
          result = [...result].sort((a, b) => {
            for (const o of order) {
              const cmp = a[o.key] < b[o.key] ? -1 : a[o.key] > b[o.key] ? 1 : 0;
              if (cmp) return o.ascending ? cmp : -cmp;
            }
            return 0;
          });
        }
        result = result.slice(offset, offset + max);
        if (single && result.length > 1) return { data: null, count, error: { message: "non-unique fixture query" } };
        return { data: head ? null : structuredClone(single ? (result[0] ?? null) : result), count, error: null };
      });
    }
    const q: any = {
      select: (c?: string, o?: { head?: boolean }) => { head = !!o?.head; selected = c ?? "*"; return q; },
      eq: (k: string, v: unknown) => { predicates.push((r) => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { predicates.push((r) => r[k] !== v); return q; },
      in: (k: string, v: unknown[]) => { predicates.push((r) => v.includes(r[k])); return q; },
      contains: (k: string, v: unknown[]) => { predicates.push((r) => Array.isArray(r[k]) && v.every((x) => r[k].includes(x))); return q; },
      gt: (k: string, v: any) => { predicates.push((r) => r[k] > v); return q; },
      gte: (k: string, v: any) => { predicates.push((r) => r[k] >= v); return q; },
      lte: (k: string, v: any) => { predicates.push((r) => r[k] <= v); return q; },
      lt: (k: string, v: any) => { predicates.push((r) => r[k] < v); return q; },
      not: (k: string, op: string, v: string) => {
        const list = op === "in" ? v.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")) : [];
        predicates.push((r) => !list.includes(r[k]));
        return q;
      },
      // PostgREST `or` filter: comma-separated `column.op.value` terms (is.null, eq, gt, gte, lt, lte).
      or: (expr: string) => {
        const terms = expr.split(",").map((t) => {
          const [col, op, ...rest] = t.split(".");
          return { col, op, value: rest.join(".") };
        });
        predicates.push((r) => terms.some(({ col, op, value }) => {
          const v = r[col];
          if (op === "is") return value === "null" ? v === null || v === undefined : v === value;
          if (v === null || v === undefined) return false;
          if (op === "eq") return String(v) === value;
          if (op === "gt") return v > value;
          if (op === "gte") return v >= value;
          if (op === "lt") return v < value;
          if (op === "lte") return v <= value;
          return false;
        }));
        return q;
      },
      order: (key: string, o?: { ascending?: boolean }) => { order.push({ key, ascending: o?.ascending !== false }); return q; },
      limit: (v: number) => { max = v; return q; },
      range: (a: number, b: number) => { offset = a; max = b - a + 1; return q; },
      insert: (v: Row | Row[]) => { op = "insert"; payload = v; return q; },
      upsert: (v: Row | Row[], o?: { onConflict?: string }) => { op = "upsert"; payload = v; onConflict = o?.onConflict; return q; },
      update: (v: Row) => { op = "update"; payload = v; return q; },
      delete: () => { op = "delete"; return q; },
      maybeSingle: () => execute(true),
      single: () => execute(true),
      then: (ok: (v: any) => any, bad: (e: any) => any) => execute(false).then(ok, bad),
    };
    return q;
  }
  // Stored procedures a test provides. A name with no handler answers as PostgREST does for a function that does not exist.
  const rpcHandlers = new Map<string, (args: Row) => Row | Promise<Row>>();
  const rpcCalls: Array<{ name: string; args: Row }> = [];
  function rpc(name: string, args: Row = {}) {
    return Promise.resolve().then(async () => {
      rpcCalls.push({ name, args });
      const handler = rpcHandlers.get(name);
      if (!handler) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` } };
      return handler(args);
    });
  }
  return {
    tables,
    rows,
    from,
    rpc,
    rpcHandlers,
    rpcCalls,
    writes,
    /** Make the next matching call on `table` (optionally one operation) answer with this error. */
    fail(table: string, error: Row, opts: { op?: string; sticky?: boolean; columns?: RegExp } = {}) { faults.push({ table, op: opts.op, error, sticky: !!opts.sticky, columns: opts.columns }); },
    reset() { rpcHandlers.clear(); rpcCalls.length = 0; tables.clear(); writes.length = 0; faults.length = 0; n = 0; },
  };
})();
