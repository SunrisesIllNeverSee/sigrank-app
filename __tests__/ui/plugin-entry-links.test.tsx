import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LearnCompareLinks } from "@/components/home/LearnCompareLinks";
import { MenuNav } from "@/components/mobile/MenuNav";
import MCPPage from "@/app/mcp/page";

vi.mock("server-only", () => ({}));

const text = (html: string) => html.replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("plugin entry links", () => {
  it("links the plugin page under the board and in the phone menu", () => {
    expect(renderToStaticMarkup(<LearnCompareLinks />)).toContain('href="/plugin"');
    expect(renderToStaticMarkup(<MenuNav active="board" onNavigate={() => {}} />)).toContain('href="/plugin"');
  });

  it.each(["LiveBoardWorkspace", "WorkspaceShell"])("links the plugin page in the %s bottom bar", (name) => {
    const source = readFileSync(`components/live/${name}.tsx`, "utf8");
    const bar = source.slice(source.indexOf('className="flinks"'));
    expect(bar.slice(0, bar.indexOf("</div>"))).toContain('href="/plugin"');
  });
});

describe("/mcp remote setup", () => {
  const html = text(renderToStaticMarkup(<MCPPage />));

  it("points to the plugin first", () => {
    expect(html.indexOf('href="/plugin"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="/plugin"')).toBeLessThan(html.indexOf("Remote endpoint"));
  });

  it("gives a working command or config for each client", () => {
    expect(html).toContain("claude mcp add --scope user --transport http sigrank https://signalaf.com/api/mcp");
    expect(html).toContain("codex mcp add sigrank --url https://signalaf.com/api/mcp");
    const json = html.match(/<pre[^>]*>(\{[\s\S]*?\})<\/pre>/)?.[1];
    expect(JSON.parse(json ?? "")).toEqual({
      mcpServers: { sigrank: { type: "http", url: "https://signalaf.com/api/mcp" } },
    });
  });
});
