UV := uv run
.PHONY: setup dev full stop test lint format notebook openapi

setup:
	uv sync
dev:
	docker compose up --build
full:
	docker compose --profile full up --build
stop:
	docker compose --profile full down
test:
	$(UV) pytest
lint:
	$(UV) ruff check . && $(UV) ruff format --check . && $(UV) mypy packages/veridair_ml/src apps/api/veridair_api
format:
	$(UV) ruff check . --fix && $(UV) ruff format .
notebook:
	$(UV) jupyter nbconvert --to notebook --execute --inplace notebooks/01_course_core_knn.ipynb notebooks/02_calibration.ipynb notebooks/03_drift_uncertainty.ipynb
openapi:
	$(UV) python scripts/export_openapi.py
