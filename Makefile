UV := uv run
.PHONY: setup live dev full seed stop offline test e2e lint format notebook openapi

setup:
	uv sync
# Live data on this computer: no Docker, but it needs PostgreSQL and Node.js
live:
	$(UV) python scripts/live.py
dev:
	docker compose up --build
full:
	MLFLOW_TRACKING_URI=http://mlflow:5000 docker compose --profile full up --build
seed:
	docker compose exec api python -m veridair_api.seed --research
stop:
	docker compose --profile full down
# The web app on recorded answers, with no Docker and no database
offline:
	cd apps/web && npm ci && npm run build && (node demo/offline.mjs & npm start)
test:
	$(UV) pytest
	npm --prefix apps/web test
e2e:
	npm --prefix apps/web run e2e
lint:
	$(UV) ruff check . && $(UV) ruff format --check . && $(UV) mypy packages/veridair_ml/src apps/agents/src apps/api/veridair_api scripts/live.py scripts/world.py
	npm --prefix apps/web run lint
format:
	$(UV) ruff check . --fix && $(UV) ruff format .
notebook:
	$(UV) python -m nbconvert --to notebook --execute --inplace notebooks/01_course_core_knn.ipynb notebooks/02_calibration.ipynb notebooks/03_drift_uncertainty.ipynb
openapi:
	$(UV) python scripts/export_openapi.py
	npm --prefix apps/web run types
