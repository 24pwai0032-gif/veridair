FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.12.21 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies first, so a code change doesn't reinstall them.
COPY pyproject.toml uv.lock ./
COPY packages/veridair_ml/pyproject.toml packages/veridair_ml/
COPY apps/agents/pyproject.toml apps/agents/
COPY apps/api/pyproject.toml apps/api/
RUN uv sync --frozen --no-default-groups --no-install-workspace
COPY packages/veridair_ml packages/veridair_ml
COPY apps/agents apps/agents
COPY apps/api apps/api
RUN uv sync --frozen --no-default-groups --no-editable

FROM python:3.12-slim
# LightGBM needs the OpenMP runtime. PDF reports need Pango, and fonts for all four languages.
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
        libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 \
        fonts-inter fonts-jetbrains-mono fonts-noto-core \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 veridair \
    && install -d -o veridair /data/objects
COPY --from=build /app/.venv /app/.venv
COPY apps/api/alembic.ini /srv/
COPY apps/api/alembic /srv/alembic
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /srv
USER veridair
EXPOSE 8000
# If a server closes an idle connection just as a proxy uses it again, that request fails. So it waits
# longer than Caddy, which gives up after 120 seconds.
CMD ["uvicorn", "veridair_api.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", \
     "--timeout-keep-alive", "130"]
