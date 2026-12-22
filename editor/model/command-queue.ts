/** Gives the current ID of a component that was named before some renames took effect. */
export type Follow = (id: string) => string;

/**
 * Runs editor commands one at a time, in the order they were issued. A command that needs no engine answer runs
 * as soon as nothing is pending, so it finishes before the call returns.
 *
 * Commands can name components as the user saw them when the command was issued, such as the component under a
 * press while its new ID was still being checked. Each command receives a {@link Follow} for those names.
 */
export interface CommandQueue {
  run<T>(command: (follow: Follow) => T | Promise<T>): Promise<T>;
  /** Records that a component's ID changed, so commands issued earlier can follow it. */
  renamed(from: string, to: string): void;
  /** Returns a {@link Follow} for components named now, for a gesture that issues its commands later. */
  follower(): Follow;
}

/** How many renames to remember. Commands wait behind at most a few engine answers. */
const RENAME_MEMORY = 64;

export function createCommandQueue(): CommandQueue {
  /** The last queued command. */
  let tail: Promise<unknown> | undefined;
  /** Recent renames, numbered in the order they took effect. */
  const renames: { number: number; from: string; to: string }[] = [];
  let renameCount = 0;

  function follower(): Follow {
    const seenAfter = renameCount;
    return (id) => renames.reduce((current, { number, from, to }) => (number > seenAfter && current === from ? to : current), id);
  }

  /** Makes `promise` the last queued command. The queue empties before the command's caller resumes. */
  function track<T>(promise: Promise<T>): Promise<T> {
    const finish = () => {
      if (tail === done) tail = undefined;
    };
    const done: Promise<T> = promise.then((value) => {
      finish();
      return value;
    }, (error: unknown) => {
      finish();
      throw error;
    });
    tail = done;
    return done;
  }

  return {
    run(command) {
      const follow = follower();
      const start = () => command(follow);
      if (tail) return track(tail.then(start, start));
      let value: ReturnType<typeof start>;
      try {
        value = start();
      } catch (error) {
        return Promise.reject(error);
      }
      return value instanceof Promise ? track(value) : Promise.resolve(value);
    },
    renamed(from, to) {
      renames.push({ number: ++renameCount, from, to });
      if (renames.length > RENAME_MEMORY) renames.shift();
    },
    follower,
  };
}
