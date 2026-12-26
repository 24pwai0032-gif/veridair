"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api, ApiError, unwrap, workspaceStore } from "./api/client";
import { q } from "./queries";

/** Remembers that somebody has signed in here. It opens nothing, that takes the cookie. */
const SIGNED_IN = "veridair.signed-in";
const never = () => () => {};
const signedInBefore = () => {
  try {
    return localStorage.getItem(SIGNED_IN) !== null;
  } catch {
    return false; // this browser keeps nothing
  }
};
/** Whether public pages should show the way back into the app instead of the way to sign in. */
export const useSignedInBefore = () => useSyncExternalStore(never, signedInBefore, () => false);

/** The signed-in user and current workspace. Sends visitors who aren't signed in to /login. */
export function useSession() {
  const me = useQuery(q.me());
  const client = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const signedOut = me.error instanceof ApiError && me.error.status === 401;

  const signedIn = Boolean(me.data);
  useEffect(() => {
    if (signedIn) localStorage.setItem(SIGNED_IN, "");
    if (!signedOut) return;
    localStorage.removeItem(SIGNED_IN);
    router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [signedIn, signedOut, router, pathname]);

  const workspaces = me.data?.workspaces ?? [];
  const saved = workspaceStore.get();
  const workspace = workspaces.find((w) => w.id === saved) ?? workspaces[0] ?? null;

  const switchTo = useCallback(
    (id: string) => {
      workspaceStore.set(id);
      router.push("/overview");
      void client.resetQueries();
    },
    [client, router],
  );
  const signOut = useCallback(async () => {
    await unwrap(api.POST("/v1/auth/logout"));
    workspaceStore.clear();
    localStorage.removeItem(SIGNED_IN);
    client.clear();
    router.replace("/login");
  }, [client, router]);

  return { me, user: me.data ?? null, workspace, workspaces, signedOut, switchTo, signOut };
}

export function useCanEdit() {
  const { workspace } = useSession();
  return workspace?.role === "owner" || workspace?.role === "editor";
}
