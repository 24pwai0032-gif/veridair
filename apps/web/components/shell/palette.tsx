"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Icon, type IconName } from "@/components/ui/icons";
import { cx, Dialog } from "@/components/ui/primitives";
import { POLLUTANTS } from "@/lib/format";
import { q } from "@/lib/queries";
import { useScope } from "@/lib/scope";
import { NAV } from "./nav";

type Item = { href: string; label: string; hint: string; icon: IconName };

export function Palette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Search"
      bare
      className="mt-[12vh] w-[min(94vw,560px)]"
    >
      <Search onClose={onClose} />
    </Dialog>
  );
}

function Search({ onClose }: { onClose: () => void }) {
  const { href, standard } = useScope();
  const router = useRouter();
  const sensors = useQuery(q.sensors(standard));
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();

  const pages: Item[] = NAV.map((n) => ({ ...n, hint: `g ${n.shortcut}` }));
  const devices: Item[] = (sensors.data ?? []).map((s) => ({
    href: `/sensors/${s.id}`,
    label: s.name,
    hint: `${s.site_name} · ${POLLUTANTS[s.pollutant]}`,
    icon: "sensors",
  }));
  const wanted = text.trim().toLowerCase().split(/\s+/);
  const found = [...pages, ...(text ? devices : [])]
    .filter((item) => wanted.every((w) => `${item.label} ${item.hint}`.toLowerCase().includes(w)))
    .slice(0, 12);
  const open = (item: Item | undefined) => {
    if (!item) return;
    router.push(href(item.href));
    onClose();
  };

  return (
    <div>
      <div className="flex items-center gap-3 border-b px-4">
        <Icon name="search" className="text-muted" />
        <input
          autoFocus
          role="combobox"
          aria-label="Search pages and sensors"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={found[active] ? `${id}-${active}` : undefined}
          placeholder="Find a page or a sensor"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step) {
              event.preventDefault();
              setActive((a) => (a + step + found.length) % Math.max(found.length, 1));
            }
            if (event.key === "Enter") open(found[active]);
          }}
          className="placeholder:text-muted h-12 w-full bg-transparent text-base outline-none"
        />
      </div>
      <ul
        id={id}
        role="listbox"
        aria-label="Results"
        className="max-h-[50vh] overflow-y-auto p-1.5"
      >
        {found.map((item, i) => (
          <li
            key={item.href}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseMove={() => setActive(i)}
            onClick={() => open(item)}
            className={cx(
              "flex cursor-pointer items-center gap-3 rounded-sm px-2.5 py-2",
              i === active && "bg-surface-2",
            )}
          >
            <Icon name={item.icon} className="text-muted" />
            <span className="truncate">{item.label}</span>
            <span className="text-muted ml-auto text-xs whitespace-nowrap">{item.hint}</span>
          </li>
        ))}
        {found.length === 0 && (
          <li className="text-muted px-2.5 py-3">Nothing matches “{text}”.</li>
        )}
      </ul>
    </div>
  );
}
