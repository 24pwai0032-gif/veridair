# ADR-008: Deploy on one server, with the same Compose file as everywhere else

**Status:** accepted, 2026-12-19

## Context

The spec asks for Azure Container Apps. Its natural partner is Azure's managed PostgreSQL, which offers TimescaleDB in the Apache edition only. Our charts read continuous aggregates, and those belong to the Community edition. Container Apps would need the database on a separate server or another company's service.

## Decision

Run everything on one virtual machine with `docker-compose.yml` plus `infra/compose.prod.yml`. Caddy sits in front and gets the HTTPS certificate.

- It is the setup that CI starts and tests on every push, so there is nothing new to go wrong.
- Any host with Docker will do: Azure, another cloud, or a university server.

## Consequences

- There is one machine. If it stops, so does Veridair, and an update means a few seconds of downtime.
- Backups are our job. `docs/deploy.md` has the command.
- One machine is enough for hundreds of sensors. To grow, move the database to a managed TimescaleDB service first: only `DATABASE_URL` and `DATABASE_RO_URL` change. Then the web, API and worker images can run on Container Apps unchanged, with the object store on shared storage.
