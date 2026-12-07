.PHONY: demo dev seed test build stop

demo:
	docker compose up --build

stop:
	docker compose down

seed:
	python data/seed/generate.py

dev:
	@echo "Starting Geolysis API (http://localhost:8000) and Web (http://localhost:5173)..."
	@start /b cmd /c "set PYTHONPATH=packages/engine;apps/api && python -m uvicorn app.main:app --host 0.0.0.0 --port 8000" 2>nul || (PYTHONPATH=packages/engine:apps/api python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 &)
	cd apps/web && npm run dev

test:
	python packages/engine/tests/test_engine.py -v
	python apps/api/tests/test_api.py -v
	cd apps/web && npx playwright test

build:
	cd apps/web && npm run build
