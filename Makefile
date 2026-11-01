.DEFAULT_GOAL := help

help: ## Mostra i target
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## Dipendenze e comando `mock` in ~/.local/bin
	pnpm install
	mkdir -p $(HOME)/.local/bin
	ln -sf $(CURDIR)/cli/mock.ts $(HOME)/.local/bin/mock

dev: ## Worker in locale su :4630, R2 simulato, token in .dev.vars
	@test -f .dev.vars || cp .dev.vars.example .dev.vars
	pnpm exec wrangler dev

test: ## Test del Worker (R2 locale) e della CLI
	pnpm test

typecheck: ## tsc su Worker, test e CLI
	pnpm typecheck

format: ## Prettier su tutto
	pnpm format

check: ## Il giro completo: format, typecheck, test
	pnpm format:check
	$(MAKE) typecheck
	$(MAKE) test

types: ## Rigenera worker-configuration.d.ts dopo un cambio a wrangler.jsonc
	pnpm exec wrangler types

deploy: check ## Deploy su mock.esse.dev, solo dopo il giro verde
	pnpm exec wrangler deploy

logs: ## Log in tempo reale del Worker in produzione
	pnpm exec wrangler tail

.PHONY: help install dev test typecheck format check types deploy logs
