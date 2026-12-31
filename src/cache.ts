/**
 * One value cached for a while. Instances meant to outlive a request are created at module
 * scope, so they live as long as the isolate: Workers reuse isolates across requests but
 * may drop them at any time, which only costs a reload.
 */
export class TtlCache<T> {
  private entry: { value: T; loadedAtMs: number; expiresAtMs: number } | undefined;

  /**
   * Returns the cached value, or loads one. `load` picks its own lifetime so a partial
   * result can be kept briefly; a load that throws caches nothing.
   */
  async get(nowMs: number, load: () => Promise<{ value: T; ttlMs: number }>): Promise<T> {
    if (this.entry && nowMs < this.entry.expiresAtMs) return this.entry.value;
    const loaded = await load();
    this.entry = { value: loaded.value, loadedAtMs: nowMs, expiresAtMs: nowMs + loaded.ttlMs };
    return loaded.value;
  }

  /** How long ago the cached value was loaded; undefined when nothing is cached. */
  ageMs(nowMs: number): number | undefined {
    return this.entry === undefined ? undefined : nowMs - this.entry.loadedAtMs;
  }

  clear(): void {
    this.entry = undefined;
  }
}
