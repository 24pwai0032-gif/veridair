"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Failure, Field, Input } from "@/components/ui/primitives";
import { api, unwrap, workspaceStore } from "@/lib/api/client";
import { safePath } from "@/lib/safe-path";

export function LoginForm() {
  const params = useSearchParams();
  const router = useRouter();
  const [creating, setCreating] = useState(params.get("new") === "1");
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "");
    setBusy(true);
    setError(null);
    try {
      const credentials = { email: text("email"), password: text("password") };
      if (creating) {
        const body = { ...credentials, name: text("name"), workspace_name: text("workspace") };
        await unwrap(api.POST("/v1/auth/register", { body }));
      } else {
        await unwrap(api.POST("/v1/auth/login", { body: credentials }));
      }
      workspaceStore.clear();
      router.replace(safePath(params.get("next")));
    } catch (problem) {
      setError(problem as Error);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <h1 className="text-xl font-semibold">{creating ? "Create your account" : "Sign in"}</h1>
      {creating && (
        <>
          <Field label="Your name">
            <Input name="name" autoComplete="name" required />
          </Field>
          <Field label="Network name" hint="For example, your city or organisation">
            <Input name="workspace" required />
          </Field>
        </>
      )}
      <Field label="Email">
        <Input name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label="Password" hint={creating ? "At least 10 characters" : undefined}>
        <Input
          name="password"
          type="password"
          autoComplete={creating ? "new-password" : "current-password"}
          minLength={creating ? 10 : undefined}
          required
        />
      </Field>
      {error && <Failure error={error} />}
      <Button type="submit" variant="primary" disabled={busy} className="h-10">
        {creating ? "Create account" : "Sign in"}
      </Button>
      <button
        type="button"
        onClick={() => {
          setCreating(!creating);
          setError(null);
        }}
        className="text-link justify-self-start text-sm hover:underline"
      >
        {creating ? "I already have an account" : "Create an account"}
      </button>
    </form>
  );
}
