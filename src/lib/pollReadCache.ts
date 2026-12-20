export const POLL_CACHE_MS = 90_000;
export const POLL_REFRESH_CHECK_MS = 30_000;

type PollDeadline = { deadline: number };

/** Read results are local to one mounted dashboard and one authenticated account. */
export class PollReadCache<T extends PollDeadline> {
  private entries = new Map<string, { items: T[]; completedAt: number }>();
  private failed = new Set<string>();

  readonly ownerId: string | null;

  constructor(ownerId: string | null) {
    this.ownerId = ownerId;
  }

  stale(keys: string[], now: number) {
    return keys.filter(key => {
      const entry = this.entries.get(key);
      return !entry || this.failed.has(key) || now - entry.completedAt >= POLL_CACHE_MS;
    });
  }

  remove(key:string, matches:(item:T)=>boolean) {
    const entry = this.entries.get(key);
    if (entry) entry.items = entry.items.filter(item => !matches(item));
    this.invalidate(key);
  }

  invalidate(key: string) {
    const entry = this.entries.get(key);
    if (entry) entry.completedAt = -Infinity;
  }

  record(keys: string[], result: Map<string, T[]>, now: number) {
    for (const key of keys) {
      const items = result.get(key);
      if (items) {
        this.entries.set(key, { items, completedAt: now });
        this.failed.delete(key);
      } else {
        this.failed.add(key);
      }
    }
  }

  read(keys: string[], now: number) {
    const items = keys.flatMap(key => this.entries.get(key)?.items ?? []);
    return {
      items: items.filter(item => item.deadline > now).sort((a, b) => a.deadline - b.deadline),
      errors: keys.filter(key => this.failed.has(key)).length,
      loading: keys.some(key => !this.entries.has(key) && !this.failed.has(key)),
    };
  }
}
