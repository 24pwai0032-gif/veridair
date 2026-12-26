/** Loads the land around a network and gets it ready for drawing, away from the page's thread. */
import { landAround, prepare, type Parts, type Spot } from "./land";

addEventListener("message", async ({ data: mid }: MessageEvent<Spot>) => {
  const parts: Parts = prepare(await landAround(mid), mid);
  const lists = Object.values(parts).filter((v) => ArrayBuffer.isView(v));
  postMessage(parts, { transfer: lists.map((list) => list.buffer) });
});
