/** FIFO with a hard cap: pushing past the cap drops the oldest entry. */
export interface BoundedQueue<T> {
  push(item: T): void;
  peek(): T | undefined;
  shift(): T | undefined;
  size(): number;
  dropped(): number;
}

export const INCIDENT_QUEUE_CAP = 200;

export function createIncidentQueue<T>(cap = INCIDENT_QUEUE_CAP): BoundedQueue<T> {
  const items: T[] = [];
  let droppedCount = 0;
  return {
    push(item) {
      items.push(item);
      while (items.length > cap) {
        items.shift();
        droppedCount += 1;
      }
    },
    peek: () => items[0],
    shift: () => items.shift(),
    size: () => items.length,
    dropped: () => droppedCount,
  };
}
