// @vitest-environment node
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { allowedOrigin, OPENAI_CLIENT_ORIGINS } from "@/lib/mcp/security";

const URL_ = "https://analyst.signalaf.com/api/plugins/sigrank/mcp";
const req = (origin?: string) =>
  new NextRequest(URL_, { method: "POST", headers: origin ? { origin } : {} });

describe("allowedOrigin", () => {
  it("allows requests without an Origin header", () => {
    expect(allowedOrigin(req())).toBe(true);
  });

  it("allows the server's own origin", () => {
    expect(allowedOrigin(req("https://analyst.signalaf.com"))).toBe(true);
  });

  it.each(["https://platform.openai.com", "https://chatgpt.com"])(
    "allows %s only when the route passes the OpenAI set",
    origin => {
      expect(allowedOrigin(req(origin), OPENAI_CLIENT_ORIGINS)).toBe(true);
      expect(allowedOrigin(req(origin))).toBe(false);
    },
  );

  it.each([
    "https://evil.example",
    "https://platform.openai.com.evil.example",
    "http://platform.openai.com",
    "https://chatgpt.com:8443",
    "https://chatgpt.com/",
    "https://ChatGPT.com",
    "https://chat.openai.com",
    "null",
  ])("rejects %s even with the OpenAI set", origin => {
    expect(allowedOrigin(req(origin), OPENAI_CLIENT_ORIGINS)).toBe(false);
  });
});
