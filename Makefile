.DEFAULT_GOAL := help

help: ## List the targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## Dependencies, and the `shard` command in ~/.local/bin
	pnpm install
	mkdir -p $(HOME)/.local/bin
	ln -sf $(CURDIR)/cli/shard.ts $(HOME)/.local/bin/shard

dev: ## Worker locally on :4630, simulated R2 and D1, token in .dev.vars
	@test -f .dev.vars || cp .dev.vars.example .dev.vars
	pnpm exec wrangler d1 migrations apply webshard --local
	pnpm exec wrangler dev --infer-origin-from-routes=false

test: ## Tests of the Worker (local R2) and the CLI
	pnpm test

typecheck: ## tsc on the Worker, the tests, the CLI and the overlay
	pnpm typecheck

format: ## Prettier on everything
	pnpm format

lint: ## Prose language: English outside README.it.md (scripts/check-prose.py)
	python3 scripts/check-prose.py

check: ## The full run: format, prose language, typecheck, tests
	pnpm format:check
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test

types: ## Regenerate worker-configuration.d.ts after a change to wrangler.jsonc
	pnpm exec wrangler types

db-migrate: ## Apply migrations/ to the remote D1 database
	pnpm exec wrangler d1 migrations apply webshard --remote

deploy: deploy-config check db-migrate ## Deploy the Worker, after a green check and the migrations
	pnpm exec wrangler deploy

deploy-config:
	@! grep -qE 'webshard\.example|00000000-0000' wrangler.jsonc || \
		(echo "wrangler.jsonc still has the example domain or D1 id: set the real ones" && exit 1)

logs: ## Live logs of the deployed Worker
	pnpm exec wrangler tail

.PHONY: help install dev test typecheck format lint check types db-migrate deploy deploy-config logs
