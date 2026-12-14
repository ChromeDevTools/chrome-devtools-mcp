// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

type Priority = 'normal' | 'high';

interface Entry {
  queue: TaskQueue;
  priority: Priority;
  running: boolean;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

/** The runner methods a queue uses. Not part of the public API. */
interface QueueHooks {
  scheduleTask(queue: TaskQueue, signal?: AbortSignal): Promise<Disposable>;
  cancel(queue: TaskQueue, reason: Error): void;
}

/**
 * A queue that the {@link TaskRunner} created. Tasks on one queue run one
 * at a time. Tasks on a queue and on its ancestors or descendants also run
 * one at a time. Tasks on unrelated queues run at the same time.
 */
export class TaskQueue {
  readonly parent?: TaskQueue;
  readonly #hooks: QueueHooks;
  #disposed?: Error;

  constructor(hooks: QueueHooks, parent: TaskQueue | undefined) {
    this.#hooks = hooks;
    this.parent = parent;
  }

  /**
   * Schedules a task on this queue. Resolves when no earlier task on a
   * related queue runs, with a guard that holds the queue until it is
   * disposed. Rejects when the queue is disposed while the task waits. A
   * second dispose of the guard throws. Cancellation rejects a waiting task
   * with the signal's reason; after acquisition, the caller owns the guard.
   */
  async scheduleTask(signal?: AbortSignal): Promise<Disposable> {
    if (this.#disposed) {
      throw this.#disposed;
    }
    return await this.#hooks.scheduleTask(this, signal);
  }

  /**
   * Rejects the callers that wait on this queue with `reason`, and rejects
   * every later `scheduleTask()` call. The current holder keeps the queue.
   */
  dispose(reason: Error): void {
    this.#disposed = reason;
    this.#hooks.cancel(this, reason);
  }

  /** True when `other` is this queue, an ancestor, or a descendant. */
  isRelatedTo(other: TaskQueue): boolean {
    return this.#isAncestorOrSelf(other) || other.#isAncestorOrSelf(this);
  }

  #isAncestorOrSelf(other: TaskQueue): boolean {
    for (
      let queue: TaskQueue | undefined = other;
      queue;
      queue = queue.parent
    ) {
      if (queue === this) {
        return true;
      }
    }
    return false;
  }
}

/**
 * Runs every task of the server from one ordered list. Each task names the
 * queue it runs on. A task starts when every earlier task and every running
 * task (at any list position) on a related queue has finished. Waiting tasks
 * count, so a waiting task blocks later related tasks and no task starves.
 * `pause()` enters the list ahead of waiting tasks and relates to every queue.
 */
export class TaskRunner {
  readonly #hooks: QueueHooks = {
    scheduleTask: (queue, signal) =>
      this.#scheduleTask(queue, 'normal', signal),
    cancel: (queue, reason) => this.#cancel(queue, reason),
  };
  readonly #root = new TaskQueue(this.#hooks, undefined);
  #entries: Entry[] = [];

  /**
   * Creates a queue. Tasks on the new queue and tasks on `parent` wait for
   * each other. Without `parent`, the queue is a child of the root, so only
   * `pause()` relates to it.
   */
  createQueue(parent: TaskQueue = this.#root): TaskQueue {
    return new TaskQueue(this.#hooks, parent);
  }

  /**
   * Stops new tasks on every queue. The pause goes ahead of waiting tasks and
   * resolves when every running task has finished. Disposing the guard
   * resumes the runner. Cancellation rejects a waiting pause with the signal's
   * reason; after acquisition, the caller owns the guard.
   */
  async pause(signal?: AbortSignal): Promise<Disposable> {
    return await this.#scheduleTask(this.#root, 'high', signal);
  }

  async #scheduleTask(
    queue: TaskQueue,
    priority: Priority = 'normal',
    signal?: AbortSignal,
  ): Promise<Disposable> {
    signal?.throwIfAborted();
    const {entry, started} = this.#enter(queue, priority);
    const onAbort = (): void => {
      this.#cancelEntry(entry, signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, {once: true});
    try {
      await started;
      return {
        [Symbol.dispose]: () => this.#leave(entry),
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  #cancel(queue: TaskQueue, reason: Error): void {
    for (const entry of [...this.#entries]) {
      if (entry.queue === queue) {
        this.#cancelEntry(entry, reason);
      }
    }
  }

  #cancelEntry(entry: Entry, reason: unknown): void {
    if (entry.running || !this.#entries.includes(entry)) {
      return;
    }
    this.#leave(entry);
    entry.reject(reason);
  }

  #enter(
    queue: TaskQueue,
    priority: Priority,
  ): {entry: Entry; started: Promise<void>} {
    const {promise, resolve, reject} = Promise.withResolvers<void>();
    const entry: Entry = {queue, priority, running: false, resolve, reject};
    // A high-priority entry goes before the first waiting normal entry.
    const index =
      priority === 'high'
        ? this.#entries.findIndex(e => !e.running && e.priority === 'normal')
        : -1;
    this.#entries.splice(index === -1 ? this.#entries.length : index, 0, entry);
    this.#schedule();
    return {
      started: promise,
      entry,
    };
  }

  #leave(entry: Entry): void {
    const index = this.#entries.indexOf(entry);
    if (index === -1) {
      throw new Error('The guard was already disposed.');
    }
    this.#entries.splice(index, 1);
    this.#schedule();
  }

  #schedule(): void {
    for (const [index, entry] of this.#entries.entries()) {
      if (entry.running) {
        continue;
      }
      const blocked = this.#entries.some(
        (other, otherIndex) =>
          (otherIndex < index || other.running) &&
          other.queue.isRelatedTo(entry.queue),
      );
      if (!blocked) {
        entry.running = true;
        entry.resolve();
      }
    }
  }
}
