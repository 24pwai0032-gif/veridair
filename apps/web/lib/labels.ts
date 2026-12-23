/** A label by the middle of its lower edge, in pixels. */
export type Box = { x: number; y: number; width: number; height: number };

const GAP = 3;
const CLOSE = 14;

/**
 * Where each label's lower edge goes, so that none covers another. A label keeps its place or moves
 * straight up. `order` says who chooses first, from the lowest up. It is kept between calls, and two
 * labels change places in it only when that is clearly better, so that nothing flickers.
 */
export function stack(boxes: Box[], order: number[]): number[] {
  if (order.length !== boxes.length) {
    const lowestFirst = boxes.map((_, i) => i).sort((a, b) => boxes[b]!.y - boxes[a]!.y);
    order.splice(0, order.length, ...lowestFirst);
  }
  for (let k = 1; k < order.length; k++) {
    const [first, second] = [order[k - 1]!, order[k]!];
    if (boxes[second]!.y > boxes[first]!.y + CLOSE) [order[k - 1], order[k]] = [second, first];
  }
  const out = boxes.map((b) => b.y);
  order.forEach((i, rank) => {
    const box = boxes[i]!;
    const beside = order.slice(0, rank).filter((j) => {
      const other = boxes[j]!;
      return Math.abs(box.x - other.x) < (box.width + other.width) / 2 + GAP;
    });
    // Each move goes up, and never past the same label twice.
    for (let moved = true; moved;) {
      moved = false;
      for (const j of beside) {
        const top = out[j]! - boxes[j]!.height - GAP;
        if (out[i]! > top && out[i]! - box.height < out[j]! + GAP) {
          out[i] = top;
          moved = true;
        }
      }
    }
  });
  return out;
}
