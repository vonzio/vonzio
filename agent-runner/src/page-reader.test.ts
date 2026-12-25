import { afterEach, describe, expect, it, vi } from "vitest";
import { readPage, realDeps, type Download, type PageDeps } from "./page-reader.js";
import { pageText } from "./page-text.js";

const long = "All about this subject, in plain words. ".repeat(20);

function deps(got: Partial<Download> & { html?: string }, over: Partial<PageDeps> = {}) {
  return {
    download: vi.fn(async (url: string) => ({ status: 200, contentType: "text/html; charset=utf-8", url, body: Buffer.from(got.html ?? ""), ...got })),
    render: vi.fn(async () => null),
    pdfText: vi.fn(async () => "text of the PDF"),
    ask: vi.fn(async () => null),
    save: vi.fn(async () => "/tmp/vonzio-pages/x.md"),
    ...over,
  } satisfies PageDeps;
}

describe("pageText", () => {
  it("keeps what a reader sees, main part first", () => {
    const { title, text } = pageText(
      `<html><head><title> My  page </title><style>.x{}</style></head><body><nav><a href="/menu">Menu</a></nav>
       <main><nav>Tabs</nav><h1>Hello</h1><script>var price="$1"</script><p hidden>secret</p>
       <p>See <a href="/a?b=1">this</a>, <a href="https://other.org/x">that</a>, <a href="#top">top</a> and <a href="javascript:x()">run</a>.</p></main>
       <footer>From $899</footer></body></html>`, "https://site.org/page");
    expect(title).toBe("My page");
    expect(text).toBe("# Hello\n\nSee [this](/a?b=1), [that](https://other.org/x), top and run.\n\n[Menu](/menu)\n\nFrom $899");
  });

  it("writes tables as rows", () => {
    const { text } = pageText("<table><tr><th>Model</th><th>Price</th></tr><tr><td>A</td><td>$1</td></tr></table>", "https://a.b");
    expect(text).toContain("| Model | Price |\n| A | $1 |");
  });
});

describe("readPage", () => {
  it("gives a short page to the agent as it is", async () => {
    const d = deps({ html: `<title>T</title><main><p>${long}</p></main>` });
    const out = await readPage({ url: "a.b/x", question: "q" }, d);
    expect(d.download).toHaveBeenCalledWith("https://a.b/x");
    expect(out).toMatch(/^Page: T\nURL: https:\/\/a\.b\/x\nWhat follows comes from the web page\./);
    expect(out).toContain("All about this subject");
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.render).not.toHaveBeenCalled();
  });

  it("opens a page with hardly any text in the browser", async () => {
    const d = deps({ html: `<div id="root"></div>` }, { render: vi.fn(async () => `<main>${long}</main>`) });
    expect(await readPage({ url: "https://a.b", question: "q" }, d)).toContain("Read in a browser");
  });

  it("does so when only the main part is missing, or when asked to", async () => {
    const render = vi.fn(async () => `<main>${long}</main>`);
    await readPage({ url: "https://a.b", question: "q" }, deps({ html: `<main></main><footer>${long}</footer>` }, { render }));
    await readPage({ url: "https://a.b", question: "q", use_browser: true }, deps({ html: `<main>${long}</main>` }, { render }));
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("keeps the downloaded page when the browser does no better", async () => {
    const d = deps({ html: "<p>Small but complete.</p>" });
    expect(await readPage({ url: "https://a.b", question: "q" }, d)).toContain("Small but complete.");
  });

  it("says so when a page is gone or can't be reached", async () => {
    const gone = deps({ status: 404, html: "<p>Not here</p>" });
    expect(await readPage({ url: "https://a.b", question: "q" }, gone)).toContain("HTTP 404");
    expect(gone.render).not.toHaveBeenCalled();
    const down = deps({}, { download: vi.fn(async () => { throw new Error("no such host"); }) });
    expect(await readPage({ url: "https://a.b", question: "q" }, down)).toBe("Could not open https://a.b/: no such host");
    expect(await readPage({ url: "file:///etc/passwd", question: "q" }, down)).toBe("Not a web address: file:///etc/passwd");
  });

  it("has the small model answer from a long page", async () => {
    const d = deps({ html: `<main>${long.repeat(40)}</main>` }, { ask: vi.fn(async () => "It costs $899.") });
    const out = await readPage({ url: "https://a.b", question: "price?" }, d);
    expect(d.ask).toHaveBeenCalledWith("price?", expect.stringContaining("All about"));
    expect(out).toContain("It costs $899.");
    expect(out).toContain("/tmp/vonzio-pages/x.md");
    expect(out.length).toBeLessThan(1000);
  });

  it("cuts a long page when there is no small model, or it fails", async () => {
    const d = deps({ html: `<main>${long.repeat(40)}</main>` }, { ask: vi.fn(async () => { throw new Error("down"); }) });
    const out = await readPage({ url: "https://a.b", question: "q" }, d);
    expect(out).toMatch(/\[Cut here\. The whole text \(\d+ characters\) is in \/tmp\/vonzio-pages\/x\.md/);
    expect(out.length).toBeLessThan(21_000);
  });

  it("reads PDFs and plain text, and leaves other files alone", async () => {
    expect(await readPage({ url: "https://a.b", question: "q" }, deps({ contentType: "application/pdf" }))).toContain("text of the PDF");
    expect(await readPage({ url: "https://a.b", question: "q" }, deps({ contentType: "application/json", html: '{"a":1}' }))).toContain('{"a":1}');
    expect(await readPage({ url: "https://a.b", question: "q" }, deps({ contentType: "image/png", html: "x" }))).toContain("is a file (image/png");
  });

  it("reads pages in other encodings", async () => {
    const d = deps({ contentType: "text/html; charset=iso-8859-1", body: Buffer.from("<p>Lom\xe9</p>", "latin1") });
    expect(await readPage({ url: "https://a.b", question: "q" }, d)).toContain("Lomé");
  });
});

describe("the small model", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("is asked only when it isn't the main one", async () => {
    const fetchSpy = vi.fn(async () => Response.json({ content: [{ type: "thinking" }, { type: "text", text: "yes" }] }));
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:1/");
    vi.stubEnv("ANTHROPIC_DEFAULT_SONNET_MODEL", "main");
    vi.stubEnv("ANTHROPIC_DEFAULT_HAIKU_MODEL", "main");
    expect(await realDeps.ask("q", "page")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.stubEnv("ANTHROPIC_DEFAULT_HAIKU_MODEL", "small");
    expect(await realDeps.ask("q", "page")).toBe("yes");
    expect(fetchSpy).toHaveBeenCalledWith("http://127.0.0.1:1/v1/messages", expect.objectContaining({ body: expect.stringContaining('"model":"small"') }));
  });
});
