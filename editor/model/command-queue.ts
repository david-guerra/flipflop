export type Follow = (id: string) => string;

export interface CommandQueue {
  run<T>(command: (follow: Follow) => T | Promise<T>): Promise<T>;
  renamed(from: string, to: string): void;
  follower(): Follow;
}

const RENAME_MEMORY = 64;

export function createCommandQueue(): CommandQueue {
  let tail: Promise<unknown> | undefined;
  const renames: { number: number; from: string; to: string }[] = [];
  let renameCount = 0;

  function follower(): Follow {
    const seenAfter = renameCount;
    return (id) => renames.reduce((current, { number, from, to }) => (number > seenAfter && current === from ? to : current), id);
  }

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
