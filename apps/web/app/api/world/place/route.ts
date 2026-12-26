import type { NextRequest } from "next/server";
import { placeAir, respond } from "@/lib/world/server";

export const dynamic = "force-dynamic";

/** Every live sensor within 25 km of a place, and the last days of the nearest (ADR-014). */
export const GET = (request: NextRequest) =>
  respond(async () => placeAir(request.nextUrl.searchParams), 300, 3600);
