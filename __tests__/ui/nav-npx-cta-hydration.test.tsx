/**
 * REN-02 (2026-12-01 recovery): React #418 on "/".
 *
 * NavNpxCTA sits in the root layout and shows on "/" only. Production's
 * regenerated "/" HTML came out of the server without it while the browser
 * rendered it; that one-element difference failed hydration for the whole
 * document, and the client rebuild left a second copy of the layout's
 * Organization / WebSite JSON-LD in the DOM. The component now renders nothing
 * on the server whatever pathname the server sees, and appears after hydration.
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { NavNpxCTA } from "@/components/ui/NavNpxCTA";

/** A layout-shaped tree: a JSON-LD script, page content, then the CTA. */
function Shell() {
  return (
    <div id="shell">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: '{"@type":"Organization"}' }} />
      <main>board</main>
      <NavNpxCTA />
    </div>
  );
}

async function hydrate(serverPathname: string, clientPathname: string) {
  nav.pathname = serverPathname;
  const html = renderToString(<Shell />);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const recoverable: unknown[] = [];
  nav.pathname = clientPathname;
  await act(async () => {
    hydrateRoot(container, <Shell />, { onRecoverableError: (e) => recoverable.push(e) });
  });
  return { html, container, recoverable };
}

afterEach(() => {
  document.body.innerHTML = "";
  nav.pathname = "/";
});

describe("NavNpxCTA never takes part in the server HTML", () => {
  it.each(["/", "/index", "", "/board/all"])("server pathname %j renders no CTA markup", (p) => {
    nav.pathname = p;
    expect(renderToString(<NavNpxCTA />)).toBe("");
  });

  it("hydrates on / with no recoverable error, then shows the CTA once", async () => {
    const { container, recoverable } = await hydrate("/", "/");
    expect(recoverable).toEqual([]);
    expect(container.querySelectorAll(".fixed.bottom-5.right-5")).toHaveLength(1);
    expect(container.textContent).toContain("npx sigrank");
  });

  it("server and browser disagreeing about the pathname no longer breaks hydration", async () => {
    // the production case: the server did not see "/", the browser does
    const { html, container, recoverable } = await hydrate("/index", "/");
    expect(html).not.toContain("npx sigrank");
    expect(recoverable).toEqual([]);
    expect(container.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(1);
    expect(container.querySelectorAll(".fixed.bottom-5.right-5")).toHaveLength(1);
  });

  it("stays hidden off the homepage", async () => {
    const { container, recoverable } = await hydrate("/board/all", "/board/all");
    expect(recoverable).toEqual([]);
    expect(container.querySelector(".fixed.bottom-5.right-5")).toBeNull();
  });
});
