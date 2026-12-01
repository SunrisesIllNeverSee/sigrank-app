/**
 * Bing Site Scan 2026-12-01 regressions:
 *  - avatar <img> carry a descriptive alt, never an empty one (Bing reports
 *    alt="" as "Alt attribute for images is missing");
 *  - /login, /signup and /share/four-degrees contribute no <h1> of their own:
 *    WorkspaceShell's h1.pagetitle is the page's single h1.
 */
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

import { LoginContent } from "@/components/auth/LoginContent";

afterEach(cleanup);

const AVATAR_FILES = [
  "components/board-mobile/BoardCards.tsx",
  "components/live/HallRail.tsx",
  "components/live/OperatorDock.tsx",
  "components/live/rows.tsx",
  "components/live/MoversRail.tsx",
  "components/live/LiveBoardWorkspace.tsx",
  "components/compare/CompareMatchup.tsx",
  "components/ui/AccountMenu.tsx",
];

describe("avatar images have descriptive alt text", () => {
  for (const f of AVATAR_FILES) {
    it(`${f} has no empty-alt avatar <img>`, () => {
      const src = readFileSync(f, "utf8");
      // No empty alt in any spelling, and every avatar goes through avatarAlt().
      expect(/<img[^>]*alt=(""|\{""\}|\{''\})/s.test(src)).toBe(false);
      const avatarImgs = src.match(/<img[^>]*avatar[^>]*>/gis) ?? [];
      expect(avatarImgs.length).toBeGreaterThan(0);
      for (const tag of avatarImgs) expect(tag).toMatch(/alt=\{avatarAlt\(/);
    });
  }
});

describe("single h1 per page", () => {
  for (const mode of ["signin", "signup"] as const) {
    it(`LoginContent (${mode}) renders no h1`, () => {
      const { container } = render(<LoginContent mode={mode} />);
      expect(container.querySelectorAll("h1").length).toBe(0);
      expect(container.querySelectorAll("h2").length).toBe(1);
    });
  }

  it.each([
    "app/login/page.tsx",
    "app/signup/page.tsx",
    "components/share/FourDegreesShareCard.tsx",
  ])("%s has no literal <h1>", (f) => {
    expect(readFileSync(f, "utf8")).not.toMatch(/<h1[\s>]/);
  });
});
