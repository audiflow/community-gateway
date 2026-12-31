import { type Category, categories } from "./domain";
import { ConfigurationError } from "./env";

export interface RepositoryRef {
  owner: string;
  name: string;
}

/** Form category -> Discussions category slug; read from the DISCUSSION_CATEGORY_SLUGS var. */
export type CategorySlugs = Readonly<Record<Category, string>>;

export function parseRepository(value: string): RepositoryRef {
  const [owner, name, ...rest] = value.split("/");
  if (!owner || !name || 0 < rest.length) {
    throw new ConfigurationError(`COMMUNITY_REPOSITORY must be "owner/name", got "${value}"`);
  }
  return { owner, name };
}

/**
 * Wrangler hands object vars over as plain objects typed `object`, so every category is
 * checked here; a missing slug would otherwise surface only when someone posts in it.
 */
export function parseCategorySlugs(value: unknown): CategorySlugs {
  if (typeof value !== "object" || value === null) {
    throw new ConfigurationError("DISCUSSION_CATEGORY_SLUGS must be an object");
  }
  const record = value as Record<string, unknown>;
  const slugs: Partial<Record<Category, string>> = {};
  for (const category of categories) {
    const slug = record[category];
    if (typeof slug !== "string" || slug === "") {
      throw new ConfigurationError(`DISCUSSION_CATEGORY_SLUGS has no slug for "${category}"`);
    }
    slugs[category] = slug;
  }
  return slugs as CategorySlugs;
}
