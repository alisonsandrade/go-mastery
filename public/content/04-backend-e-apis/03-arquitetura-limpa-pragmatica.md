# 4.3 Arquitetura Limpa Pragmática (Deep Dive)

> "A little copying is better than a little dependency." — Rob Pike\
> "Clean Architecture is about boundaries and dependency direction, not about creating 47 folders for a CRUD."

Um erro muito comum de desenvolvedores que vêm de Java/Spring ou C#/.NET para Go é tentar importar padrões arquiteturais extremamente burocráticos: dezenas de camadas abstratas, *DI Containers* baseados em reflection, *mappers* automáticos e uma interface para cada struct mesmo quando só existe uma implementação.

Em Go, valorizamos a **Arquitetura Limpa Pragmática** (ou Hexagonal Enxuta): **poucas camadas, limites bem definidos, fluxo de dependências explícito e testabilidade máxima**.

Nesta aula avançada vamos dominar:

1. A **Regra de Ouro das Dependências** (Domain no centro, infraestrutura na borda).
2. As 3 camadas essenciais: **Handler (Transporte)**, **Service (Regras de Negócio)** e **Repository (Persistência)**.
3. **Injeção de Dependência Explícita (Wiring no `main.go`)** — por que Go não precisa de containers mágicos.
4. **Onde definir interfaces?** (O padrão *Accept Interfaces, Return Structs* aplicado na prática).
5. **DTOs vs Entidades de Domínio** (sem poluir o domínio com tags JSON ou SQL).
6. **Gerenciando Transações ACID entre múltiplos Repositórios** (padrão `TxManager` / `WithTx`) sem vazar `pgx.Tx` para o Service!
7. O padrão **Functional Options** para construtores configuráveis.

---

## 1. O Mapa da Arquitetura (Fluxo de Dependência)

Em uma API Go profissional, o fluxo de execução e o fluxo de importações seguem uma direção estrita e previsível:

```text
                    ┌─────────────────────────────────────────┐
  HTTP Request ───► │  internal/http (Handlers & Middlewares) │
                    └───────────────────┬─────────────────────┘
                                        │ chama interface / struct
                                        ▼
                    ┌─────────────────────────────────────────┐
                    │  internal/service (Casos de Uso)        │
                    │  * define as interfaces que precisa!    │
                    └───────┬───────────────────────┬─────────┘
                            │                       │
             usa entidades  │                       │ chama interface
                            ▼                       ▼
┌──────────────────────────────┐     ┌──────────────────────────────────┐
│ internal/domain              │     │ internal/repository/postgres     │
│ * Entidades puras            │     │ * Implementa as interfaces       │
│ * Regras invariantes         │     │ * SQL / pgx / sqlc               │
│ * Sentinel & Custom Errors   │     │ * Traduz erros do Postgres       │
└──────────────────────────────┘     └──────────────────────────────────┘
```

### Regras Inquebráveis de Importação

* **`internal/domain`** **NÃO importa** `net/http`, `pgx`, `database/sql` nem `internal/service`. Ele é Go puro!
* **`internal/service`** importa `domain` (e define interfaces pequenas para os repositórios). **NÃO importa** `net/http` nem `pgx`.
* **`internal/repository/postgres`** importa `domain` e `pgx`. Ele **não conhece** HTTP.
* **`internal/http`** importa `domain` e `service` (ou interfaces). Ele **não conhece** SQL nem `pgx`.
* **`cmd/api/main.go`** é o único lugar que **conhece todos os pacotes concretos** e faz o *wiring* (injeção de dependência).

---

## 2. Anatomia de Cada Camada na Prática

### Camada 1: `internal/domain` (O Coração do Sistema)

Guarda as entidades, regras puras de validação e os erros de domínio:

```go
package domain

import (
	"errors"
	"time"
)

var (
	ErrAccountNotFound   = errors.New("conta não encontrada")
	ErrInsufficientFunds = errors.New("saldo insuficiente")
	ErrInvalidAmount     = errors.New("valor deve ser maior que zero")
	ErrSameAccount       = errors.New("contas de origem e destino devem ser diferentes")
)

type Account struct {
	ID           string
	UserID       string
	Name         string
	BalanceCents int64
	CreatedAt    time.Time
}

func (a *Account) CanDebit(amountCents int64) bool {
	return amountCents > 0 && a.BalanceCents >= amountCents
}
```

### Camada 2: `internal/service` (Orquestração e Casos de Uso)

Observe que **as interfaces ficam aqui** (onde são consumidas), contendo apenas os métodos necessários:

```go
package service

import (
	"context"
	"fmt"

	"github.com/seu-usuario/financas-api/internal/domain"
)

// Interface pequena e pertencente ao consumidor (service)!
type AccountRepository interface {
	FindByID(ctx context.Context, id string) (*domain.Account, error)
	Transfer(ctx context.Context, fromID, toID string, amountCents int64) error
}

type TransferService struct {
	accounts AccountRepository
}

// Construtor explícito: retorna struct concreta, aceita interface!
func NewTransferService(accounts AccountRepository) *TransferService {
	return &TransferService{accounts: accounts}
}

func (s *TransferService) Execute(
	ctx context.Context,
	fromID, toID string,
	amountCents int64,
) error {
	if amountCents <= 0 {
		return domain.ErrInvalidAmount
	}
	if fromID == toID {
		return domain.ErrSameAccount
	}

	if err := s.accounts.Transfer(ctx, fromID, toID, amountCents); err != nil {
		return fmt.Errorf("transfer service (%s -> %s): %w", fromID, toID, err)
	}

	return nil
}
```

### Camada 3: `internal/http` (Transporte REST)

Converte HTTP/JSON ↔ chamadas do Service e mapeia erros de domínio para status HTTP:

```go
package httpapi

import (
	"net/http"

	"github.com/seu-usuario/financas-api/internal/service"
)

type TransferRequest struct {
	FromAccountID string `json:"from_account_id"`
	ToAccountID   string `json:"to_account_id"`
	AmountCents   int64  `json:"amount_cents"`
}

type TransferHandler struct {
	service *service.TransferService
}

func NewTransferHandler(s *service.TransferService) *TransferHandler {
	return &TransferHandler{service: s}
}

func (h *TransferHandler) HandleTransfer(w http.ResponseWriter, r *http.Request) {
	var req TransferRequest
	if err := readJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	err := h.service.Execute(r.Context(), req.FromAccountID, req.ToAccountID, req.AmountCents)
	if err != nil {
		HandleHTTPError(w, r, err) // centralizado e logado UMA única vez!
		return
	}

	w.WriteHeader(http.StatusNoContent)
}
```

---

## 3. Injeção de Dependência Explícita no `cmd/api/main.go`

Esqueça containers de DI complexos que resolvem dependências em tempo de execução usando reflection. Em Go, o *wiring* é **código comum, legível e verificado pelo compilador**:

```go
func main() {
	ctx := context.Background()

	// 1. Infraestrutura
	cfg := config.MustLoad()
	pool, err := postgres.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("falha ao conectar no postgres", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	// 2. Repositories
	accountRepo := postgres.NewAccountRepository(pool)

	// 3. Services
	transferSvc := service.NewTransferService(accountRepo)

	// 4. Handlers & Router
	transferHandler := httpapi.NewTransferHandler(transferSvc)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/transfers", transferHandler.HandleTransfer)

	// 5. Server + Graceful Shutdown...
}
```

Se você esquecer de injetar uma dependência ou mudar a assinatura de um método, **o código nem compila**. Zero surpresas em produção!

---

## 4. Gerenciando Transações ACID sem Vazar `pgx.Tx` (*Unit of Work* Pragmático)

Um dilema clássico em Arquitetura Limpa: *"Como meu `Service` pode executar `accountRepo.Debit()` e `transactionRepo.Create()` dentro da **mesma transação PostgreSQL**, sem o `Service` precisar importar `pgx`?"*

A solução mais elegante em Go é o padrão **`TxManager` (ou `WithTx`)** usando `context.Context`:

```go
// Definido no service (ou domain):
type TxManager interface {
	WithTx(ctx context.Context, fn func(ctx context.Context) error) error
}
```

No `internal/repository/postgres/tx.go`:

```go
type txKey struct{}

type PgTxManager struct {
	pool *pgxpool.Pool
}

func (m *PgTxManager) WithTx(ctx context.Context, fn func(ctx context.Context) error) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Injeta a transação ativa no context!
	txCtx := context.WithValue(ctx, txKey{}, tx)

	if err := fn(txCtx); err != nil {
		return err // o defer faz Rollback automático!
	}

	return tx.Commit(ctx)
}

// Helper usado pelos repositórios para pegar a tx ativa (ou o pool se não houver tx)
func connFromContext(ctx context.Context, pool *pgxpool.Pool) DBTX {
	if tx, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return tx
	}
	return pool
}
```

Agora, no `Service`, seu caso de uso fica **extremamente limpo e 100% agnóstico ao PostgreSQL**:

```go
err := s.txManager.WithTx(ctx, func(txCtx context.Context) error {
	if err := s.accounts.Debit(txCtx, fromID, amountCents); err != nil {
		return err
	}
	if err := s.accounts.Credit(txCtx, toID, amountCents); err != nil {
		return err
	}
	return s.transactions.Create(txCtx, txRecord)
})
```

---

## 5. O Padrão *Functional Options* (Construtores Configuráveis)

Quando um componente tem muitos parâmetros opcionais (ex: timeout, logger customizado, max retries), em vez de criar uma struct gigante de configuração, Go usa **Functional Options**:

```go
type ClientOption func(*Client)

func WithTimeout(d time.Duration) ClientOption {
	return func(c *Client) { c.timeout = d }
}

func WithRetries(n int) ClientOption {
	return func(c *Client) { c.retries = n }
}

func NewClient(baseURL string, opts ...ClientOption) *Client {
	c := &Client{
		baseURL: baseURL,
		timeout: 5 * time.Second, // default sensato!
		retries: 2,
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// Uso limpo:
client := NewClient("https://api.exemplo.com", WithTimeout(10*time.Second), WithRetries(3))
```

---

## 6. Exercício Prático (Desafio Final do Módulo 4)

Monte a estrutura de pastas completa de um mini-serviço `financas-arch`:

```text
financas-arch/
├── cmd/api/main.go
└── internal/
    ├── domain/account.go
    ├── service/transfer.go
    ├── repository/memory/account_repo.go
    └── httpapi/transfer_handler.go
```

1. Em `domain`, defina `Account` e os sentinel errors.
2. Em `service`, defina a interface `AccountRepository` e `TransferService`.
3. Em `repository/memory`, implemente o repositório em memória protegido por `sync.Mutex`.
4. Em `httpapi`, implemente `TransferHandler` com `POST /api/v1/transfers`.
5. No `cmd/api/main.go`, faça o *wiring* explícito de todas as camadas e teste com `curl`!

### Perguntas para fixação (responda nas suas anotações!)

1. Por que `internal/domain` nunca deve importar `net/http` ou `pgx`?
2. Qual é a vantagem de declarar a interface `AccountRepository` dentro do pacote `service` em vez de dentro de `repository/postgres`?
3. Como o padrão `TxManager.WithTx(ctx, fn)` permite transações ACID entre múltiplos repositórios sem vazar `pgx.Tx` para o `service`?