export async function allSettledOrThrow(
  tasks: Iterable<PromiseLike<unknown>>,
): Promise<void> {
  const errors: unknown[] = [];
  for (const result of await Promise.allSettled(tasks)) {
    if (result.status === 'rejected') errors.push(result.reason);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Multiple asynchronous operations failed');
  }
}
