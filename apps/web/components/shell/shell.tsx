"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useStandard } from "@/components/ui/air";
import { Credits, LandCredits } from "@/components/ui/credits";
import { Icon } from "@/components/ui/icons";
import { Logo } from "@/components/ui/logo";
import { cx, Dialog, Failure, IconButton, Skeleton } from "@/components/ui/primitives";
import { toastError } from "@/components/ui/toast";
import { scene } from "@/components/world/scene";
import { useBareValley, usePlaces } from "@/components/world/use-places";
import { q, type Sensor } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { useSession } from "@/lib/session";
import { LiveSign } from "./live-sign";
import { NAV } from "./nav";
import { Palette } from "./palette";
import { ScopeControls } from "./scope-controls";
import { ThemeToggle } from "./theme";

/** Pages where a date range and a standard would change nothing. */
const UNSCOPED = ["/agent", "/reports", "/settings"];
const COLLAPSED = "veridair.sidebar";
const onStorage = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};

function useCollapsed() {
  const collapsed = useSyncExternalStore(
    onStorage,
    () => localStorage.getItem(COLLAPSED) === "1",
    () => false,
  );
  const toggle = () => {
    localStorage.setItem(COLLAPSED, collapsed ? "0" : "1");
    window.dispatchEvent(new Event("storage"));
  };
  return [collapsed, toggle] as const;
}

/** g then a letter goes to a page, / or Ctrl+K opens search. Ignored while typing. */
function useShortcuts(openPalette: () => void, go: (href: string) => void) {
  useEffect(() => {
    let armed = 0;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        return openPalette();
      }
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (target.closest("input, textarea, select, [contenteditable], dialog")) return;
      if (event.key === "/") {
        event.preventDefault();
        return openPalette();
      }
      if (event.key === "g") {
        armed = event.timeStamp;
        return;
      }
      const item = NAV.find((n) => n.shortcut === event.key);
      if (item && armed && event.timeStamp - armed < 1200) go(item.href);
      armed = 0;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPalette, go]);
}

function NavLinks({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { href } = useScope();
  return (
    <ul className="grid gap-0.5">
      {NAV.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <li key={item.href}>
            <Link
              href={href(item.href)}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              title={collapsed ? item.label : undefined}
              className={cx(
                "flex h-9 items-center gap-3 rounded-full px-2.5 text-sm transition-colors duration-150",
                active ? "bg-surface-2 text-text font-medium" : "text-muted hover:text-text",
              )}
            >
              <Icon name={item.icon} className={active ? "text-link" : ""} />
              <span className={collapsed ? "sr-only" : ""}>{item.label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function WorkspaceSwitcher() {
  const { workspace, workspaces, switchTo } = useSession();
  if (!workspace) return <Skeleton className="h-5 w-32" />;
  const sign = <LiveSign workspace={workspace.id} />;
  if (workspaces.length === 1)
    return (
      <span className="grid max-w-60 min-w-0 gap-1 xl:shrink-0">
        <span className="truncate leading-tight font-medium">{workspace.name}</span>
        {sign}
      </span>
    );
  // The sign lies on the lower part of the menu, so both together make one large target.
  return (
    <span className="group relative grid max-w-52 min-w-0 xl:shrink-0">
      <select
        aria-label="Workspace"
        value={workspace.id}
        onChange={(event) => switchTo(event.target.value)}
        className="hover:bg-surface-2 h-10 w-full truncate rounded-sm bg-transparent px-2 text-sm font-medium group-has-[.live-sign]:pb-4"
      >
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute bottom-1 left-2.5">{sign}</span>
    </span>
  );
}

/** Open licences ask for the owner's name wherever their data is shown. */
function DataCredits() {
  const { workspace } = useSession();
  const { data } = useQuery({ ...q.sites(), enabled: Boolean(workspace) });
  return (
    <div className="halo grid gap-1 border-t pt-4 text-xs">
      <Credits sites={data ?? []} />
      <LandCredits />
    </div>
  );
}

function DataNotice({ children, className }: { children: ReactNode; className: string }) {
  return (
    <p className={cx("items-center gap-2 text-xs", className)}>
      <Icon name="info" size={14} className="text-info shrink-0" /> {children}
    </p>
  );
}

function Account() {
  const { user, signOut } = useSession();
  return (
    <details
      className="relative"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && (e.currentTarget.open = false)}
    >
      <summary
        aria-label="Account"
        className="text-muted hover:bg-surface-2 hover:text-text flex size-9 list-none items-center justify-center rounded-full"
      >
        <Icon name="user" />
      </summary>
      <div className="bg-solid absolute right-0 z-30 mt-2 w-60 rounded-md border p-2 shadow-lg">
        <p className="truncate px-2.5 pt-2 font-medium">{user?.name}</p>
        <p className="text-muted truncate px-2.5 pb-2 text-xs">{user?.email}</p>
        <button
          type="button"
          onClick={() => signOut().catch(toastError)}
          className="hover:bg-surface-2 w-full rounded-sm px-2.5 py-2 text-left"
        >
          Sign out
        </button>
      </div>
    </details>
  );
}

const NONE: Sensor[] = [];

/** Puts this network into the valley behind every page, in the air of its dustiest site. */
function NetworkScene() {
  const { indexCode } = useStandard();
  const sensors = useQuery(q.sensors(indexCode));
  const sites = useQuery(q.sites());
  const places = usePlaces(sensors.data ?? NONE);
  const known = Boolean(sensors.data && sites.data);
  useBareValley(!known && Boolean(sensors.error || sites.error));
  const pathname = usePathname();
  useEffect(() => {
    if (!known) return;
    const dust = places.flatMap((p) => p.value ?? []);
    scene.set({ places });
    if (pathname !== "/overview") scene.set({ dust: dust.length ? Math.max(...dust) : null });
  }, [places, known, pathname]);
  return null;
}

export function Shell({ children }: { children: ReactNode }) {
  const { me, workspace, signedOut } = useSession();
  const [collapsed, toggleCollapsed] = useCollapsed();
  const [palette, setPalette] = useState(false);
  const [sheet, setSheet] = useState(false);
  const router = useRouter();
  const { href } = useScope();
  const scoped = !UNSCOPED.includes(usePathname());
  const openPalette = useCallback(() => setPalette(true), []);
  const go = useCallback((path: string) => router.push(href(path)), [router, href]);
  useShortcuts(openPalette, go);

  useBareValley(Boolean(me.error && !signedOut));

  if (me.error && !signedOut) {
    return (
      <main className="mx-auto grid min-h-dvh max-w-md content-center p-6">
        <Failure error={me.error} retry={() => void me.refetch()} />
      </main>
    );
  }
  return (
    <div className="isolate flex min-h-dvh">
      {workspace && <NetworkScene />}
      <a
        href="#main"
        className="bg-primary text-on-primary sr-only z-50 rounded-sm px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <nav
        aria-label="Main"
        className={cx(
          "glass sticky top-4 z-10 my-4 ml-4 hidden h-[calc(100dvh-2rem)] shrink-0 flex-col rounded-md p-2.5 transition-[width] duration-200 ease-out md:flex",
          collapsed ? "w-[60px]" : "w-48",
        )}
      >
        <Link
          href={href("/overview")}
          className="mb-3 flex h-10 items-center gap-2.5 rounded-sm px-2"
        >
          <Logo />
          <span className={collapsed ? "sr-only" : "font-semibold tracking-tight"}>Veridair</span>
        </Link>
        <NavLinks collapsed={collapsed} />
        <IconButton
          icon="collapse"
          label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={toggleCollapsed}
          className="mt-auto"
        />
      </nav>

      <div className="flex min-w-0 flex-1 flex-col pb-18 md:pb-0">
        <header className="glass-blur sticky top-3 z-20 mx-3 mt-3 rounded-md md:top-4 md:mx-6 md:mt-4">
          <div className="flex h-13 items-center gap-2 pr-2 pl-4">
            <div className="flex min-w-0 flex-1 items-center gap-5">
              <WorkspaceSwitcher />
              {workspace?.data_notice && (
                <DataNotice className="text-muted hidden xl:flex">
                  {workspace.data_notice}
                </DataNotice>
              )}
            </div>
            {scoped && (
              <div className="hidden lg:block">
                <ScopeControls />
              </div>
            )}
            <button
              type="button"
              onClick={openPalette}
              className="text-muted hover:text-text bg-surface-2 hidden h-9 items-center gap-2 rounded-full px-3.5 text-sm sm:flex"
            >
              <Icon name="search" size={16} /> Search
              <kbd className="num font-sans text-xs">Ctrl K</kbd>
            </button>
            <IconButton icon="search" label="Search" onClick={openPalette} className="sm:hidden" />
            <ThemeToggle />
            <Account />
          </div>
          {scoped && (
            <div className="border-t px-3 py-2 lg:hidden">
              <ScopeControls />
            </div>
          )}
        </header>

        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-10 outline-none md:px-6"
        >
          {children}
        </main>
        <footer className="relative z-1 mx-auto w-full max-w-[1440px] px-4 pb-6 md:px-6">
          <DataCredits />
        </footer>
        {/* At the bottom where the header has no room, so its arrival doesn't push the page down. */}
        {workspace?.data_notice && (
          <aside
            aria-label="About this data"
            className="sticky bottom-20 z-10 mx-auto mb-3 md:bottom-3 xl:hidden"
          >
            <DataNotice className="glass-blur flex rounded-full px-4 py-1.5">
              {workspace.data_notice}
            </DataNotice>
          </aside>
        )}
      </div>

      <div className="glass-blur fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 grid grid-cols-5 rounded-md md:hidden">
        {NAV.slice(0, 5)
          .filter((n) => n.href !== "/network")
          .map((item) => (
            <MobileTab key={item.href} {...item} />
          ))}
        <button
          type="button"
          onClick={() => setSheet(true)}
          className="text-muted grid h-14 place-content-center justify-items-center gap-0.5 text-[11px]"
        >
          <Icon name="menu" /> More
        </button>
      </div>
      <Dialog
        open={sheet}
        onClose={() => setSheet(false)}
        title="Menu"
        className="mb-0 w-full max-w-none rounded-b-none"
      >
        <nav aria-label="All pages" className="p-3 pb-6">
          <NavLinks onNavigate={() => setSheet(false)} />
        </nav>
      </Dialog>
      <Palette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}

function MobileTab({ href: path, label, icon }: (typeof NAV)[number]) {
  const pathname = usePathname();
  const { href } = useScope();
  const active = pathname.startsWith(path);
  return (
    <Link
      href={href(path)}
      aria-current={active ? "page" : undefined}
      className={cx(
        "grid h-14 place-content-center justify-items-center gap-0.5 text-[11px]",
        active ? "text-link" : "text-muted",
      )}
    >
      <Icon name={icon} /> {label}
    </Link>
  );
}
