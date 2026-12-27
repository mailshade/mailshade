/**
 * Admission-order queue for operations whose complete side effects must not
 * overlap. A rejected task never poisons later work.
 */
export class SerialOperationCoordinator {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
