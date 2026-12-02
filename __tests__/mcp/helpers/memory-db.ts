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
    function execute(single: boolean) {
      return Promise.resolve().then(() => {
        let result = rows(table).filter((r) => predicates.every((p) => p(r)));
        if (op !== "select") writes.push({ table, op });
        if (op === "insert") {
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
      select: (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      eq: (k: string, v: unknown) => { predicates.push((r) => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { predicates.push((r) => r[k] !== v); return q; },
      in: (k: string, v: unknown[]) => { predicates.push((r) => v.includes(r[k])); return q; },
      contains: (k: string, v: unknown[]) => { predicates.push((r) => Array.isArray(r[k]) && v.every((x) => r[k].includes(x))); return q; },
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
      update: (v: Row) => { op = "update"; payload = v; return q; },
      delete: () => { op = "delete"; return q; },
      maybeSingle: () => execute(true),
      single: () => execute(true),
      then: (ok: (v: any) => any, bad: (e: any) => any) => execute(false).then(ok, bad),
    };
    return q;
  }
  return {
    tables,
    rows,
    from,
    writes,
    reset() { tables.clear(); writes.length = 0; n = 0; },
  };
})();
