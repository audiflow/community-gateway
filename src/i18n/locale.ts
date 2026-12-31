import { isLocale, type Locale } from "../domain";

const fallback: Locale = "en";

/**
 * An explicit `lang` (the app passes its own UI language) wins over the browser's
 * Accept-Language, which is often left at the OS default.
 */
export function pickLocale(lang: string | null, acceptLanguage: string | null): Locale {
  const explicit = lang?.trim().toLowerCase();
  if (explicit && isLocale(explicit)) return explicit;
  if (!acceptLanguage) return fallback;
  return fromAcceptLanguage(acceptLanguage) ?? fallback;
}

function fromAcceptLanguage(header: string): Locale | undefined {
  let best: { locale: Locale; quality: number } | undefined;
  for (const part of header.split(",")) {
    const [range, ...params] = part.trim().split(";");
    const primary = range?.trim().toLowerCase().split("-")[0];
    if (!primary || !isLocale(primary)) continue;
    const quality = parseQuality(params);
    // Strictly greater keeps the first of equal-quality ranges, as the header order means.
    if (quality <= 0 || (best && quality <= best.quality)) continue;
    best = { locale: primary, quality };
  }
  return best?.locale;
}

function parseQuality(params: readonly string[]): number {
  for (const param of params) {
    const [name, value] = param.trim().split("=");
    if (name?.trim() !== "q" || value === undefined) continue;
    const quality = Number.parseFloat(value);
    return Number.isNaN(quality) ? 0 : quality;
  }
  return 1;
}
