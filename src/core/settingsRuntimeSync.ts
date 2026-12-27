import type { Settings } from './types';

export interface SettingsRuntimeSyncEffects {
  applyRuntime(settings: Settings): Promise<void>;
  applyLocale(settings: Settings): Promise<void>;
  applyBadge(settings: Settings): Promise<void>;
}

/**
 * Coordinates every background reaction to a settings snapshot.
 *
 * Reads are intentionally allowed to overlap. A request revision is reserved
 * before each read starts, but it only becomes effective after that read
 * produces a settings snapshot. This means an older, slower read can never
 * apply after a newer successful read, while a rejected or stuck newer read
 * cannot invalidate an already-applying snapshot. Effects are serialized as
 * one transaction so a newer effective revision always gets the final runtime,
 * locale, and badge state.
 */
export class SettingsRuntimeSyncCoordinator {
  private requestedRevision = 0;
  private effectiveRevision = 0;
  private effectQueue: Promise<void> = Promise.resolve();
  // Retain the latest effective outcome even after it settles. An older,
  // slower loader can reach waitForLatest after cleanup time and must still
  // observe (and propagate) a failed final transaction.
  private latestEffectiveOperation: Promise<void> = Promise.resolve();

  constructor(private readonly effects: SettingsRuntimeSyncEffects) {}

  request(loadSettings: () => Promise<Settings>): Promise<void> {
    const revision = ++this.requestedRevision;
    const loaded = Promise.resolve().then(loadSettings);
    const operation = loaded.then(async (settings) => {
      if (revision <= this.effectiveRevision) return;
      this.effectiveRevision = revision;

      const effects = this.effectQueue.then(async () => {
        if (!this.isCurrent(revision)) return;
        await this.effects.applyRuntime(settings);
        if (!this.isCurrent(revision)) return;
        await this.effects.applyLocale(settings);
        if (!this.isCurrent(revision)) return;
        await this.effects.applyBadge(settings);
      });
      this.effectQueue = effects.then(
        () => undefined,
        () => undefined,
      );
      this.latestEffectiveOperation = effects;
      await effects;
    });

    return this.waitForLatest(operation, revision);
  }

  private isCurrent(revision: number): boolean {
    return revision === this.effectiveRevision;
  }

  /**
   * Preserve the old caller contract: a settings message waits not just for
   * its own stale/no-op revision, but also for any newer successfully loaded
   * snapshot observed while it was in flight. Pending or rejected loaders do
   * not block a valid older transaction.
   */
  private async waitForLatest(operation: Promise<void>, revision: number): Promise<void> {
    await operation;
    let observedRevision = revision;
    while (observedRevision !== this.effectiveRevision) {
      observedRevision = this.effectiveRevision;
      await this.latestEffectiveOperation;
    }
  }
}
