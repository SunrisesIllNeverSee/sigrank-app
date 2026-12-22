import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/hall",
}));

vi.mock("@/components/live/fonts", () => ({ lbwFontVars: "" }));

import { WorkspaceShell } from "@/components/live/WorkspaceShell";

// Panels open expanded only above 1050px; jsdom's matchMedia reports a 1024px screen.
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WorkspaceShell panel collapse", () => {
  it("collapses on keyboard activation of HIDE and moves focus to the reopen tab, then back", () => {
    render(
      <WorkspaceShell active="hall" title="T" leftTitle="PROFILE · DRILL" left={<p>L</p>} rightTitle="OP" right={<p>R</p>}>
        <p>stage</p>
      </WorkspaceShell>,
    );
    const hide = screen.getByRole("button", { name: /collapse left sidebar/i });
    fireEvent.click(hide, { detail: 0 }); // keyboard Enter/Space
    const tab = screen.getByRole("button", { name: "Show PROFILE · DRILL panel" });
    expect(tab.getAttribute("aria-controls")).toBeNull();
    expect(document.activeElement).toBe(tab);
    expect(screen.queryByRole("button", { name: /collapse left sidebar/i })).toBeNull();
    fireEvent.click(tab);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /collapse left sidebar/i }));
  });
});
