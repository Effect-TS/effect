export const CLAIM = 0;
export const PUBLISHED = 1;
export const LIMIT = 2;
export const SIGNAL = 3;
export const RESULTS = 4;
export const STOPPED = 5;
export const STARTED = 6;
const FIRST_WORKER = 7;

export const getControlLength = (count: number) => FIRST_WORKER + 2 * count;
export const getStatusWord = (worker: number) => FIRST_WORKER + 2 * worker;
export const getClaimWord = (worker: number) => FIRST_WORKER + 2 * worker + 1;

export const WORKER_READY = 1;
export const WORKER_GONE = 2;

export const notify = (control: Int32Array, word: number) => {
  Atomics.add(control, word, 1);
  Atomics.notify(control, word);
};
