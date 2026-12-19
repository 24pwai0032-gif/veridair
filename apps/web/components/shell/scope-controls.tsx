"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Dialog, Field, Input } from "@/components/ui/primitives";
import { shortName } from "@/lib/format";
import { q } from "@/lib/queries";
import { PRESETS, useScope } from "@/lib/scope";

const select =
  "h-9 min-w-0 flex-1 truncate rounded-sm border bg-surface px-2 text-sm lg:w-44 lg:flex-none";

export function ScopeControls() {
  const { range, standard, set } = useScope();
  const standards = useQuery(q.standards());
  const [custom, setCustom] = useState(false);
  const choices = standards.data?.filter((s) => s.kind !== "mapping") ?? [];

  return (
    <div className="flex gap-2">
      <select
        aria-label="Date range"
        className={select}
        value={range.preset ?? "custom"}
        onChange={(event) => {
          if (event.target.value === "custom") setCustom(true);
          else set({ range: event.target.value, from: null, to: null });
        }}
      >
        {Object.entries(PRESETS).map(([key, preset]) => (
          <option key={key} value={key}>
            {preset.label}
          </option>
        ))}
        <option value="custom">{range.preset ? "Custom dates…" : range.label}</option>
      </select>
      <select
        aria-label="Standard"
        className={select}
        value={standard}
        onChange={(event) => set({ standard: event.target.value })}
      >
        {choices.length === 0 && <option value={standard}>Loading standards…</option>}
        {choices.map((s) => (
          <option key={s.code} value={s.code}>
            {shortName(s.name)}
            {s.verified ? "" : " (unverified)"}
          </option>
        ))}
      </select>
      <Dialog open={custom} onClose={() => setCustom(false)} title="Custom dates">
        <form
          className="grid gap-4 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            set({ range: null, from: String(form.get("from")), to: String(form.get("to")) });
            setCustom(false);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <Input name="from" type="date" required defaultValue={range.from.slice(0, 10)} />
            </Field>
            <Field label="To">
              <Input name="to" type="date" required defaultValue={range.to.slice(0, 10)} />
            </Field>
          </div>
          <Button type="submit" variant="primary" className="justify-self-end">
            Show these dates
          </Button>
        </form>
      </Dialog>
    </div>
  );
}
