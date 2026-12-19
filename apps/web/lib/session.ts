"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { api, ApiError, unwrap, workspaceStore } from "./api/client";
import { q } from "./queries";

/** The signed-in user and current workspace. Sends visitors who aren't signed in to /login. */
export function useSession() {
  const me = useQuery(q.me());
  const client = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const signedOut = me.error instanceof ApiError && me.error.status === 401;

  useEffect(() => {
    if (signedOut) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [signedOut, router, pathname]);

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
    client.clear();
    router.replace("/login");
  }, [client, router]);

  return { me, user: me.data ?? null, workspace, workspaces, signedOut, switchTo, signOut };
}

export function useCanEdit() {
  const { workspace } = useSession();
  return workspace?.role === "owner" || workspace?.role === "editor";
}
