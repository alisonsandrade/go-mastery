# 5.3 Projeto Final: API de Finanças Pessoais (Blueprint Completo)

> "Programs must be written for people to read, and only incidentally for machines to execute." — Harold Abelson

Chegamos ao grande final do **Go Mastery**. Aqui vamos unir **absolutamente tudo** o que você dominou nos Módulos 1 ao 5 em um projeto de portfólio real, profissional e pronto para produção: uma **API REST de Finanças Pessoais**.

Este documento serve como a **especificação técnica (RFC)** e o **roteiro passo a passo** para você implementar o sistema do zero com padrões de mercado.

---

## 1. Requisitos Funcionais e Regras de Negócio

1. **Autenticação & Usuários:**
   * Cadastro de usuário (`role`: `user` ou `admin`) com senha protegida por `bcrypt`.
   * Login emitindo **Access Token JWT** (`15m`).
   * Todas as rotas `/api/v1/*` protegidas por `AuthMiddleware` (cada usuário só enxerga e movimenta **seus próprios** dados).
2. **Contas Financeiras (`accounts`):**
   * Criar conta (ex: `"Nubank"`, `"Carteira"`, `"Reserva"`).
   * Listar contas do usuário autenticado (com saldo atual em **centavos (`int64`)**).
3. **Categorias (`categories`):**
   * Criar e listar categorias (`income` ou `expense`).
4. **Transações e Transferências (`transactions`):**
   * Registrar **receita (`income`)** ou **despesa (`expense`)** atualizando o saldo da conta **na mesma transação ACID**.
   * Realizar **transferência (`transfer`)** entre duas contas do mesmo usuário usando **`SELECT ... FOR UPDATE`** (em ordem de ID para evitar deadlock!).
   * **Regra de ouro financeira:** todos os valores monetários são armazenados e trafegados como **`int64` em centavos** (ex: `R$ 125,50` → `12550`). **Zero `float64`!**
   * Listagem **paginada** usando nossa struct genérica `Page[T]` (Aula 2.3) com filtros por conta, categoria e período.
5. **Concorrência Real (Worker em Background):**
   * Um **Worker Pool** (Aula 3.4) que processa assincronamente a geração do **resumo mensal consolidado** (`monthly_reports`) de um usuário sob demanda (`POST /api/v1/reports/monthly`), respeitando `context.Context` e *Graceful Shutdown*.

---

## 2. Arquitetura de Pastas Oficial

```text
financas-api/
├── cmd/
│   └── api/
│       └── main.go                  # Wiring explícito, servidor HTTP, worker e graceful shutdown
├── internal/
│   ├── config/
│   │   └── config.go                # Leitura e validação fail-fast de variáveis de ambiente
│   ├── auth/
│   │   ├── password.go              # HashPassword / CheckPassword (bcrypt)
│   │   └── jwt.go                   # TokenManager (Generate / Verify)
│   ├── domain/
│   │   ├── errors.go                # Sentinel & Custom Errors (ValidationError, etc.)
│   │   ├── user.go                  # User + Role
│   │   ├── account.go               # Account + regras invariantes
│   │   ├── transaction.go           # Transaction + TransactionType (iota)
│   │   └── pagination.go            # Page[T any] + NewPage
│   ├── service/
│   │   ├── auth_service.go          # Register / Login
│   │   ├── account_service.go       # CRUD de contas
│   │   ├── transaction_service.go   # Receita, Despesa e Transferência ACID
│   │   └── report_worker.go         # Worker pool em background para relatórios mensais
│   ├── repository/
│   │   └── postgres/
│   │       ├── pool.go              # pgxpool configurado para produção
│   │       ├── tx.go                # PgTxManager (WithTx via context)
│   │       ├── user_repo.go
│   │       ├── account_repo.go      # Com SELECT ... FOR UPDATE
│   │       └── transaction_repo.go
│   └── httpapi/
│       ├── response.go              # writeJSON, readJSON, HandleHTTPError
│       ├── middleware.go            # Recover, RequestID, Logging (slog), Auth, RequireRole
│       ├── router.go                # http.ServeMux (Go 1.22+)
│       ├── auth_handler.go
│       ├── account_handler.go
│       └── transaction_handler.go
├── migrations/
│   └── 00001_init_schema.sql
├── Dockerfile                       # Multi-stage build (~15MB, non-root)
├── docker-compose.yml               # PostgreSQL 16 + API
├── Makefile                         # run, test, lint, migrate, build
├── .env.example
├── go.mod
└── go.sum
```

---

## 3. Modelagem do Banco de Dados (`migrations/00001_init_schema.sql`)

```sql
-- +goose Up
CREATE TABLE users (
    id            UUID PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE accounts (
    id            UUID PRIMARY KEY,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    balance_cents BIGINT NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, name)
);

CREATE TABLE categories (
    id         UUID PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, name, kind)
);

CREATE TABLE transactions (
    id             UUID PRIMARY KEY,
    user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    category_id    UUID REFERENCES categories(id) ON DELETE SET NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer_in', 'transfer_out')),
    amount_cents   BIGINT NOT NULL CHECK (amount_cents > 0),
    description    TEXT NOT NULL,
    occurred_at    TIMESTAMPTZ NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_transactions_user_occurred
    ON transactions (user_id, occurred_at DESC);

CREATE INDEX idx_transactions_account_occurred
    ON transactions (account_id, occurred_at DESC);

CREATE TABLE monthly_reports (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month      CHAR(7) NOT NULL, -- ex: '2026-12'
    income_cents    BIGINT NOT NULL DEFAULT 0,
    expense_cents   BIGINT NOT NULL DEFAULT 0,
    net_cents       BIGINT NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
    generated_at    TIMESTAMPTZ,
    UNIQUE (user_id, year_month)
);

-- +goose Down
DROP TABLE IF EXISTS monthly_reports;
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS accounts;
DROP TABLE IF EXISTS users;
```

---

## 4. Contrato da API REST (Endpoints)

| Método | Rota | Auth | Descrição | Status de Sucesso |
| :--- | :--- | :---: | :--- | :--- |
| `GET` | `/health` | Pública | Healthcheck da API + ping no Postgres | `200 OK` |
| `POST` | `/auth/register` | Pública | Cria novo usuário | `201 Created` |
| `POST` | `/auth/login` | Pública | Autentica e retorna `access_token` | `200 OK` |
| `POST` | `/api/v1/accounts` | JWT | Cria uma conta financeira | `201 Created` |
| `GET` | `/api/v1/accounts` | JWT | Lista contas do usuário | `200 OK` |
| `POST` | `/api/v1/transactions` | JWT | Registra receita/despesa (atualiza saldo ACID) | `201 Created` |
| `GET` | `/api/v1/transactions` | JWT | Lista transações paginadas (`Page[T]`) | `200 OK` |
| `POST` | `/api/v1/transfers` | JWT | Transfere saldo entre duas contas (`FOR UPDATE`) | `204 No Content` |
| `POST` | `/api/v1/reports/monthly` | JWT | Enfileira geração assíncrona no Worker Pool | `202 Accepted` |
| `GET` | `/api/v1/reports/monthly/{ym}` | JWT | Consulta relatório mensal consolidado | `200 OK` |
| `GET` | `/api/v1/admin/stats` | JWT + `admin` | Métricas globais do sistema (RBAC) | `200 OK` |

---

## 5. `Makefile` Profissional

```makefile
.PHONY: run build test test-race test-integration cover docker-up docker-down

run:
	go run ./cmd/api

build:
	CGO_ENABLED=0 go build -ldflags="-s -w" -o bin/api ./cmd/api

test:
	go test -count=1 ./...

test-race:
	go test -race -count=1 ./...

test-integration:
	go test -race -count=1 -tags=integration ./...

cover:
	go test -coverprofile=coverage.out ./...
	go tool cover -func=coverage.out

docker-up:
	docker compose up -d --build

docker-down:
	docker compose down
```

---

## 6. Roteiro de Execução em 6 Sprints (Para Não Travar)

1. **Sprint 1 — Base & Banco:** `go.mod`, `internal/config`, `docker-compose.yml` com PostgreSQL 16, migration `00001_init_schema.sql` e `internal/repository/postgres/pool.go` + rota `GET /health`.
2. **Sprint 2 — Auth & RBAC:** `internal/auth` (`bcrypt` + `JWT`), `POST /auth/register`, `POST /auth/login` e `AuthMiddleware`.
3. **Sprint 3 — Contas & Transações ACID:** `internal/domain`, `account_repo.go`, `transaction_repo.go`, `PgTxManager.WithTx` e rotas `/accounts`, `/transactions` e `/transfers` (com `SELECT ... FOR UPDATE`).
4. **Sprint 4 — Paginação & Worker Pool:** `GET /api/v1/transactions` com `Page[T]` e o `ReportWorker` processando `POST /api/v1/reports/monthly` em background (retornando `202 Accepted`).
5. **Sprint 5 — Testes & Qualidade:** *table-driven tests* nos services, `httptest` nos handlers, teste concorrente de transferência contra o Postgres e `go test -race -cover ./...`.
6. **Sprint 6 — Produção:** `Dockerfile` multi-stage, `log/slog` em JSON, *Graceful Shutdown* (incluindo drenar o `ReportWorker` antes de fechar o `pgxpool`!) e README de portfólio no GitHub.

---

## 7. Checklist Final de Engenharia (Critério de "Pronto")

* \[ \] Nenhum valor monetário usa `float32` ou `float64` (100% `int64` em centavos).
* \[ \] Todas as queries SQL são parametrizadas (`$1`, `$2`...) e nunca concatenadas.
* \[ \] Transferências usam transação ACID com `defer tx.Rollback(ctx)` e `SELECT ... FOR UPDATE`.
* \[ \] Erros do PostgreSQL (`*pgconn.PgError`) são traduzidos para erros de domínio antes do handler.
* \[ \] Logs usam `log/slog` seguindo o princípio *Handle Errors Once*.
* \[ \] `http.Server` possui `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout` e `IdleTimeout`.
* \[ \] `Graceful Shutdown` fecha o servidor HTTP, aguarda o Worker Pool e depois fecha o `pgxpool`.
* \[ \] `go test -race -count=1 ./...` passa 100% sem *data races*.
* \[ \] `Dockerfile` multi-stage gera imagem final < 25 MB rodando com usuário não-root.