import { respond, worldNow } from "@/lib/world/server";

export const dynamic = "force-dynamic";

/** Who measures PM2.5 where, all over the world (ADR-014). */
export const GET = () => respond(worldNow, 600, 86_400);
