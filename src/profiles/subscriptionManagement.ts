import type { StashGroup } from './import';

export function subscriptionUrlKey(value: string): string {
  try {
    return new URL(value.trim()).href;
  } catch {
    return value.trim();
  }
}

export interface RefreshProgress {
  completed: number;
  total: number;
  active: string;
  updatedCount: number;
  failedCount: number;
  skipped: number;
}

/** One bounded foreground queue; a failed provider never cancels unrelated groups. */
export async function refreshSubscriptionGroups(
  ids: string[],
  resolve: (id: string) => StashGroup | undefined,
  refresh: (group: StashGroup) => Promise<void>,
  signal: AbortSignal,
  progress: (value: RefreshProgress) => void,
) {
  const updated: string[] = [];
  const failed: { id: string; name: string; message: string }[] = [];
  let skipped = 0;
  const snapshot = (active: string): RefreshProgress => ({
    active,
    completed: updated.length + failed.length + skipped,
    total: ids.length,
    updatedCount: updated.length,
    failedCount: failed.length,
    skipped,
  });
  for (const id of ids) {
    signal.throwIfAborted();
    const group = resolve(id);
    if (!group?.url) {
      skipped++;
    } else {
      progress(snapshot(group.name));
      try {
        await refresh(group);
        updated.push(id);
      } catch (error) {
        if (signal.aborted) throw error;
        failed.push({
          id,
          name: group.name,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    progress(snapshot(''));
  }
  return { completed: ids.length, total: ids.length, skipped, updated, failed };
}
