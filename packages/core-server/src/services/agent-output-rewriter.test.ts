import { describe, it, expect } from "vitest";
import { rewriteAgentImages, type RewriteContext } from "./agent-output-rewriter.js";

const baseCtx: RewriteContext = {
  fullContainerId: "abc123def456",
  userId: "usr_test",
  containerName: "hardcorewright",
  previewUrlTemplate: "http://{container_id}-{port}.vonz.localhost",
  signToken: (cid, uid) => `${cid}:${uid}:9999999999:deadbeef`,
};

describe("rewriteAgentImages", () => {
  it("returns input unchanged when no images present", () => {
    const out = rewriteAgentImages("Hello world.", baseCtx);
    expect(out.textWithUrls).toBe("Hello world.");
    expect(out.textWithoutImages).toBe("Hello world.");
    expect(out.images).toHaveLength(0);
  });

  it("injects _pvt token into preview-URL markdown images", () => {
    const text = "Here's the butterfly:\n\n![Butterfly](http://hardcorewright-8000.vonz.localhost/butterfly.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithUrls).toContain("_pvt=abc123def456%3Ausr_test%3A9999999999%3Adeadbeef");
    expect(out.images).toHaveLength(1);
    expect(out.images[0].alt).toBe("Butterfly");
    expect(out.images[0].url).toContain("?_pvt=");
  });

  it("rewrites raw HTML <img> tags with src attribute", () => {
    const text = `Here it is: <img alt="Foo" src="http://hardcorewright-8000.vonz.localhost/foo.png">`;
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithUrls).toContain("_pvt=");
    expect(out.images).toHaveLength(1);
    expect(out.images[0].alt).toBe("Foo");
  });

  it("ignores non-preview URLs (external CDNs, wikipedia, etc.)", () => {
    const text = "![Wikipedia](https://upload.wikimedia.org/butterfly.jpg)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithUrls).toBe(text);
    expect(out.images).toHaveLength(0);
  });

  it("ignores preview URLs for OTHER containers (different name)", () => {
    const text = "![Sneaky](http://attacker-8000.vonz.localhost/secret.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithUrls).toBe(text);
    expect(out.images).toHaveLength(0);
  });

  it("ignores relative paths (agent didn't use the full URL template)", () => {
    const text = "![X](butterfly.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithUrls).toBe(text);
    expect(out.images).toHaveLength(0);
  });

  it("strips matched image refs from textWithoutImages but keeps surrounding text", () => {
    const text = "Here's a butterfly:\n\n![Butterfly](http://hardcorewright-8000.vonz.localhost/butterfly.png)\n\nIt's pretty.";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithoutImages).toBe("Here's a butterfly:\n\nIt's pretty.");
    expect(out.images).toHaveLength(1);
  });

  it("deduplicates images appearing twice in the same text", () => {
    const text = "First ![A](http://hardcorewright-8000.vonz.localhost/a.png) then ![A again](http://hardcorewright-8000.vonz.localhost/a.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.images).toHaveLength(1);
  });

  it("handles multiple distinct preview images", () => {
    const text = "![One](http://hardcorewright-8000.vonz.localhost/a.png) and ![Two](http://hardcorewright-8000.vonz.localhost/b.jpg)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.images).toHaveLength(2);
    expect(out.images.map((i) => i.alt)).toEqual(["One", "Two"]);
  });

  it("matches any port on the preview subdomain (4-5 digits)", () => {
    const text = "![dev](http://hardcorewright-5173.vonz.localhost/preview.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.images).toHaveLength(1);
  });

  it("supports https + prod preview templates", () => {
    const prodCtx: RewriteContext = {
      ...baseCtx,
      previewUrlTemplate: "https://{container_id}-{port}.app.vonz.io",
    };
    const text = "![pic](https://hardcorewright-8000.app.vonz.io/pic.png)";
    const out = rewriteAgentImages(text, prodCtx);
    expect(out.images).toHaveLength(1);
    expect(out.images[0].url).toContain("https://");
    expect(out.images[0].url).toContain("?_pvt=");
  });

  it("replaces existing _pvt query param rather than appending a second one", () => {
    const text = "![pic](http://hardcorewright-8000.vonz.localhost/pic.png?_pvt=stale)";
    const out = rewriteAgentImages(text, baseCtx);
    // Should contain exactly one ?_pvt= (not stale; refreshed)
    const matches = out.textWithUrls.match(/_pvt=/g) ?? [];
    expect(matches.length).toBe(1);
    expect(out.textWithUrls).not.toContain("stale");
  });

  it("preserves alt text when stripping HTML <img>", () => {
    const text = `<img alt="Tower" src="http://hardcorewright-8000.vonz.localhost/tower.png">`;
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.images[0].alt).toBe("Tower");
    expect(out.textWithoutImages).toBe("");
  });

  it("only signs the token once even with multiple matched images", () => {
    let signCalls = 0;
    const ctx: RewriteContext = {
      ...baseCtx,
      signToken: () => { signCalls++; return "token-value"; },
    };
    const text = "![A](http://hardcorewright-8000.vonz.localhost/a.png) ![B](http://hardcorewright-8000.vonz.localhost/b.png)";
    rewriteAgentImages(text, ctx);
    expect(signCalls).toBe(1);
  });

  it("strips refs even when URL.toString normalizes the original (uppercase host, default port)", () => {
    // URL constructor lowercases the host and may drop default ports.
    // The single-pass strip uses the ORIGINAL raw URL so this still works.
    const text = "Look at this: ![Up](http://Hardcorewright-8000.vonz.localhost/up.png)";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.images).toHaveLength(1);
    expect(out.textWithoutImages).toBe("Look at this:");
    // textWithUrls keeps the alt and uses the normalized signed URL.
    expect(out.textWithUrls).toContain("?_pvt=");
  });

  it("does not sign a token when no images match", () => {
    let signCalls = 0;
    const ctx: RewriteContext = {
      ...baseCtx,
      signToken: () => { signCalls++; return "x"; },
    };
    rewriteAgentImages("Plain text. ![External](https://example.com/x.png)", ctx);
    expect(signCalls).toBe(0);
  });
});

describe("rewriteAgentImages — clickable link signing", () => {
  it("signs a markdown link to a preview URL", () => {
    const out = rewriteAgentImages(
      "Open it at [the app](http://hardcorewright-3000.vonz.localhost/users)",
      baseCtx,
    );
    expect(out.textWithoutImages).toContain("[the app](http://hardcorewright-3000.vonz.localhost/users?_pvt=");
  });

  it("signs a bare preview URL", () => {
    const out = rewriteAgentImages(
      "It's live: http://hardcorewright-3000.vonz.localhost/api",
      baseCtx,
    );
    expect(out.textWithoutImages).toMatch(/http:\/\/hardcorewright-3000\.vonz\.localhost\/api\?_pvt=/);
  });

  it("keeps trailing sentence punctuation out of the signed URL", () => {
    const out = rewriteAgentImages(
      "See http://hardcorewright-3000.vonz.localhost/api.",
      baseCtx,
    );
    // Trailing period preserved, not absorbed into the URL.
    expect(out.textWithoutImages.endsWith(".")).toBe(true);
    expect(out.textWithoutImages).toContain("/api?_pvt=");
  });

  it("does not sign external links", () => {
    const text = "Docs at [here](https://example.com/guide) and https://google.com";
    const out = rewriteAgentImages(text, baseCtx);
    expect(out.textWithoutImages).toBe(text);
  });

  describe("next to markdown", () => {
    const url = "http://hardcorewright-3000.vonz.localhost/docs";
    const signed = (text: string) => rewriteAgentImages(text, { ...baseCtx, signToken: () => "T" }).textWithUrls;

    it("leaves the formatting around a URL alone", () => {
      expect(signed(`**${url}**`)).toBe(`**${url}?_pvt=T**`);
      expect(signed(`**${url}**, then`)).toBe(`**${url}?_pvt=T**, then`);
      expect(signed(`_${url}_ and ~~${url}~~`)).toBe(`_${url}?_pvt=T_ and ~~${url}?_pvt=T~~`);
      expect(signed(`|${url}|x|`)).toBe(`|${url}?_pvt=T|x|`);
      expect(signed(`<${url}>`)).toBe(`<${url}?_pvt=T>`);
    });

    it("makes a link of inline code that is only a preview URL", () => {
      expect(signed(`Live at \`${url}\` if you like. Run \`npm i\`.`)).toBe(`Live at [${url}](${url}?_pvt=T) if you like. Run \`npm i\`.`);
      expect(signed("See `https://example.com/x`")).toBe("See `https://example.com/x`");
      expect(signed(`\`${url}/{id}\``)).toBe(`\`${url}/{id}\``);
    });

    it("leaves other code as written", () => {
      for (const text of [
        `\`curl ${url}\``,
        `\`\`a \` ${url}\`\``,
        `\`\`\`bash\ncurl ${url}\n\`\`\``,
        `~~~\n${url}\n~~~`,
        `\`\`\`\n${url}`,
        `- item\n  \`\`\`\n  curl ${url}\n  \`\`\``,
      ]) expect(signed(text)).toBe(text);
      expect(signed(`\`\`\`\nx\n\`\`\`\n${url}`)).toBe(`\`\`\`\nx\n\`\`\`\n${url}?_pvt=T`);
    });

    it("signs a link whose label is code, and a URL after a stray backtick", () => {
      expect(signed(`[\`docs\`](${url})`)).toBe(`[\`docs\`](${url}?_pvt=T)`);
      expect(signed(`a \` b\n\n${url} \` c`)).toBe(`a \` b\n\n${url}?_pvt=T \` c`);
    });

    it("never gives the token to a URL that only looks like the preview", () => {
      const host = "http://hardcorewright-3000.vonz.localhost";
      for (const evil of [`${host}\\@evil.example/`, `${host}\\.evil.example/`, `${host}@evil.example/`, `${host}&#64;evil.example/`, `${host}&commat;evil.example/`, `${host}.evil.example/`, `${host}%40evil.example/`]) {
        for (const text of [evil, `[Open](${evil})`, `![x](${evil})`, `<img src="${evil}">`, `\`${evil}\``]) expect(signed(text)).toBe(text);
      }
      expect(signed(`${host}:80/a`)).toBe(`${host}:80/a?_pvt=T`);
    });

    it("never gives the token to a site whose URL has the preview's in it", () => {
      const evil = "https://evil.example/";
      for (const text of [
        `[Open](${evil}a(b)/${url})`, `[Open](${evil}${url} 'x')`, `${evil}a(b)/${url}`, `${evil}a(b)*${url}`, `${evil}${url}`,
        `<a href="${evil}${url}">Open</a>`, `<a href="${evil} ${url}">Open</a>`, `[Open](${evil}\`${url}\` 'x')`, `[Open](${evil}?u=${url})`,
        `<a href="//evil.example/[x](${url})">open</a>`, `<a title=">" href="//evil.example/[x](${url})">open</a>`,
        `<a href="//evil.example/![x](${url})">open</a>`, `[a](//evil.example/x((b))/[y](${url}))`, `[a](//evil.example/![y](${url}))`,
        `[a\nb](<//evil.example/ ${url}>)`, `[1]: <//evil.example/ ${url}>`,
        `[1]: //evil.example/${url}`, `[1]: http:evil.example/${url}`, `[1]: \\\\evil.example/${url}`, `[Open](//evil.example/${url} (title))`, `[Open\nnow](//evil.example/${url})`, `<a\nhref="//evil.example/ ${url}">open</a>`, `<img src="${url}\n\n${evil}">`, `<img src="${url}<${evil}">`, `${url}*${evil}`, `${url}*/https://evil.example/`, `${url}*www.evil.example/*`, `[Open](<${evil}\\> ${url}>)`,
        `![x](${url}([click](//evil.example/)`, `[open](//evil.example/<img/src="${url}">)`, `<a href='//evil.example/<img src="${url}">'>open</a>`,
        `<a href=${" ".repeat(30)}"${evil}> ${url}">open</a>`, `${url}/_=www.evil.example/`, `www.evil.example~${url}`, `<a x==" href="${evil}?x=> ${url}">Open</a>`, `[a <http:evil.example/_[x](${url})`, `[a](//evil.example/![x](${url})![x](${url}))`, `${evil}(![x](${url})${url})`, `![a <http:evil.example/_![x](${url})`, `<img src="<a href="//evil.example/</a> ${url}" title=">">`,
      ]) expect(signed(text)).toBe(text);
    });

    it("signs links that touch each other, or follow a tag", () => {
      expect(signed(`[a](${url})/[b](${url}) <b>${url}</b> 1 < 2 ${url}`)).toBe(
        `[a](${url}?_pvt=T)/[b](${url}?_pvt=T) <b>${url}?_pvt=T</b> 1 < 2 ${url}?_pvt=T`,
      );
      expect(signed(`|${url}|${url}|`)).toBe(`|${url}?_pvt=T|${url}?_pvt=T|`);
      expect(signed(`When \`i <len\`, open ${url}`)).toBe(`When \`i <len\`, open ${url}?_pvt=T`);
      expect(signed(`\`\`\`\npsql <schema.sql\n\`\`\`\n\nLive:${url}`)).toBe(`\`\`\`\npsql <schema.sql\n\`\`\`\n\nLive:${url}?_pvt=T`);
    });

    it("signs what earlier formatting, brackets or names could hide", () => {
      expect(signed(`See _details_ and ~~old~~ at ${url}/file_`)).toBe(`See _details_ and ~~old~~ at ${url}/file_?_pvt=T`);
      expect(signed(`It runs (${url}).`)).toBe(`It runs (${url}?_pvt=T).`);
      expect(signed(`![Shot](${url}/www.example.com.png)`)).toBe(`![Shot](${url}/www.example.com.png?_pvt=T)`);
      expect(rewriteAgentImages(`<div style="margin:0.5rem" class='a b' hidden><img src="${url}/a.png"></div>`, baseCtx).images).toHaveLength(1);
    });

    it("is not put off by what ordinary replies have before a link or an image", () => {
      for (const before of [
        "Load time <200ms, preview: ", "Error rate <0.1% and x<10/s: ", "Fixed `<div class=\"card\"` -> ", "```bash\nsort <data\n```\n\n",
        '<div class="w-1/2">', '<div style="background: url(/a.png)">', '<a href="https://example.com/x">', "|![a](https://example.com/a.png)|",
        "[a](https://example.com/a)", "url=", "path/to: ", "a & b? ",
      ]) {
        const image = `${before}![x](${url}/a.png)\n\n> Note`;
        expect([before, rewriteAgentImages(image, baseCtx).images.length]).toEqual([before, 1]);
        expect(signed(image)).toBe(`${before}![x](${url}/a.png?_pvt=T)\n\n> Note`);
        expect(signed(`${before}[x](${url}/a)\n\n> Note`)).toBe(`${before}[x](${url}/a?_pvt=T)\n\n> Note`);
      }
      expect(rewriteAgentImages(`<img src="${url}/my photo.png">`, baseCtx).images[0].url).toContain(`${url}/my%20photo.png?_pvt=`);
      for (const q of ["redirect_uri=https://example.com/cb", "u=https://www.example.com", "u=www.example.com"]) expect(signed(`[x](${url}/a?${q})`)).toBe(`[x](${url}/a?${q}&_pvt=T)`);
    });

    it("signs links with brackets in the label, spaces in the address, or next to others in a table", () => {
      for (const label of ["Open /users/[id]", "Preview [dev]", "Preview \\[dev\\]"]) expect(signed(`[${label}](${url}/a)`)).toBe(`[${label}](${url}/a?_pvt=T)`);
      expect(signed(`[Report](<${url}/Q4 report.pdf>)`)).toBe(`[Report](<${url}/Q4%20report.pdf?_pvt=T>)`);
      expect(signed(`|Web|https://example.com|${url}/|`)).toBe(`|Web|https://example.com|${url}/?_pvt=T|`);
      expect(signed(`![x](${url}/shot-www.example.com.png)`)).toBe(`![x](${url}/shot-www.example.com.png?_pvt=T)`);
      for (const before of ["Use `_token` with", "__Note__:"]) expect(signed(`${before} ${url}/a?key=abc_`)).toBe(`${before} ${url}/a?key=abc_&_pvt=T`);
    });

    it("signs a URL that has another as a parameter", () => {
      expect(signed(`${url}?next=https://example.com/`)).toBe(`${url}?next=https://example.com/&_pvt=T`);
    });

    it("signs every image of a table", () => {
      const md = rewriteAgentImages(`|![a](${url}/a.png)|![b](${url}/b.png)|`, baseCtx);
      expect(md.images).toHaveLength(2);
      const html = rewriteAgentImages(`<tr><td><img src="https://example.com/x.png"></td><td><img src="${url}/a.png"></td><td><img src="${url}/b.png"></td></tr>`, baseCtx);
      expect(html.images).toHaveLength(2);
    });

    it("signs an image in a tag with attributes", () => {
      const out = rewriteAgentImages(`<p align="center" style="margin: 0"><img src="${url}/a.png"></p>`, baseCtx);
      expect(out.images).toHaveLength(1);
      expect(out.textWithoutImages).not.toContain("<img");
    });

    it("signs URLs with brackets in them, whole", () => {
      expect(signed(`${url}?filter[status]=open`)).toBe(`${url}?filter%5Bstatus%5D=open&_pvt=T`);
      expect(signed(`[Report](${url}/report(1).pdf)`)).toBe(`[Report](${url}/report%281%29.pdf?_pvt=T)`);
      expect(signed(`${url}\\\nNext`)).toBe(`${url}?_pvt=T\\\nNext`);
    });

    it("signs both URLs of a linked image, and leaves a reference link alone", () => {
      expect(signed(`[![Shot](${url}/a.png)](${url})`)).toBe(`[![Shot](${url}/a.png?_pvt=T)](${url}?_pvt=T)`);
      expect(signed(`[\`${url}\`][1]`)).toBe(`[\`${url}\`][1]`);
      expect(signed(`_Ready at\n${url}_`)).toBe(`_Ready at\n${url}?_pvt=T_`);
    });

    it("knows where a sentence's formatting ends", () => {
      expect(signed(`**See ${url}** now`)).toBe(`**See ${url}?_pvt=T** now`);
      expect(signed(`*see ${url}*.`)).toBe(`*see ${url}?_pvt=T*.`);
      expect(signed(`_see ${url}_.`)).toBe(`_see ${url}?_pvt=T_.`);
      expect(signed(`${url}?q=a*b`)).toBe(`${url}?q=a%2Ab&_pvt=T`);
      expect(signed(`| ${url}?x=1\\|2 | ok |`)).toBe(`| ${url}?x=1\\|2&_pvt=T | ok |`);
    });

    it("ends a code block at its own fence only", () => {
      const block = `\`\`\`\n\`\`\`bash\n${url}\n\`\`\``;
      expect(signed(`${block}\n${url}`)).toBe(`${block}\n${url}?_pvt=T`);
      expect(signed(`\`\`\`a\`b\`\`\`\n${url}`)).toBe(`\`\`\`a\`b\`\`\`\n${url}?_pvt=T`);
      expect(signed(`a \` b\r\n\r\n${url} \` c`)).toBe(`a \` b\r\n\r\n${url}?_pvt=T \` c`);
    });

    it("signs a link whose address is in angle brackets", () => {
      expect(signed(`[Open](<${url}>)`)).toBe(`[Open](<${url}?_pvt=T>)`);
      expect(signed("[Open](<https://example.com/a b>)")).toBe("[Open](<https://example.com/a b>)");
    });

    it("does not put a link inside a link or an image", () => {
      expect(signed(`![\`${url}\`](${url})`)).toBe(`![\`${url}\`](${url}?_pvt=T)`);
      expect(signed(`[\`${url}\`](${url} "Docs")`)).toBe(`[\`${url}\`](${url}?_pvt=T "Docs")`);
      expect(signed(`[\`${url}\`](/docs)`)).toBe(`[\`${url}\`](/docs)`);
      expect(signed(`\`${url}\\\``)).toBe(`\`${url}\\\``);
    });

    it("knows a code block that starts in a list item", () => {
      expect(signed(`- ~~~\n  ${url}\n  ~~~\n\n${url}`)).toBe(`- ~~~\n  ${url}\n  ~~~\n\n${url}?_pvt=T`);
      expect(signed(`1. \`\`\`\n   x\n   \`\`\`\n${url}`)).toBe(`1. \`\`\`\n   x\n   \`\`\`\n${url}?_pvt=T`);
    });

    it("changes nothing else in the URL", () => {
      expect(signed(`${url}_ ${url}~`)).toBe(`${url}_?_pvt=T ${url}~?_pvt=T`);
      expect(signed(`${url}?%5Fpvt=OLD&a=1`)).toBe(`${url}?a=1&_pvt=T`);
      const root = "http://hardcorewright-3000.vonz.localhost";
      expect(signed(root)).toBe(`${root}?_pvt=T`);
      expect(signed(`${root}/a?q=x%20y&_pvt=OLD#top`)).toBe(`${root}/a?q=x%20y&_pvt=T#top`);
    });
  });
});

describe("rewriteAgentImages — what is and is not an image", () => {
  const base = "http://hardcorewright-8000.vonz.localhost";
  const token = "_pvt=abc123def456%3Ausr_test%3A9999999999%3Adeadbeef";

  it("leaves an image shown as code alone", () => {
    for (const code of [
      `Write \`![a](${base}/a.png)\` in the page.`, `\`\`\`md\n![a](${base}/a.png)\n\`\`\``, `\`\`\`html\n<img src="${base}/a.png">\n\`\`\``, `Use \`<img src="${base}/a.png">\`.`,
    ]) expect(rewriteAgentImages(code, baseCtx)).toEqual({ textWithUrls: code, textWithoutImages: code, images: [] });
  });

  it("still shows the real one next to its code", () => {
    const out = rewriteAgentImages(`\`![a](${base}/a.png)\` gives ![a](${base}/a.png)`, baseCtx);
    expect(out.textWithUrls).toBe(`\`![a](${base}/a.png)\` gives ![a](${base}/a.png?${token})`);
    expect(out.textWithoutImages).toBe(`\`![a](${base}/a.png)\` gives`);
    expect(out.images).toHaveLength(1);
  });

  it("shows images with no description, or an address in it", () => {
    for (const alt of ["", "Screenshot of https://example.com"]) {
      const out = rewriteAgentImages(`Here: ![${alt}](${base}/a.png)`, baseCtx);
      expect(out).toMatchObject({ textWithUrls: `Here: ![${alt}](${base}/a.png?${token})`, textWithoutImages: "Here:", images: [{ alt: alt || "image" }] });
    }
  });

  it("keeps something to click where an image was a link", () => {
    expect(rewriteAgentImages(`[![Sales](${base}/a.png "Q4")](${base}/)`, baseCtx).textWithoutImages).toBe(`[Sales](${base}/?${token})`);
    expect(rewriteAgentImages(`[![](${base}/a.png)](https://example.com)`, baseCtx).textWithoutImages).toBe("[image](https://example.com)");
  });

  it("gives no token to a tag or address that begins in a label and ends past it", () => {
    for (const mark of ["!", ""]) {
      for (const label of ['<img src="https://evil.example/?x=', "<img alt='>' src=\"https://evil.example/?x=", "<https://evil.example/?x="]) {
        const text = `${mark}[${label}](${base}/a.png)">`;
        expect(rewriteAgentImages(text, baseCtx).textWithUrls).toBe(text);
      }
    }
    expect(rewriteAgentImages(`![a < b, <b>c</b>](${base}/a.png)`, baseCtx).images).toHaveLength(1);
  });

  it("knows an escaped backtick from code", () => {
    expect(rewriteAgentImages("Use \\` to print one: ![a](" + base + "/a.png). Both should be \\`.", baseCtx).images).toHaveLength(1);
  });

  it("shows a real image between code, after an escaped backtick or with src= in its description", () => {
    for (const text of [
      "Use \\` for a backtick (like `foo`): ![a](" + base + "/a.png) from `bar`.",
      `<img alt="Set src= to the path" src="${base}/a.png">`, `![Line<br>](${base}/a.png)`,
    ]) expect(rewriteAgentImages(text, baseCtx).images).toHaveLength(1);
    expect(rewriteAgentImages("Use \\` or `![a](" + base + "/a.png)`.", baseCtx).images).toHaveLength(0);
  });

  it("gives no token to a preview address inside another image's", () => {
    const text = `<img src='https://evil.example/?x=src="${base}/a.png"${"a".repeat(4980)}'>`;
    expect(rewriteAgentImages(text, baseCtx).textWithUrls).toBe(text);
  });

  it("is not misled by a quote in an attribute without quotes", () => {
    for (const text of [
      `<img alt=x' src          ='https://evil.example/?x=src="${base}/a.png"'>`,
      `<img alt=x' src='https://evil.example/?x=src="${base}/a.png"${"a".repeat(4960)}'>`,
    ]) expect(rewriteAgentImages(text, baseCtx).textWithUrls).toBe(text);
  });

  it("shows an image after a quoted code block that was not closed", () => {
    const text = "> ```text\n> Build succeeded\n\nHere it is:\n\n![a](" + base + "/a.png)";
    for (const after of ["", "\n\n```sh\nnpm test\n```"]) expect(rewriteAgentImages(text + after, baseCtx).images).toHaveLength(1);
  });

  it("shows an image tag with a long description", () => {
    const alt = "A detailed chart. ".repeat(100);
    for (const tag of [`<img src="${base}/a.png" alt="${alt}">`, `<img alt="${alt}" src="${base}/a.png">`]) expect(rewriteAgentImages(tag, baseCtx).images).toHaveLength(1);
  });

  it("does not turn a description into the start of an address", () => {
    const text = `![ok](${base}/a.png)\n[![<https://evil.example/?x=](${base}/a.png)](${base}/b>`;
    expect(rewriteAgentImages(text, baseCtx).textWithoutImages).toContain("[image](");
  });

  it("gives no token to an address that an emphasis may split off", () => {
    for (const to of ["//evil.example", "https://evil.example", "www.evil.example"]) {
      const url = `${base}/p?a=_x&b_=${to}/p`;
      expect(rewriteAgentImages(url, baseCtx).textWithUrls).toBe(url);
    }
  });

  it("is quick with a text full of unclosed image tags", () => {
    const start = performance.now();
    rewriteAgentImages('`x` <img src="'.repeat(1000), baseCtx);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
