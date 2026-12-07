COMPOSE := docker compose

.PHONY: up down restart logs ps test reset

up:
	$(COMPOSE) up --build -d

down:
	$(COMPOSE) down --remove-orphans

restart:
	$(COMPOSE) restart app app-2 nginx

logs:
	$(COMPOSE) logs -f --tail=100

ps:
	$(COMPOSE) ps

test:
	$(COMPOSE) run --rm --no-deps -e GRAPHQL_URL=http://nginx/graphql app npm run test:integration

# Destructive: this removes the PostgreSQL data volume.
reset:
	$(COMPOSE) down --remove-orphans --volumes
