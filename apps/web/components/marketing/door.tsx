"use client";

import Link from "next/link";
import { useSignedInBefore } from "@/lib/session";

/** From the public pages into the app. */
export function Door() {
  const inside = useSignedInBefore();
  return (
    <Link
      href={inside ? "/overview" : "/login"}
      className="hover:bg-surface-2 rounded-full border px-4 py-1.5"
    >
      {inside ? "Your network" : "Sign in"}
    </Link>
  );
}
