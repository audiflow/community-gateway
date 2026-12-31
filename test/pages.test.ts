import { describe, expect, it } from "vitest";
import type { FormValues } from "../src/domain";
import { renderFormPage, renderThanksPage } from "../src/form/pages";
import { emptyValues } from "../src/form/validation";

const values: FormValues = {
  ...emptyValues,
  category: "feature",
  title: "<img src=x onerror=alert(1)>",
  body: "</textarea><script>alert(1)</script>",
  platform: "android",
  appVersion: "2.4.1",
};

describe("renderFormPage", () => {
  it("keeps the poster's values, escaped", () => {
    const page = renderFormPage({ locale: "en", siteKey: "sk", values });
    expect(page).toContain('value="&lt;img src=x onerror=alert(1)&gt;"');
    expect(page).toContain("&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;</textarea>");
    expect(page).not.toContain("<script>alert");
    expect(page).toContain('<option value="feature" selected>');
    expect(page).toContain('<option value="android" selected>');
    expect(page).toContain('value="2.4.1"');
  });

  it("renders the Turnstile widget with the site key and locale", () => {
    const page = renderFormPage({ locale: "ja", siteKey: "sk-1", values: emptyValues });
    expect(page).toContain('<div class="cf-turnstile" data-sitekey="sk-1" data-language="ja">');
    expect(page).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
    expect(page).toContain('<html lang="ja">');
    expect(page).toContain("使い方の質問");
  });

  it("shows field errors next to their fields", () => {
    const page = renderFormPage({
      locale: "en",
      siteKey: "sk",
      values,
      errors: { title: "tooLong", email: "invalidEmail" },
    });
    expect(page).toContain("Please fix the highlighted fields.");
    expect(page).toContain('<p class="error" id="title-error">This is too long.</p>');
    expect(page).toContain('aria-describedby="email-error"');
  });

  it("links the other language with the app's prefill kept", () => {
    const page = renderFormPage({ locale: "en", siteKey: "sk", values });
    expect(page).toContain(
      'href="/?lang=ja&amp;category=feature&amp;version=2.4.1&amp;platform=android"',
    );
  });
});

describe("renderThanksPage", () => {
  it("links the discussion and mentions email only when given", () => {
    const url = "https://github.com/audiflow/community/discussions/3";
    expect(renderThanksPage("en", url, true)).toContain(`<a href="${url}">`);
    expect(renderThanksPage("en", url, true)).toContain("We will email you");
    expect(renderThanksPage("en", url, false)).not.toContain("We will email you");
  });
});
