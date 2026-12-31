/** Form categories; each maps to one Discussions category (see `config.ts`). */
export const categories = ["question", "bug", "feature", "preset"] as const;
export type Category = (typeof categories)[number];

export const locales = ["en", "ja"] as const;
export type Locale = (typeof locales)[number];

export const platforms = ["ios", "android", "other"] as const;
export type Platform = (typeof platforms)[number];

/** What the poster typed, kept as strings so a rejected form can be shown again unchanged. */
export interface FormValues {
  category: string;
  title: string;
  body: string;
  name: string;
  email: string;
  appVersion: string;
  platform: string;
}

/** A submission that passed validation; optional fields are absent rather than empty. */
export interface ValidPost {
  category: Category;
  title: string;
  body: string;
  name?: string;
  email?: string;
  appVersion?: string;
  platform?: Platform;
}

export interface CreatedDiscussion {
  /** GraphQL node id, the stable handle later replies and triage use. */
  id: string;
  url: string;
}

export function isCategory(value: string): value is Category {
  return (categories as readonly string[]).includes(value);
}

export function isLocale(value: string): value is Locale {
  return (locales as readonly string[]).includes(value);
}

export function isPlatform(value: string): value is Platform {
  return (platforms as readonly string[]).includes(value);
}
