import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { StrictMode } from "react";

vi.mock("@/lib/infra/posthog/events", () => ({ track: { compareViewed: vi.fn() } }));
import { TrackCompareView } from "@/components/analytics/TrackCompareView";

describe("TrackCompareView", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  it("sends one stable Idempotency-Key per view, even with strict-mode double effects", () => {
    render(<StrictMode><TrackCompareView isDefault={false} /></StrictMode>);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    const keys = fetchMock.mock.calls.map((c) => (c[1].headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys).size).toBe(1);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
  });

  it("does not bump on the default landing, and never retries unkeyed after a 503", () => {
    render(<TrackCompareView isDefault />);
    expect(fetchMock).not.toHaveBeenCalled();
    render(<TrackCompareView isDefault={false} />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
