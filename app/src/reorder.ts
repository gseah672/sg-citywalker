// Drag-to-reorder logic for the place list (D13). No DOM here, so it can be tested.

/** Moves one item to a new index. Returns a new array; the input is unchanged. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const out = items.slice();
  if (from < 0 || from >= out.length) return out;
  const [it] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, it);
  return out;
}

/**
 * The index the dragged row would drop at.
 * mids: the middle Y of every row before the drag starts (top to bottom).
 * y: the middle Y of the dragged row now.
 * The result is the number of other rows whose middle is above y.
 */
export function dropIndex(mids: readonly number[], from: number, y: number): number {
  let n = 0;
  mids.forEach((m, j) => { if (j !== from && m < y) n++; });
  return n;
}

/**
 * How far each row slides while one row is dragged from `from` to `to`.
 * Rows between the two indexes slide by one row height (h) to make the gap.
 * The dragged row itself returns 0; the caller moves it with the pointer.
 */
export function shiftFor(j: number, from: number, to: number, h: number): number {
  if (j === from) return 0;
  if (from < to && j > from && j <= to) return -h;
  if (to < from && j >= to && j < from) return h;
  return 0;
}
