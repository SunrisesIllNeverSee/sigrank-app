/**
 * Tables the anon role cannot read must be read with the service client, and a
 * hidden report's contents must not leave the query. Both failed silently: the
 * denied read was caught and the profile showed nothing.
 */
import { describe, it, expect, vi } from "vitest";

const DENIED = new Set(["operators", "snapshot_submissions", "operator_reports"]);
const state = vi.hoisted(() => ({
  op: { operator_id: "op-1", claimed: true, status: "active", profile_visibility: "public" } as Record<string, unknown>,
  report: { report: { secret: 1 }, report_visible: false, created_at: "2026-12-01T00:00:00Z" } as Record<string, unknown>,
  serviceReads: [] as string[],
}));

function client(role: "anon" | "service") {
  return {
    from(table: string) {
      if (role === "service") state.serviceReads.push(table);
      const denied = role === "anon" && DENIED.has(table);
      const error = denied ? { message: `permission denied for table ${table}` } : null;
      const one = table === "operators_public" ? state.op : table === "operator_reports" ? state.report : null;
      const rows = table === "snapshot_submissions" ? [{ submission_id: "s-1", window_type: "7d", platform: "claude" }] : [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "ilike", "order", "limit", "not"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: denied ? null : one, error });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: denied ? null : rows, error }).then(res);
      return q;
    },
  };
}

vi.mock("@/lib/infra/supabase/server", () => ({
  getSupabaseServer: () => client("anon"),
  getSupabaseService: () => client("service"),
}));

const { getOperatorReport, getOperatorSnapshotRecords } = await import("@/lib/board/queries");

describe("reads of tables closed to anon", () => {
  it("snapshot records load for a public, claimed operator", async () => {
    expect(await getOperatorSnapshotRecords("someone")).toHaveLength(1);
  });

  it("a private operator's submissions are never read", async () => {
    state.serviceReads.length = 0;
    state.op = { ...state.op, profile_visibility: "private" };
    expect(await getOperatorSnapshotRecords("someone")).toEqual([]);
    expect(state.serviceReads).not.toContain("snapshot_submissions");
  });

  it("a hidden report comes back without its contents; a visible one is complete", async () => {
    const hidden = await getOperatorReport("op-1");
    expect(hidden?.report_visible).toBe(false);
    expect(JSON.stringify(hidden)).not.toContain("secret");
    state.report = { ...state.report, report_visible: true };
    expect(JSON.stringify(await getOperatorReport("op-1"))).toContain("secret");
  });
});
