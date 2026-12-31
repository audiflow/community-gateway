import { describe, expect, it } from "vitest";
import { escapeHtml, html } from "../src/html";

describe("html", () => {
  it("escapes every interpolated string", () => {
    const evil = `"><script>alert('x')</script>&`;
    expect(html`<p title="${evil}">${evil}</p>`.value).toBe(
      '<p title="&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;">' +
        "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;</p>",
    );
  });

  it("keeps nested templates and joins arrays", () => {
    const items = ["a<", "b"].map((item) => html`<li>${item}</li>`);
    expect(html`<ul>${items}${undefined}</ul>`.value).toBe("<ul><li>a&lt;</li><li>b</li></ul>");
  });

  it("escapeHtml leaves plain text alone", () => {
    expect(escapeHtml("日本語 text")).toBe("日本語 text");
  });
});
