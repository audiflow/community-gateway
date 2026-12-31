import { categories, type FormValues, type Locale, platforms } from "../domain";
import { type HtmlValue, html, type SafeHtml } from "../html";
import { type Messages, messagesFor } from "../i18n/messages";
import {
  appVersionMaxLength,
  bodyMaxLength,
  emailMaxLength,
  type FieldErrors,
  nameMaxLength,
  titleMaxLength,
} from "./validation";

/** A problem with the whole submission rather than one field. */
export type FormNotice = "humanCheckFailed" | "rateLimited" | "postFailed" | "badRequest";

export interface FormPageInput {
  locale: Locale;
  siteKey: string;
  values: FormValues;
  errors?: FieldErrors;
  notice?: FormNotice;
}

const turnstileScript = "https://challenges.cloudflare.com/turnstile/v0/api.js";

export function renderFormPage(input: FormPageInput): string {
  const t = messagesFor(input.locale);
  const errors = input.errors ?? {};
  const hasFieldErrors = 0 < Object.keys(errors).length;
  const notice = input.notice ? t[input.notice] : hasFieldErrors ? t.errorSummary : undefined;
  const { values } = input;

  const content = html`
    <p>${t.intro}</p>
    <p class="notice">${t.publicNotice}</p>
    ${notice === undefined ? undefined : html`<p class="alert" role="alert">${notice}</p>`}
    <form method="post" action="/" novalidate>
      <input type="hidden" name="lang" value="${input.locale}">
      ${field(t, errors, "category", t.fields.category, false, selectCategory(t, values.category))}
      ${field(
        t,
        errors,
        "title",
        t.fields.title,
        false,
        html`<input id="title" name="title" type="text" required maxlength="${titleMaxLength}" value="${values.title}"${describedBy(errors, "title")}>`,
      )}
      ${field(
        t,
        errors,
        "body",
        t.fields.body,
        false,
        html`<textarea id="body" name="body" rows="10" required maxlength="${bodyMaxLength}"${describedBy(errors, "body")}>${values.body}</textarea>`,
      )}
      ${field(
        t,
        errors,
        "name",
        t.fields.name,
        true,
        html`<input id="name" name="name" type="text" maxlength="${nameMaxLength}" autocomplete="nickname" value="${values.name}"${describedBy(errors, "name")}>
        <small>${t.fields.nameHint}</small>`,
      )}
      ${field(
        t,
        errors,
        "email",
        t.fields.email,
        true,
        html`<input id="email" name="email" type="email" maxlength="${emailMaxLength}" autocomplete="email" value="${values.email}"${describedBy(errors, "email")}>
        <small>${t.fields.emailHint}</small>`,
      )}
      ${field(
        t,
        errors,
        "appVersion",
        t.fields.appVersion,
        true,
        html`<input id="appVersion" name="appVersion" type="text" maxlength="${appVersionMaxLength}" value="${values.appVersion}"${describedBy(errors, "appVersion")}>`,
      )}
      ${field(t, errors, "platform", t.fields.platform, true, selectPlatform(t, values.platform))}
      <div class="cf-turnstile" data-sitekey="${input.siteKey}" data-language="${input.locale}"></div>
      <button type="submit">${t.submit}</button>
    </form>`;

  return layout(input.locale, t.pageTitle, content, {
    switchLink: switchLanguageLink(input.locale, values, t),
    script: turnstileScript,
  });
}

export function renderThanksPage(locale: Locale, discussionUrl: string, hasEmail: boolean): string {
  const t = messagesFor(locale);
  const content = html`
    <p>${t.thanksBody}</p>
    <p><a href="${discussionUrl}">${t.thanksLink}</a></p>
    ${hasEmail ? html`<p>${t.thanksEmail}</p>` : undefined}
    <p><a href="/?lang=${locale}">${t.postAnother}</a></p>`;
  return layout(locale, t.thanksTitle, content, {});
}

function field(
  t: Messages,
  errors: FieldErrors,
  name: keyof FormValues,
  label: string,
  optional: boolean,
  control: SafeHtml,
): SafeHtml {
  const error = errors[name];
  return html`
      <div class="field${error ? " invalid" : ""}">
        <label for="${name}">${label}${optional ? html` <span class="optional">(${t.optional})</span>` : undefined}</label>
        ${control}
        ${error ? html`<p class="error" id="${name}-error">${t.errors[error]}</p>` : undefined}
      </div>`;
}

function describedBy(errors: FieldErrors, name: keyof FormValues): SafeHtml | undefined {
  if (!errors[name]) return undefined;
  return html` aria-invalid="true" aria-describedby="${name}-error"`;
}

function selectCategory(t: Messages, selected: string): SafeHtml {
  return html`<select id="category" name="category" required>
          ${selected === "" ? html`<option value="" selected disabled>-</option>` : undefined}
          ${categories.map((category) => option(category, t.categories[category], selected))}
        </select>`;
}

function selectPlatform(t: Messages, selected: string): SafeHtml {
  return html`<select id="platform" name="platform">
          ${option("", t.platformUnset, selected)}
          ${platforms.map((platform) => option(platform, t.platforms[platform], selected))}
        </select>`;
}

function option(value: string, label: string, selected: string): SafeHtml {
  return html`<option value="${value}"${value === selected ? html` selected` : undefined}>${label}</option>`;
}

/** Keeps the app's prefill when the poster switches language before typing anything. */
function switchLanguageLink(locale: Locale, values: FormValues, t: Messages): SafeHtml {
  const params = new URLSearchParams({ lang: locale === "ja" ? "en" : "ja" });
  if (values.category) params.set("category", values.category);
  if (values.appVersion) params.set("version", values.appVersion);
  if (values.platform) params.set("platform", values.platform);
  return html`<a href="/?${params.toString()}">${t.switchLanguage}</a>`;
}

function layout(
  locale: Locale,
  title: string,
  content: SafeHtml,
  options: { switchLink?: SafeHtml; script?: string },
): string {
  const script: HtmlValue = options.script
    ? html`<script src="${options.script}" async defer></script>`
    : undefined;
  return html`<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
.field { margin-bottom: 1rem; }
label { display: block; font-weight: 600; }
input, select, textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 0.4rem; }
small { color: #555; }
.optional { font-weight: normal; color: #555; }
.notice { color: #555; }
.alert { border: 1px solid #b00020; padding: 0.6rem; color: #b00020; }
.invalid input, .invalid select, .invalid textarea { border: 2px solid #b00020; }
.error { color: #b00020; margin: 0.2rem 0 0; }
button { font: inherit; padding: 0.5rem 1.5rem; margin-top: 1rem; }
nav { text-align: right; }
</style>
${script}
</head>
<body>
${options.switchLink ? html`<nav>${options.switchLink}</nav>` : undefined}
<h1>${title}</h1>
${content}
</body>
</html>
`.value;
}
