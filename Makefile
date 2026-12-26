.DEFAULT_GOAL := help

help: ## List the targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## Dependencies, and the `shard` command in ~/.local/bin
	pnpm install
	mkdir -p $(HOME)/.local/bin
	ln -sf $(CURDIR)/cli/shard.ts $(HOME)/.local/bin/shard

# Where each agent looks for skills: Claude Code, Codex, then Pi and OpenCode.
SKILL_DIRS := $(HOME)/.claude/skills $(HOME)/.codex/skills $(HOME)/.agents/skills

# Never replaces what is there: an agent not installed, a link already made or something else
# under the same name are each reported and left alone.
skill: ## The agent skill linked for each agent installed here (Claude Code, Codex, Pi, OpenCode)
	@for d in $(SKILL_DIRS); do \
		if [ ! -d "$$(dirname "$$d")" ]; then echo "skip $$d: that agent is not installed"; \
		elif [ "$$(readlink "$$d/webshard")" = "$(CURDIR)/skills/webshard" ]; then echo "ok $$d/webshard"; \
		elif [ -e "$$d/webshard" ] || [ -L "$$d/webshard" ]; then echo "skip $$d/webshard: something else is there"; \
		else mkdir -p "$$d" && ln -s "$(CURDIR)/skills/webshard" "$$d/webshard" && echo "linked $$d/webshard"; fi; \
	done

dev: ## Worker locally on :4630, simulated R2 and D1, token in .dev.vars
	@test -f .dev.vars || cp .dev.vars.example .dev.vars
	pnpm exec wrangler d1 migrations apply webshard --local
	pnpm exec wrangler dev --infer-origin-from-routes=false

test: ## Tests of the Worker (local R2) and the CLI
	pnpm test

typecheck: ## tsc on the Worker, the tests, the CLI, the pages and the browser tests
	pnpm typecheck

format: ## Prettier on everything
	pnpm format

lint: ## Prose language: English outside README.it.md (scripts/check-prose.py)
	python3 scripts/check-prose.py

e2e: ## The board in a real browser (Chromium, and WebKit as a phone), on a Worker of its own
	pnpm exec playwright install --only-shell chromium
	pnpm exec playwright install webkit
	pnpm e2e

check: ## The full run: format, prose language, typecheck, tests
	pnpm format:check
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test

types: ## Regenerate worker-configuration.d.ts after a change to wrangler.jsonc
	pnpm exec wrangler types

db-migrate: ## Apply migrations/ to the remote D1 database
	pnpm exec wrangler d1 migrations apply webshard --remote

deploy: deploy-config check e2e db-migrate ## Deploy the Worker, after a green check, the browser tests and the migrations
	pnpm exec wrangler deploy

deploy-config:
	@! grep -qE 'webshard\.example|00000000-0000' wrangler.jsonc || \
		(echo "wrangler.jsonc still has the example domain or D1 id: set the real ones" && exit 1)

logs: ## Live logs of the deployed Worker
	pnpm exec wrangler tail

.PHONY: help install skill dev test typecheck format lint e2e check types db-migrate deploy deploy-config logs
