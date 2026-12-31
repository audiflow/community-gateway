import { type FormValues, isCategory, isPlatform, type Platform, type ValidPost } from "../domain";

// Limits are counted in code points so Japanese and English get the same allowance.
// GitHub caps titles at 256 characters; 120 keeps titles readable in the Discussions list.
export const titleMaxLength = 120;
// A one-word message gives triage nothing to work with.
export const bodyMinLength = 10;
// Long enough for logs pasted into a bug report, far below GitHub's 65,536-character limit.
export const bodyMaxLength = 10_000;
// The name goes into the one-line footer; longer text there would be abuse, not a name.
export const nameMaxLength = 50;
// RFC 5321 caps a forward path at 256 octets including the angle brackets.
export const emailMaxLength = 254;
// Semantic versions with a build suffix ("2.4.1+123") fit easily.
export const appVersionMaxLength = 32;

export type FieldError =
  | "required"
  | "tooShort"
  | "tooLong"
  | "invalidChoice"
  | "invalidEmail"
  | "invalidVersion";

export type FieldErrors = Partial<Record<keyof FormValues, FieldError>>;

export type ValidationResult = { ok: true; post: ValidPost } | { ok: false; errors: FieldErrors };

// Deliberately loose: one "@", no spaces, a dot in the domain. Real validity is only
// provable by sending mail, which a later email PR does with a confirmation link.
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const appVersionPattern = /^[0-9A-Za-z.+-]+$/;

export const emptyValues: FormValues = {
  category: "",
  title: "",
  body: "",
  name: "",
  email: "",
  appVersion: "",
  platform: "",
};

/** Reads the text fields of a submitted form; a missing or file field becomes "". */
export function readFormValues(form: FormData): FormValues {
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  return {
    category: text("category"),
    title: text("title"),
    body: text("body"),
    name: text("name"),
    email: text("email"),
    appVersion: text("appVersion"),
    platform: text("platform"),
  };
}

/**
 * Prefill from the query string the app opens the form with. Values that would fail
 * validation are dropped, so a bad link shows an empty field instead of an error.
 */
export function readPrefill(params: URLSearchParams): FormValues {
  const category = params.get("category") ?? "";
  const platform = params.get("platform")?.toLowerCase() ?? "";
  const appVersion = params.get("version")?.trim() ?? "";
  return {
    ...emptyValues,
    category: isCategory(category) ? category : "",
    platform: isPlatform(platform) ? platform : "",
    appVersion: validateAppVersion(appVersion) === undefined ? appVersion : "",
  };
}

export function validate(values: FormValues): ValidationResult {
  const errors: FieldErrors = {};
  const title = singleLine(values.title);
  const body = values.body.replace(/\r\n?/g, "\n").trim();
  const name = singleLine(values.name);
  const email = values.email.trim();
  const appVersion = values.appVersion.trim();

  if (!isCategory(values.category)) errors.category = "invalidChoice";
  const titleError = checkLength(title, 1, titleMaxLength);
  if (titleError) errors.title = titleError;
  const bodyError = checkLength(body, bodyMinLength, bodyMaxLength);
  if (bodyError) errors.body = bodyError;
  if (nameMaxLength < codePoints(name)) errors.name = "tooLong";
  const emailError = validateEmail(email);
  if (emailError) errors.email = emailError;
  const versionError = validateAppVersion(appVersion);
  if (versionError) errors.appVersion = versionError;
  if (values.platform !== "" && !isPlatform(values.platform)) errors.platform = "invalidChoice";

  // The category check is repeated so TypeScript narrows values.category below.
  if (!isCategory(values.category) || 0 < Object.keys(errors).length) {
    return { ok: false, errors };
  }
  const post: ValidPost = { category: values.category, title, body };
  if (name !== "") post.name = name;
  if (email !== "") post.email = email;
  if (appVersion !== "") post.appVersion = appVersion;
  const platform: Platform | undefined = isPlatform(values.platform) ? values.platform : undefined;
  if (platform) post.platform = platform;
  return { ok: true, post };
}

function checkLength(text: string, min: number, max: number): FieldError | undefined {
  const length = codePoints(text);
  if (length === 0) return "required";
  if (length < min) return "tooShort";
  if (max < length) return "tooLong";
  return undefined;
}

function validateEmail(email: string): FieldError | undefined {
  if (email === "") return undefined;
  if (emailMaxLength < email.length) return "tooLong";
  return emailPattern.test(email) ? undefined : "invalidEmail";
}

function validateAppVersion(version: string): FieldError | undefined {
  if (version === "") return undefined;
  if (appVersionMaxLength < version.length) return "tooLong";
  return appVersionPattern.test(version) ? undefined : "invalidVersion";
}

/** Titles and names are one line; pasted newlines and tabs collapse to single spaces. */
function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function codePoints(text: string): number {
  return [...text].length;
}
