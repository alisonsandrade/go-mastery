# 4.2 PostgreSQL, `pgx`, Transações ACID e `sqlc` (Deep Dive)

> "Show me your flowchart and conceal your tables, and I shall continue to be mystified. Show me your tables, and I won't usually need your flowchart; it'll be obvious." — Fred Brooks

No ecossistema Go, existe uma preferência fortíssima da comunidade por **SQL explícito** em vez de ORMs pesados (como Hibernate/Sequelize). O motivo é simples: em sistemas backend de alta performance e consistência (como um **sistema de finanças pessoais**), você precisa saber exatamente **qual query** está indo para o banco, **quantas viagens de rede** estão acontecendo e **como as transações e locks** se comportam sob concorrência.

Nesta aula avançada vamos dominar:

1. **`database/sql` vs `pgx/v5`:** por que o mercado Go escolhe `pgxpool` para PostgreSQL.
2. **Pool de Conexões em Produção:** `MaxConns`, `MinConns`, `MaxConnLifetime`, `MaxConnIdleTime` e `HealthCheckPeriod`.
3. **Queries Parametrizadas** (SQL Injection zero) e `pgx.ErrNoRows`.
4. **Transações ACID em Go:** o padrão ouro `defer tx.Rollback(ctx)` e `SELECT ... FOR UPDATE` para proteger saldos financeiros contra *double-spending*.
5. **Tratamento de Erros do PostgreSQL (`*pgconn.PgError`):** mapeando códigos como `23505` (unique violation) para erros de domínio.
6. **SQL-first com `sqlc` vs ORMs (GORM):** gerando código Go 100% *type-safe* a partir de arquivos `.sql`.
7. **Migrations Versionadas** (`goose` / `golang-migrate`).

---

## 1. `database/sql` vs `pgx/v5`

O Go possui o pacote nativo `database/sql`, que define uma interface genérica para qualquer banco relacional (PostgreSQL, MySQL, SQLite). Porém, por ser genérico, ele não expõe recursos nativos incríveis do PostgreSQL (protocolo binário rápido, arrays nativos, `COPY`, `LISTEN/NOTIFY`, tipos `jsonb` e `uuid` diretos).

O **`github.com/jackc/pgx/v5`** é o driver padrão de mercado para PostgreSQL em Go e pode ser usado de duas formas:

* **Modo compatível com `database/sql`:** quando você precisa de portabilidade máxima.
* **Modo nativo (`pgxpool.Pool`):** **recomendado para produção** — mais rápido, menos alocações e suporte total a `context.Context`.

```bash
go get github.com/jackc/pgx/v5
```

---

## 2. Configurando o Connection Pool (`pgxpool`) para Produção

Abrir uma nova conexão TCP + handshake TLS + autenticação no PostgreSQL para cada requisição HTTP é lentíssimo (20ms–100ms). Por isso usamos um **pool de conexões** reutilizáveis, seguro para concorrência (uma única instância `*pgxpool.Pool` compartilhada por toda a API!).

```go
package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func NewPool(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}

	// Ajustes de produção (evitam exaustão de conexões no Postgres!)
	cfg.MaxConns = 25                      // máx. de conexões simultâneas neste pod/instância
	cfg.MinConns = 5                       // mantém conexões quentes prontas para uso
	cfg.MaxConnLifetime = 1 * time.Hour    // recicla conexões antigas (bom para proxies/PgBouncer)
	cfg.MaxConnIdleTime = 30 * time.Minute // fecha conexões ociosas
	cfg.HealthCheckPeriod = 1 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("criar pgxpool: %w", err)
	}

	// Sempre valide a conexão no boot com timeout curto!
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgresql: %w", err)
	}

	return pool, nil
}
```

### Regra de Ouro do Pool

* **Nunca** crie um `pgxpool.Pool` dentro de um handler HTTP! Crie **uma única vez** no `cmd/api/main.go`, injete nos repositórios e chame `defer pool.Close()` no shutdown gracioso.
* `cfg.MaxConns` deve levar em conta quantas réplicas da sua API rodam ao mesmo tempo: `MaxConns × NumRéplicas < max_connections_do_postgres`.

---

## 3. Queries Parametrizadas e Leitura de Resultados

**Nunca** concatene strings (`fmt.Sprintf("SELECT ... WHERE id = '%s'", id)`) — isso abre brecha crítica para **SQL Injection**. No PostgreSQL, use placeholders posicionais `$1`, `$2`, `$3`:

```go
type Account struct {
	ID           string
	Name         string
	BalanceCents int64
	CreatedAt    time.Time
}

func (r *AccountRepo) FindByID(ctx context.Context, id string) (*Account, error) {
	const query = `
		SELECT id, name, balance_cents, created_at
		FROM accounts
		WHERE id = $1
	`

	var acc Account
	err := r.pool.QueryRow(ctx, query, id).Scan(
		&acc.ID,
		&acc.Name,
		&acc.BalanceCents,
		&acc.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrContaNaoEncontrada
		}
		return nil, fmt.Errorf("buscar conta %s: %w", id, err)
	}

	return &acc, nil
}
```

### Listando Múltiplas Linhas (`Query`)

Sempre chame **`defer rows.Close()`** imediatamente após checar `err != nil`, e sempre verifique **`rows.Err()`** ao final do loop (para capturar erros que aconteceram no meio do streaming de dados!):

```go
func (r *AccountRepo) ListByUser(ctx context.Context, userID string) ([]Account, error) {
	const query = `
		SELECT id, name, balance_cents, created_at
		FROM accounts
		WHERE user_id = $1
		ORDER BY created_at DESC
	`

	rows, err := r.pool.Query(ctx, query, userID)
	if err != nil {
		return nil, fmt.Errorf("listar contas: %w", err)
	}
	defer rows.Close() // OBRIGATÓRIO para devolver a conexão ao pool!

	accounts := make([]Account, 0) // nunca nil (evita 'null' no JSON)
	for rows.Next() {
		var acc Account
		if err := rows.Scan(&acc.ID, &acc.Name, &acc.BalanceCents, &acc.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan conta: %w", err)
		}
		accounts = append(accounts, acc)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("erro durante iteração de contas: %w", err)
	}

	return accounts, nil
}
```

---

## 4. Transações ACID e Proteção de Saldo (`FOR UPDATE`)

Em um sistema financeiro, **transferir dinheiro entre duas contas** exige duas operações atômicas:

1. Debitar `amount_cents` da conta de origem.
2. Creditar `amount_cents` na conta de destino.
3. Registrar o lançamento na tabela `transactions`.

Se o servidor cair ou ocorrer um erro após o passo 1, o dinheiro **não pode simplesmente evaporar**. Além disso, se duas requisições simultâneas tentarem sacar o mesmo saldo ao mesmo tempo (*race condition* de banco), precisamos travar a linha da conta com **`SELECT ... FOR UPDATE`**.

### O Padrão Ouro de Transação em Go

```go
func (r *AccountRepo) Transfer(
	ctx context.Context,
	fromID, toID string,
	amountCents int64,
) error {
	if amountCents <= 0 {
		return domain.ErrValorInvalido
	}
	if fromID == toID {
		return domain.ErrTransferenciaMesma
	}

	// 1. Inicia a transação
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("iniciar transação: %w", err)
	}
	// 2. Padrão de segurança: Rollback automático se a função sair antes do Commit!
	//    Se Commit() já tiver acontecido, Rollback() é um no-op seguro (retorna ErrTxClosed).
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	// 3. Bloqueia a linha da conta de origem para evitar double-spending!
	//    (Dica sênior: se bloquear 2 contas, ordene os IDs antes para evitar deadlock!)
	var saldoOrigem int64
	err = tx.QueryRow(ctx,
		`SELECT balance_cents FROM accounts WHERE id = $1 FOR UPDATE`,
		fromID,
	).Scan(&saldoOrigem)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrContaNaoEncontrada
		}
		return fmt.Errorf("lock conta origem: %w", err)
	}

	if saldoOrigem < amountCents {
		return domain.ErrSaldoInsuficiente
	}

	// 4. Debita da origem
	if _, err := tx.Exec(ctx,
		`UPDATE accounts SET balance_cents = balance_cents - $1 WHERE id = $2`,
		amountCents, fromID,
	); err != nil {
		return fmt.Errorf("debitar origem: %w", err)
	}

	// 5. Credita no destino
	tag, err := tx.Exec(ctx,
		`UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2`,
		amountCents, toID,
	)
	if err != nil {
		return fmt.Errorf("creditar destino: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return domain.ErrContaNaoEncontrada
	}

	// 6. Confirma tudo atomicamente!
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transferência: %w", err)
	}

	return nil
}
```

---

## 5. Traduzindo Erros Nativos do PostgreSQL (`*pgconn.PgError`)

Em vez de checar `strings.Contains(err.Error(), "duplicate key")`, use **`errors.As`** com `*pgconn.PgError` e os códigos oficiais SQLSTATE:

```go
var pgErr *pgconn.PgError
if errors.As(err, &pgErr) {
	switch pgErr.Code {
	case "23505": // unique_violation (ex: e-mail já cadastrado)
		return domain.ErrEmailJaCadastrado
	case "23503": // foreign_key_violation (ex: categoria inexistente)
		return domain.ErrReferenciaInvalida
	case "23514": // check_violation (ex: constraint amount_cents > 0)
		return domain.ErrValorInvalido
	}
}
```

---

## 6. `sqlc` vs ORMs (GORM)

| Abordagem | Prós | Contras | Veredito do Mercado Go |
| :--- | :--- | :--- | :--- |
| **SQL puro (`pgx`)** | Controle total, zero dependências mágicas. | Muito boilerplate repetitivo de `Scan(...)`. | Ótimo para projetos pequenos ou queries ultra-dinâmicas. |
| **ORM (GORM)** | Velocidade inicial em CRUDs simples. | Queries N+1 escondidas, bugs sutis em joins/preload, reflection pesada. | Usado em alguns times, mas frequentemente evitado em APIs críticas. |
| **`sqlc`** | Você escreve **SQL puro** e o `sqlc` **gera código Go 100% type-safe** em tempo de build! Zero reflection, erros SQL pegos antes de rodar! | Exige rodar `sqlc generate` ao mudar queries. | **Padrão ouro atual no mercado Go!** |

### Exemplo real de `sqlc`

Você escreve apenas `queries/accounts.sql`:

```sql
-- name: GetAccountByID :one
SELECT id, name, balance_cents, created_at
FROM accounts
WHERE id = $1 LIMIT 1;

-- name: UpdateAccountBalance :exec
UPDATE accounts
SET balance_cents = balance_cents + $2
WHERE id = $1;
```

Ao rodar `sqlc generate`, ele gera automaticamente structs e métodos Go fortemente tipados usando `pgx/v5`!

---

## 7. Migrations Versionadas

Nunca altere tabelas manualmente em produção. Use arquivos SQL numerados e versionados no Git (com **`goose`** ou **`golang-migrate`**):

```text
migrations/
├── 00001_create_users.sql
├── 00002_create_accounts.sql
└── 00003_create_transactions.sql
```

```sql
-- +goose Up
CREATE TABLE accounts (
    id            UUID PRIMARY KEY,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    balance_cents BIGINT NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- +goose Down
DROP TABLE accounts;
```

Repare no `BIGINT` (`int64` em Go) para `balance_cents` e na constraint `CHECK (balance_cents >= 0)` protegendo a integridade financeira no próprio banco!

---

## 8. Exercício Prático (Desafio da Aula 4.2)

1. Suba um PostgreSQL local via Docker:

   ```bash
   docker run --name go-financas-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=financas -p 5432:5432 -d postgres:16-alpine
   ```
2. Crie a tabela `accounts` com `id`, `name` e `balance_cents BIGINT NOT NULL CHECK (balance_cents >= 0)`.
3. Crie um programa `cmd/pg-demo/main.go` usando `pgxpool`:
   * Insira duas contas (`"Conta Corrente"` com `100000` centavos e `"Poupança"` com `0`).
   * Implemente a função `Transfer` com `defer tx.Rollback(ctx)` e `SELECT ... FOR UPDATE`.
   * Dispare **10 goroutines simultâneas** tentando transferir `20000` centavos cada da Conta Corrente para a Poupança (total tentado: `200000`, mas só há `100000`!).
   * Confirme que **exatamente 5 transferências** tiveram sucesso, **5 retornaram `ErrSaldoInsuficiente`** e o saldo final nunca ficou negativo!

### Perguntas para fixação (responda nas suas anotações!)

1. Por que **sempre** devemos chamar `defer rows.Close()` e checar `rows.Err()` em consultas `pool.Query`?
2. Por que `defer tx.Rollback(ctx)` logo após `pool.Begin(ctx)` é seguro mesmo quando `tx.Commit(ctx)` é chamado com sucesso?
3. Qual bug financeiro grave o `SELECT ... FOR UPDATE` evita em transferências simultâneas?
4. Por que o código `23505` em `*pgconn.PgError` deve ser traduzido para um erro de domínio antes de chegar ao handler HTTP?