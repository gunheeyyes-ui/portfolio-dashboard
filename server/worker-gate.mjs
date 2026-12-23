// One memory-heavy job at a time: the production VM has ~1 GB of RAM, and
// both the tracker job and the derived-data job hold large files in heap.
export function createGate() {
  let tail = Promise.resolve();
  return function runExclusive(task) {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
}

export const heavyWorkGate = createGate();
