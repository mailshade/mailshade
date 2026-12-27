/**
 * Reader/writer-style barrier for background data operations.
 *
 * Ordinary operations admitted before an exclusive deletion may run
 * concurrently. The deletion waits for all of them to settle, while every
 * operation admitted afterwards waits for the deletion. This makes the
 * completion of "clear history/all data" a real boundary without serializing
 * unrelated event and billing work during normal use.
 */
export class DataMutationCoordinator {
  private entryGate: Promise<void> = Promise.resolve();
  private readonly active = new Set<Promise<unknown>>();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.entryGate.then(operation);
    this.active.add(pending);
    void pending.then(
      () => this.active.delete(pending),
      () => this.active.delete(pending),
    );
    return pending;
  }

  async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previousGate = this.entryGate;
    let release!: () => void;
    const exclusiveGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    // Close admission synchronously. Calls to run() made after this line wait
    // for the exclusive operation even while earlier operations are settling.
    this.entryGate = previousGate.then(() => exclusiveGate);
    const earlierOperations = [...this.active];

    try {
      await previousGate;
      await Promise.allSettled(earlierOperations);
      return await operation();
    } finally {
      release();
    }
  }
}
