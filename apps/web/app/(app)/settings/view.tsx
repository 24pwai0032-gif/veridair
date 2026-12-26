"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { CategoryMark } from "@/components/ui/air";
import { Hills } from "@/components/ui/hills";
import {
  Button,
  cx,
  Empty,
  Failure,
  Field,
  Input,
  Loaded,
  PageHeader,
  Panel,
  Skeleton,
} from "@/components/ui/primitives";
import { toast, toastError } from "@/components/ui/toast";
import { api, unwrap, type Schemas } from "@/lib/api/client";
import { day } from "@/lib/format";
import { readStatus } from "@/lib/public-status";
import { q, type Me } from "@/lib/queries";
import { useSession } from "@/lib/session";

export function SettingsPage() {
  const { workspace } = useSession();
  return (
    <div className="grid gap-5">
      <PageHeader
        title="Settings"
        lead="The name of your network, what the public sees, and keys."
      />
      {!workspace ? (
        <Skeleton className="h-175 max-w-3xl sm:h-141" />
      ) : workspace.role === "owner" ? (
        <div className="grid items-start gap-x-14 gap-y-5 xl:grid-cols-[minmax(0,48rem)_1fr]">
          <div className="grid gap-5">
            <Workspace key={workspace.id} workspace={workspace} />
            <ApiKeys />
          </div>
          <Preview workspace={workspace} />
        </div>
      ) : (
        <Panel>
          <Empty title="Only owners can change settings">
            You are {workspace.role === "editor" ? "an editor" : "a viewer"} in {workspace.name}.
            Ask an owner to change its name, status page or API keys.
          </Empty>
        </Panel>
      )}
    </div>
  );
}

function Workspace({ workspace }: { workspace: Schemas["WorkspaceOut"] }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (body: Schemas["WorkspaceIn"]) => unwrap(api.PATCH("/v1/workspace", { body })),
    onMutate: async (body) => {
      await client.cancelQueries(q.me());
      const before = client.getQueryData(q.me().queryKey);
      client.setQueryData(
        q.me().queryKey,
        (me: Me | undefined) =>
          me && {
            ...me,
            workspaces: me.workspaces.map((w) =>
              w.id === workspace.id
                ? {
                    ...w,
                    name: body.name ?? w.name,
                    public_status: body.public_status ?? w.public_status,
                  }
                : w,
            ),
          },
      );
      return { before };
    },
    onError: (error, _body, context) => {
      client.setQueryData(q.me().queryKey, context?.before);
      toastError(error);
    },
    onSuccess: () => toast("Settings saved"),
    onSettled: () => void client.invalidateQueries(q.me()),
  });
  const path = `/status/${workspace.slug}`;
  return (
    <>
      <Panel title="Workspace">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ name: String(new FormData(event.currentTarget).get("name")) });
          }}
        >
          <div className="min-w-60 flex-1">
            <Field label="Network name">
              <Input name="name" defaultValue={workspace.name} required maxLength={120} />
            </Field>
          </div>
          <Button type="submit">Save name</Button>
        </form>
      </Panel>
      <Panel title="Public status page">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            role="switch"
            checked={workspace.public_status}
            onChange={(event) => save.mutate({ public_status: event.target.checked })}
            className="accent-link mt-1 size-4"
          />
          <span>
            Show current air quality to anyone with the link
            <span className="text-muted block text-xs">
              It shows site names, positions and categories. Sensors, readings and people stay
              private.
            </span>
          </span>
        </label>
        {workspace.public_status && (
          <p className="mt-3">
            <a href={path} target="_blank" className="text-link num text-xs hover:underline">
              {path}
            </a>
          </p>
        )}
      </Panel>
    </>
  );
}

/** The public status page as visitors see it now, on a sheet of glass beside its switch. */
function Preview({ workspace }: { workspace: Schemas["WorkspaceOut"] }) {
  const open = workspace.public_status;
  const status = useQuery({ ...q.publicStatus(workspace.slug), enabled: open });
  const standards = useQuery(q.standards());
  const read = useMemo(
    () => status.data && standards.data && readStatus(status.data, standards.data),
    [status.data, standards.data],
  );
  const category = read?.worst?.category ? read.categories.get(read.worst.category) : undefined;
  return (
    <a
      href={open ? `/status/${workspace.slug}` : undefined}
      target="_blank"
      className="group mx-auto w-full max-w-md [perspective:1200px] max-xl:hidden"
    >
      <div className="glass relative [transform:rotateY(-24deg)_rotateX(7deg)] overflow-hidden rounded-md transition-transform duration-500 ease-out group-hover:[transform:rotateY(-8deg)_rotateX(3deg)]">
        <Hills
          month={new Date().getUTCMonth() + 1}
          className={cx("aspect-4/5 w-full", !open && "opacity-25 grayscale")}
        />
        <div className={cx("absolute inset-0 grid content-start p-6", open && "text-white")}>
          <span className="text-sm">{workspace.name}</span>
          <span className="mt-2 text-3xl leading-none font-light text-balance">
            {!open ? "Private" : read ? (category?.label ?? "No current readings") : ""}
          </span>
          {open && read?.worst && (
            <span className="mt-3 flex items-center gap-2">
              <CategoryMark category={category} /> at {read.worst.name}
            </span>
          )}
        </div>
      </div>
      <span className="halo mt-6 block text-center text-sm">
        {open ? "What visitors see now" : "Nobody outside your network sees this page"}
      </span>
    </a>
  );
}

function ApiKeys() {
  const client = useQueryClient();
  const keys = useQuery(q.apiKeys());
  const [fresh, setFresh] = useState<string | null>(null);
  const refresh = () => void client.invalidateQueries(q.apiKeys());
  const create = useMutation({
    mutationFn: (label: string) => unwrap(api.POST("/v1/api-keys", { body: { label } })),
    onSuccess: ({ key }) => {
      setFresh(key);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/v1/api-keys/{key_id}", { params: { path: { key_id: id } } })),
    onSuccess: () => toast("Key revoked"),
    onError: toastError,
    onSettled: refresh,
  });
  return (
    <Panel title="API keys">
      <p className="text-muted mb-4 max-w-[60ch]">
        Use a key to send readings or fetch results from a script. A key can do what an editor can.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          create.mutate(String(new FormData(form).get("label")), { onSuccess: () => form.reset() });
        }}
      >
        <div className="min-w-60 flex-1">
          <Field label="What is the key for?">
            <Input name="label" placeholder="Nightly upload script" required maxLength={120} />
          </Field>
        </div>
        <Button type="submit" icon="plus" disabled={create.isPending}>
          Create key
        </Button>
      </form>
      {create.error && <Failure error={create.error} />}
      {fresh && (
        <div className="bg-surface-2 mt-4 grid gap-2 rounded-sm p-3" role="status">
          <p className="text-xs">Copy this key now. It won’t be shown again.</p>
          <div className="flex items-center gap-2">
            <code className="num min-w-0 flex-1 truncate text-xs">{fresh}</code>
            <Button
              icon="copy"
              onClick={() =>
                navigator.clipboard.writeText(fresh).then(
                  () => toast("Key copied"),
                  () => toast("Select the key and copy it by hand", "danger"),
                )
              }
            >
              Copy key
            </Button>
          </div>
        </div>
      )}
      <div className="mt-4">
        <Loaded query={keys} skeleton={<Skeleton className="h-12" />}>
          {(list) => (
            <ul className="divide-y">
              {list.map((key) => (
                <li key={key.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate">{key.label}</span>
                    <span className="text-muted text-xs">Created {day(key.created_at)}</span>
                  </span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (confirm(`Revoke “${key.label}”? Scripts that use it stop working.`))
                        revoke.mutate(key.id);
                    }}
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </div>
    </Panel>
  );
}
