# Question Paper Platform - common tasks (Linux/macOS; PowerShell equivalents in architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md)
API=apps/api
WEB=apps/web

.PHONY: setup dev api web test migrate seed doctor build samples e2e

setup:            ## first-time local setup
	cd $(API) && go mod tidy && go run ./cmd/qpctl setup local && go run ./cmd/qpctl migrate --env local && go run ./cmd/qpctl seed --env local
	pnpm install

api:              ## Go API on :8787 (native, SQLite)
	cd $(API) && go run ./cmd/server

web:              ## Vite dev server on :5173 (proxies /api to :8787)
	pnpm --filter @qpp/web dev

dev:              ## API + web together
	$(MAKE) -j2 api web

test:             ## Go unit + integration tests, web type-check
	cd $(API) && go test ./...
	pnpm --filter @qpp/web typecheck

migrate:          ## make migrate ENV=staging
	@if [ "$(ENV)" = "local" ] || [ -z "$(ENV)" ]; then cd $(API) && go run ./cmd/qpctl migrate --env local; \
	else cd $(API) && npx wrangler d1 migrations apply qp-$(subst production,prod,$(ENV)) --remote --env $(ENV); fi

seed:
	cd $(API) && go run ./cmd/qpctl seed --env local

doctor:
	cd $(API) && go run ./cmd/qpctl doctor --env $(or $(ENV),local)

build:            ## production build: web dist + single native binary serving it
	pnpm --filter @qpp/web build
	cd $(API) && go build -o ../../build/qp-server ./cmd/server && go build -o ../../build/qpctl ./cmd/qpctl

samples:          ## regenerate sample workbooks, seed SQL and fixtures
	python data/samples/generate_sample_question_bank.py

e2e:              ## browser end-to-end walkthrough (needs a running server and Python Playwright)
	python tests/e2e/walkthrough.py
