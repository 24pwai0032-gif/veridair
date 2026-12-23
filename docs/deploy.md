# Put Veridair on a public server

This takes one Linux server with Docker and a domain name. [ADR-008](adr/008-one-server.md) explains why it isn't Azure Container Apps.

## What you need

- **A server** with 2 CPUs, 4 GB of memory and 30 GB of disk, running Ubuntu 24.04. Any provider works. [Azure for Students](https://azure.microsoft.com/en-us/pricing/offers/students/) gives $100 of credit without a credit card. Check the price of the size you pick, because an always-on server uses that credit up.
- **A domain name** pointing at the server's address. A free subdomain is fine, such as Azure's own `name.region.cloudapp.azure.com`.
- **Ports 80 and 443** open to everyone, and port 22 open only to you.

## Set it up

1. Install Docker by following [its guide for Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
2. Clone the repository on the server. While it's private, add a read-only [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) first.
3. In the repository folder, create `.env`. Put your own domain in the first line.

   ```bash
   cat > .env <<END
   DOMAIN=air.example.org
   DB_PASSWORD=$(openssl rand -hex 24)
   DB_RO_PASSWORD=$(openssl rand -hex 24)
   COMPOSE_FILE=docker-compose.yml:infra/compose.prod.yml
   STATUS_PAGE=peshawar
   END
   chmod 600 .env
   ```

4. Start everything. The first build takes several minutes.

   ```bash
   docker compose up --build --detach --wait caddy worker
   ```

5. Load two networks with real sensors, in Peshawar and in Hampton, Virginia. New readings then arrive every 15 minutes. The last line it prints is the demo account's password.

   ```bash
   docker compose exec api python -m veridair_api.seed --live --read-only
   ```

6. Check it from your own computer:

   ```bash
   infra/smoke.sh https://air.example.org
   ```

   The check creates an account and an empty workspace called "Smoke test".

Visitors can now open `/status/peshawar` without signing in, or sign in as `demo@example.com` with the password from step 5.

**To show the simulated network instead,** leave out `STATUS_PAGE` in step 3 and `--live` in step 5. Its page is `/status/demo`.

## Before you share the address

- **Anyone can create an account** and upload files of up to 50 MB. Watch the disk with `df -h`.
- **The demo account is shared.** It can't change the network, but people using it see each other's conversations with the agent, and share its limit of 10 questions a minute.
- **The agent gives scripted answers** until you choose a language model. Set `LLM_PROVIDER` and `LLM_API_KEY` in `.env`, then run step 4 again. Every question then costs money, so set a spending limit with the provider first.
- **Live readings come from a free service without promises,** AirGradient's open map. When it doesn't answer, the pages show how old the last reading is.
- **The simulated network's dates don't move.** Its data ends on the day you loaded it. Run step 5 again to replace it with a fresh one. This also makes a new password, unless you pass one with `exec -e DEMO_PASSWORD=...`.

## Look after it

| Task | Command |
|---|---|
| Update | `git pull && docker compose up --build --detach --wait caddy worker` |
| See what's running | `docker compose ps` |
| Read the logs | `docker compose logs --tail 100 api worker` |
| Back up everything | `infra/backup.sh backup-$(date +%F)` |
| Stop it, keeping the data | `docker compose down` |

`pg_dump` warns about circular foreign keys. That is normal with TimescaleDB. Copy each backup folder to another machine. It holds everyone's data, so keep it private.

`DB_PASSWORD` is fixed when the database is first created. Changing it in `.env` later locks Veridair out of its own data.

**To restore** onto a new server, do steps 1 to 3 above, copy the backup folder there, then run:

```bash
docker compose build api
infra/restore.sh backup-2026-12-19
docker compose up --build --detach --wait caddy worker
```

A backup only restores into the TimescaleDB version it came from, which is the one named in `docker-compose.yml`. Use the same version of this repository as when you made the backup, and update afterwards.
