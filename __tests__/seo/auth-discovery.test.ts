// @vitest-environment node
import { describe, it, expect } from "vitest";
import { GET as authDoc } from "@/app/auth.md/route";
import { GET as resource } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as issuer } from "@/app/.well-known/oauth-authorization-server/route";

describe("truthful anonymous authentication discovery", () => {
  it("serves public resource metadata without unsupported bearer or issuer claims", async () => {
    const response = await resource();
    expect(response.status).toBe(200);
    const metadata = await response.json();
    expect(metadata.resource).toBe("https://signalaf.com");
    for (const field of ["authorization_servers", "scopes_supported", "bearer_methods_supported"]) {
      expect(metadata).not.toHaveProperty(field);
    }
    expect(metadata.public_post_endpoints).toContain("https://signalaf.com/api/v1/ingest-parse");
    expect(metadata.protected_endpoints).toContain("https://signalaf.com/api/v1/snapshots");
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("does not impersonate the upstream browser identity provider", async () => {
    const response = await issuer();
    expect(response.status).toBe(404);
    const metadata = await response.json();
    expect(metadata.error).toBe("oauth_authorization_server_not_supported");
    expect(metadata).not.toHaveProperty("issuer");
    expect(metadata).not.toHaveProperty("registration_endpoint");
  });

  it("documents distinct credential paths in public Markdown", async () => {
    const response = await authDoc();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
    const body = await response.text();
    expect(body).toMatch(/^---\n/);
    expect(body).toContain("X-Agent-Signature");
    expect(body).toContain("x-exchange-agent-key");
    expect(body).toContain("session cookie");
    expect(body).not.toContain("/oauth/token");
    expect(body).not.toContain('"type": "oauth_2.0"');
  });
});
