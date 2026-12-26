/** Reads the land around a place and gets it ready for drawing, away from the page's thread. */
import type { Spot } from "@/lib/world/geo";
import { prepare } from "./land";
import { landAround } from "./tiles";

addEventListener("message", async ({ data: mid }: MessageEvent<Spot>) => {
  await landAround(mid, (land) => {
    const parts = prepare(land, mid);
    const lists = Object.values(parts).filter((v) => ArrayBuffer.isView(v));
    postMessage(parts, { transfer: lists.map((list) => list.buffer) });
  });
  close();
});
