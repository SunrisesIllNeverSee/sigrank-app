// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import matter from "gray-matter";
import { describe, expect, it } from "vitest";
import { GET, HEAD } from "@/app/.well-known/agent-skills/index.json/route";

describe("Agent Skills Discovery draft v0.2.0", () => {
  it("serves the opaque version identifier and required single-artifact entry fields", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const index = await response.json();
    expect(index.$schema).toBe("https://schemas.agentskills.io/discovery/0.2.0/schema.json");
    expect(index.skills).toHaveLength(1);
    const skill = index.skills[0];
    expect(skill.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(skill.name.length).toBeLessThanOrEqual(64);
    expect(skill.description.length).toBeGreaterThan(0);
    expect(skill.description.length).toBeLessThanOrEqual(1024);
    expect(skill.type).toBe("skill-md");
    expect(skill.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(skill).not.toHaveProperty("files");
    expect(skill).not.toHaveProperty("package");
    expect(index).not.toHaveProperty("version");
  });

  it("pins the exact shipped raw bytes and matching frontmatter, failing on artifact drift", async () => {
    const indexUrl = new URL("https://signalaf.com/.well-known/agent-skills/index.json");
    const { skills } = await GET().json();
    const skill = skills[0];
    const artifactUrl = new URL(skill.url, indexUrl);
    expect(artifactUrl.origin).toBe(indexUrl.origin);
    expect(artifactUrl.pathname).toBe("/plugins/signalaf-reference/skills/signalaf-reference/SKILL.md");
    const publicRoot = resolve(process.cwd(), "public");
    const artifactPath = resolve(publicRoot, `.${artifactUrl.pathname}`);
    expect(artifactPath.startsWith(`${publicRoot}${sep}`)).toBe(true);
    const bytes = readFileSync(artifactPath);
    expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(skill.digest);
    const { data } = matter(bytes.toString("utf8"));
    expect(data.name).toBe(skill.name);
    expect(data.description).toBe(skill.description);
    expect(`sha256:${createHash("sha256").update(Buffer.concat([bytes, Buffer.from("\n")])).digest("hex")}`).not.toBe(skill.digest);
  });

  it("supports HEAD without a response body and with matching metadata", async () => {
    const response = HEAD();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect([...response.headers]).toEqual([...GET().headers]);
  });
});
