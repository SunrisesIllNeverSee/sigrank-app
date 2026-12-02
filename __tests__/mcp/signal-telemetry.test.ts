// @vitest-environment node
/** Signal lifecycle analytics: acceptance is a Steward's passed verification, nothing else. */
import { afterEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => vi.fn(async (_d: string, _e: string, _p?: Record<string, unknown>) => {}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: captured }));

import { recordSignalLifecycle, signalTrafficClass } from "@/lib/exchange/signal-telemetry";

afterEach(() => {
  captured.mockClear();
  delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
});

describe("signal lifecycle telemetry", () => {
  it("counts only a passed verification as accepted", async () => {
    for (const outcome of ["passed", "failed", "inconclusive", "verifier_error"]) {
      await recordSignalLifecycle("verification_recorded", { attempt_id: "a1", outcome, traffic_class: "external" });
    }
    await recordSignalLifecycle("verification_recorded", { attempt_id: "a1", outcome: "passed", repeat: true, traffic_class: "external" });
    await recordSignalLifecycle("attempt_submitted", { attempt_id: "a1", outcome: "passed", traffic_class: "external" });
    await recordSignalLifecycle("proposal_linked", { proposal_id: "p1", traffic_class: "unclassified" });
    const props = captured.mock.calls.map((c) => c[2]!);
    expect(captured.mock.calls.every((c) => c[1] === "exchange_signal_lifecycle")).toBe(true);
    expect(props.map((p) => p.accepted)).toEqual([true, false, false, false, false, false, false]);
    expect(props.every((p) => p.$process_person_profile === false)).toBe(true);
  });

  it("the controlled actor list wins; otherwise the Steward's classification applies", () => {
    process.env.EXCHANGE_CONTROLLED_ACTOR_IDS = "actor-test, actor-two";
    expect(signalTrafficClass("actor-test")).toBe("controlled");
    expect(signalTrafficClass("actor-test", "external")).toBe("controlled");
    expect(signalTrafficClass("someone-else")).toBe("unclassified");
    expect(signalTrafficClass("someone-else", "controlled")).toBe("controlled");
    expect(signalTrafficClass(null, "bogus")).toBe("unclassified");
  });

  it("a failing analytics client never throws into the caller", async () => {
    captured.mockRejectedValueOnce(new Error("posthog down"));
    await expect(recordSignalLifecycle("attempt_started", { attempt_id: "a1", traffic_class: "unclassified" })).resolves.toBeUndefined();
  });
});
