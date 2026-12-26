import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { cookieNames, redactAuthBody, redactUrls, setCookieNames, REDACTED } from "./log-redaction.js";

describe("cookieNames", () => {
  it("keeps names and drops values", () => {
    expect(cookieNames("better-auth.session_token=abc123; vonzio_authed=1")).toEqual([
      "better-auth.session_token",
      "vonzio_authed",
    ]);
  });
  it("handles missing header", () => {
    expect(cookieNames(undefined)).toEqual([]);
    expect(cookieNames("")).toEqual([]);
  });
});

describe("setCookieNames", () => {
  it("drops values and attributes", () => {
    expect(
      setCookieNames([
        "better-auth.session_token=xyz; Path=/; HttpOnly",
        "vonzio_authed=1; Path=/; Max-Age=604800",
      ]),
    ).toEqual(["better-auth.session_token", "vonzio_authed"]);
  });
});

describe("redactAuthBody", () => {
  it("redacts token-like keys at any depth", () => {
    const body = JSON.stringify({
      session: { token: "s3cret", expiresAt: "2026-10-25", user: { id: "u1", email: "a@b.c" } },
      token: "top",
      list: [{ accessToken: "x" }],
    });
    expect(redactAuthBody(body)).toEqual({
      session: { token: REDACTED, expiresAt: "2026-10-25", user: { id: "u1", email: "a@b.c" } },
      token: REDACTED,
      list: [{ accessToken: REDACTED }],
    });
  });
  it("keeps error shapes readable", () => {
    expect(redactAuthBody(JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid" }))).toEqual({
      code: "INVALID_EMAIL_OR_PASSWORD",
      message: "Invalid",
    });
  });
  it("replaces non-JSON wholesale", () => {
    expect(redactAuthBody("opaque-token-value")).toBe(REDACTED);
  });
  it("passes empty through", () => {
    expect(redactAuthBody("")).toBe("");
  });
});

describe("redactUrls", () => {
  it.each([
    ["/ws?token=vz_SECRET", "/ws?token=[redacted]"],
    ["/v1/workspaces/w1/terminal?term=t1&vz=1&token=SECRET&x=2#f", "/v1/workspaces/w1/terminal?term=t1&vz=1&token=[redacted]&x=2#f"],
    ["/preview/c/8000/?_pvt=c%3Au%3A99%3ASECRET", "/preview/c/8000/?_pvt=[redacted]"],
    ["/?__vzc=SECRET&__vzc_code=SECRET", "/?__vzc=[redacted]&__vzc_code=[redacted]"],
    ["/api/github/callback?code=SECRET&state=SECRET&installation_id=5", "/api/github/callback?code=[redacted]&state=[redacted]&installation_id=5"],
    ["/v1/webhook/playbook/SECRET?a=1", "/v1/webhook/playbook/[redacted]?a=1"],
    ["/api/auth/reset-password/SECRET?callbackURL=%2F", "/api/auth/reset-password/[redacted]?callbackURL=%2F"],
    ["/?TOKEN=SECRET&token=SECRET", "/?TOKEN=[redacted]&token=[redacted]"],
  ])("hides the secret in %s", (url, expected) => {
    expect(redactUrls(url)).toBe(expected);
  });

  it("hides a secret in a URL passed as a parameter, however deep", () => {
    const inner = `https://p.example/x?a=1&_pvt=${encodeURIComponent("c:SECRET&SECRET")}&b=2`;
    const once = `/api/preview-auth?return=${encodeURIComponent(inner)}&container=c1`;
    const twice = `/login?next=${encodeURIComponent(once)}&z=1`;
    expect(redactUrls(once)).not.toContain("SECRET");
    expect(redactUrls(once)).toContain("%26b%3D2&container=c1");
    expect(redactUrls(twice)).not.toContain("SECRET");
    expect(redactUrls(twice)).toContain("&z=1");
  });

  it("leaves other parameters alone", () => {
    for (const url of ["/v1/tasks?status=done&page=2", "/x?tokens=5&not_pvt=1&barcode=9", "/v1/docs/token=1", "/v1/webhook/playbook/"]) {
      expect(redactUrls(url)).toBe(url);
    }
  });

  it("stays fast on a long line", () => {
    const started = performance.now();
    redactUrls("%3Ftoken%3D%26".repeat(50_000) + "?token=".repeat(50_000) + "%25".repeat(100_000));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("covers every line a server writes, which stay valid JSON", async () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: { level: "info", stream: { write: (s: string) => void lines.push(s) }, hooks: { streamWrite: redactUrls } },
    });
    app.get("/ok", async (request) => {
      request.log.warn({ url: "https://p.example/a.png?_pvt=SECRET", err: new Error('fetch "https://h/?key=SECRET" failed') }, "photo");
      return {};
    });
    await app.inject("/ok?token=SECRET");
    await app.inject("/missing?token=SECRET");
    await app.close();
    const text = lines.join("");
    expect(text).toContain("/missing?token=[redacted] not found");
    expect(text).toContain('https://h/?key=[redacted]\\" failed');
    expect(text).not.toContain("SECRET");
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });
});
