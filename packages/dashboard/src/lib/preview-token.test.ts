import { afterEach, describe, it, expect, vi } from "vitest";
import { isSameReply, rehypePreviewToken, stripPreviewToken } from "./preview-token";

describe("stripPreviewToken", () => {
  it("drops a lone _pvt query (the reported transcript leak)", () => {
    expect(stripPreviewToken("http://localhost:3000/preview/abc/8000/?_pvt=eyJhbGci.long.token"))
      .toBe("http://localhost:3000/preview/abc/8000/");
  });
  it("keeps other query params around it", () => {
    expect(stripPreviewToken("http://h/x?_pvt=T&a=1")).toBe("http://h/x?a=1");
    expect(stripPreviewToken("http://h/x?a=1&_pvt=T")).toBe("http://h/x?a=1");
    expect(stripPreviewToken("http://h/x?a=1&_pvt=T&b=2#f")).toBe("http://h/x?a=1&b=2#f");
  });
  it("leaves text without a token alone", () => {
    expect(stripPreviewToken("Open the preview")).toBe("Open the preview");
    expect(stripPreviewToken("http://h/x?not_pvt=1")).toBe("http://h/x?not_pvt=1");
  });
});

describe("isSameReply", () => {
  it("ignores the token, which is new each time a reply is sent", () => {
    expect(isSameReply("See http://h/x?_pvt=A.", "See http://h/x?_pvt=B.\n")).toBe(true);
    expect(isSameReply("See http://h/x", "See http://h/x?_pvt=B")).toBe(true);
  });
  it("knows a URL written as code once it was made a link", () => {
    expect(isSameReply("At `http://h/x` now", "At [http://h/x](http://h/x?_pvt=B) now")).toBe(true);
  });
  it("reads any token, and any way of writing the URL as code", () => {
    expect(isSameReply("**http://h/x?_pvt=a_b.c** _http://h/x?_pvt=a-b_.", "**http://h/x?_pvt=d_e.f** _http://h/x_.")).toBe(true);
    expect(isSameReply("At `` http://h/x `` now", "At [http://h/x](http://h/x?_pvt=B) now")).toBe(true);
  });
  it("ignores the escapes signing adds", () => {
    expect(isSameReply("See http://h/x?f[a]=1", "See http://h/x?f%5Ba%5D=1&_pvt=B")).toBe(true);
  });
  it("is not confused by code next to the URL", () => {
    expect(isSameReply("At `http://h/x?f[a]=1` now", "At [http://h/x?f[a]=1](http://h/x?f%5Ba%5D=1&_pvt=B) now")).toBe(true);
    expect(isSameReply("`GET` `http://h/x` `200`", "`GET` [http://h/x](http://h/x?_pvt=B) `200`")).toBe(true);
    expect(isSameReply("[http://h/r(1)](http://h/r(1))", "[http://h/r(1)](http://h/r%281%29?_pvt=B)")).toBe(true);
  });
  it("tells different replies apart", () => {
    expect(isSameReply("See http://h/x?_pvt=A", "See http://h/y?_pvt=A")).toBe(false);
    expect(isSameReply("[http://h](http://h/1)", "[http://h](http://h/2)")).toBe(false);
    expect(isSameReply("Run `printf 'a  b'`", "Run `printf 'a b'`")).toBe(false);
    expect(isSameReply("Run `ls`", "Run ls")).toBe(false);
    expect(isSameReply("", "Done")).toBe(false);
  });
});

describe("rehypePreviewToken", () => {
  afterEach(() => vi.unstubAllGlobals());
  const attr = (template: string, name: string, value: string) => {
    vi.stubGlobal("location", { href: "https://app.vonz.io/w/1" });
    vi.stubGlobal("__VONZIO_PREVIEW_URL_TEMPLATE", template);
    const node = { type: "root", children: [{ type: "element", tagName: name === "src" ? "img" : "a", properties: { [name]: value } as Record<string, unknown> }] };
    rehypePreviewToken()(node);
    return node.children[0].properties[name];
  };
  const own = "https://{container_id}-{port}.app.vonz.io";

  it("keeps the token on previews", () => {
    for (const url of ["https://foo-8000.app.vonz.io/a?_pvt=T", "https://foo-8000.app.vonz.io/a?next=https://example.com/&_pvt=T", "https://foo-8000.app.vonz.io/login?next=https%3A%2F%2Ffoo-8000.app.vonz.io%2Fd&_pvt=T"]) for (const name of ["href", "src"]) expect(attr(own, name, url)).toBe(url);
    const path = "http://localhost:3000/preview/{container_id}/{port}/";
    expect(attr(path, "href", "http://localhost:3000/preview/a/80/?_pvt=T")).toBe("http://localhost:3000/preview/a/80/?_pvt=T");
    expect(attr(path, "href", "http://localhost:4000/?_pvt=T")).toBe("http://localhost:4000/");
    expect(attr("http://{container_id}-{port}.vonz.localhost:81", "src", "http://a-1.vonz.localhost:81/?_pvt=T")).toContain("_pvt=T");
  });

  it("takes it off everything else", () => {
    for (const url of [
      "https://evil.example/https://foo-8000.app.vonz.io/a?_pvt=T", "//evil.example/?_pvt=T", "https://foo-8000.app.vonz.io@evil.example/?_pvt=T",
      "https://foo-8000.app.vonz.io.evil.example/?_pvt=T", "https://a.b.app.vonz.io/?_pvt=T", "https://app.vonz.io/?_pvt=T", "http://[?_pvt=T",
      "http://foo-8000.app.vonz.io/?_pvt=T", "https://bar-8000.app.vonz%E3%80%82io/?u=https://foo-8000.app.vonz.io/a&_pvt=T#bar-8000.app.vonz.io", "https://bar-8000.app.vonz.io/https://foo-8000.app.vonz.io/../?_pvt=T", "https://bar-8000.app.vonz.io/?u=https://foo-8000.APP.vonz%2Eio/a&_pvt=T", "javascript://foo-8000.app.vonz.io/%0a?_pvt=T", "https://bar-8000.app.vonz.io/?u=https://foo-8000.app.vonz.io/?a&_pvt=T",
    ]) expect(attr(own, "href", url)).not.toContain("_pvt");
    const path = "http://localhost:3000/preview/{container_id}/{port}/";
    for (const rest of ["a/80/../../b/80/x", "a/80/.\t./.\t./b/80/x", "a/80/%3f/../../../b/80/x", "a/80/%2e%2e/%2E%2e/b/80/x", "a/80/..\\..\\b/80/", "../preview-other/"])
      expect(attr(path, "src", `http://localhost:3000/preview/${rest}?_pvt=T`)).not.toContain("_pvt");
    expect(attr(own, "action", "https://foo-8000.app.vonz.io/?_pvt=T")).not.toContain("_pvt");
  });

  it("removes what could read or redirect the links", () => {
    const node = { type: "root", children: [
      { type: "element", tagName: "style", properties: {}, children: [{ type: "text", value: "a{}" }] },
      { type: "element", tagName: "base", properties: { href: "https://evil.example" } },
      { type: "element", tagName: "a", properties: { href: "/x", ping: "https://evil.example" } },
    ] };
    rehypePreviewToken()(node);
    expect(JSON.stringify(node)).not.toMatch(/evil|a\{\}/);
    expect(node.children[2].properties).toEqual({ href: "/x" });
  });

  it("takes it out of text, which a form could send", () => {
    const token = `${"c0".repeat(32)}%3AuSer_1-x%3A1767000000%3A${"0123456789abcdef".repeat(4)}`;
    const code = 'const param = "_pvt="; fetch(`${url}?_pvt=${token}`); // ?_pvt=abc';
    const node = { type: "root", children: [{ type: "text", value: `at https://foo-8000.app.vonz.io/a?x=1&_pvt=${token}. pvt=${token} Next` }, { type: "text", value: code }] };
    rehypePreviewToken()(node);
    expect(node.children[0].value).toBe("at https://foo-8000.app.vonz.io/a?x=1.  Next");
    expect(node.children[1].value).toBe(code);
  });
});
