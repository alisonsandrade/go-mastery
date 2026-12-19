# 5.1 Testes Unitários, Integração e Race Detector (Deep Dive)

> "Testing shows the presence, not the absence of bugs." — Edsger W. Dijkstra\
> "The Go testing package is intentionally minimal — compose tests like you compose production code."

No ecossistema Go, você **não precisa** de Jest, Mocha, JUnit ou Pytest. A própria biblioteca padrão traz o pacote **`testing`**, **`net/http/httptest`**, cobertura de código integrada (`-cover`), **benchmarks** (`testing.B`), **fuzzing** (`testing.F`) e o lendário **Race Detector** (`-race`).

Nesta aula avançada vamos dominar:

1. Convenções nativas (`*_test.go`, `package foo` vs `package foo_test`, `t.Helper()`, `t.Cleanup()`).
2. **Table-Driven Tests** com `t.Run` e `t.Parallel()` (o padrão ouro do Go).
3. **Mocks / Stubs idiomáticos com interfaces** (sem frameworks mágicos!).
4. **Testando Handlers HTTP** com `net/http/httptest` (`NewRequest` + `NewRecorder`).
5. **Testes de Integração Reais** com PostgreSQL usando **Testcontainers-Go**.
6. **Race Detector (`go test -race`)**, cobertura e **Benchmarks**.

---

## 1. Convenções Nativas de Testes em Go

1. **Arquivos de teste** ficam **na mesma pasta** do código testado e terminam com **`_test.go`** (o compilador ignora esses arquivos ao gerar o binário de produção!).
2. **Funções de teste** começam com `Test` e recebem `(t *testing.T)`.
3. **Caixa-branca vs Caixa-preta:**
   * `package service` (caixa-branca): acessa funções e structs privadas do pacote.
   * `package service_test` (caixa-preta): **testa apenas a API pública exportada**, exatamente como um consumidor real faria! (Excelente para validar seu design e evitar dependências circulares).

### `t.Helper()` e `t.Cleanup()`

* **`t.Helper()`:** em funções auxiliares de asserção, faz com que a linha de erro apontada no terminal seja a do **teste chamador**, não a do helper.
* **`t.Cleanup(fn)`:** garante a limpeza de recursos (bancos temporários, arquivos, servidores) ao final do teste, funcionando mesmo após subtestes.

---

## 2. *Table-Driven Tests* (O Padrão Ouro do Go)

Em vez de escrever 8 funções `TestTransferirValorNegativo`, `TestTransferirMesmaConta`, etc., agrupamos todos os cenários em um slice de structs anônimas e executamos cada caso como um subteste com **`t.Run`**:

```go
package domain_test

import (
	"testing"

	"github.com/seu-usuario/financas-api/internal/domain"
)

func TestAccount_CanDebit(t *testing.T) {
	t.Parallel() // permite rodar em paralelo com outros testes!

	tests := []struct {
		name         string
		balanceCents int64
		debitCents   int64
		want         bool
	}{
		{
			name:         "saldo suficiente",
			balanceCents: 10000,
			debitCents:   4000,
			want:         true,
		},
		{
			name:         "saldo exato",
			balanceCents: 5000,
			debitCents:   5000,
			want:         true,
		},
		{
			name:         "saldo insuficiente",
			balanceCents: 1000,
			debitCents:   5000,
			want:         false,
		},
		{
			name:         "valor de débito zero",
			balanceCents: 1000,
			debitCents:   0,
			want:         false,
		},
		{
			name:         "valor de débito negativo",
			balanceCents: 1000,
			debitCents:   -100,
			want:         false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			acc := domain.Account{BalanceCents: tc.balanceCents}

			got := acc.CanDebit(tc.debitCents)
			if got != tc.want {
				t.Fatalf("CanDebit(%d) com saldo %d = %v; esperado %v",
					tc.debitCents, tc.balanceCents, got, tc.want)
			}
		})
	}
}
```

### Rodando um único subteste no terminal

```bash
go test -v -run TestAccount_CanDebit/saldo_insuficiente ./internal/domain
```

---

## 3. Mocks Idiomáticos com Interfaces (Sem Frameworks Pesados)

Como no Go as interfaces pertencem ao consumidor (`service`) e são pequenas, criar um **stub/mock manual** leva 15 linhas, é 100% *type-safe* e super rápido de manter:

```go
package service_test

import (
	"context"
	"errors"
	"testing"

	"github.com/seu-usuario/financas-api/internal/domain"
	"github.com/seu-usuario/financas-api/internal/service"
)

type accountRepoStub struct {
	transferFn func(ctx context.Context, fromID, toID string, amountCents int64) error
}

func (s *accountRepoStub) FindByID(ctx context.Context, id string) (*domain.Account, error) {
	return nil, nil
}

func (s *accountRepoStub) Transfer(ctx context.Context, fromID, toID string, amountCents int64) error {
	if s.transferFn != nil {
		return s.transferFn(ctx, fromID, toID, amountCents)
	}
	return nil
}

func TestTransferService_Execute(t *testing.T) {
	t.Run("rejeita valor negativo sem chamar o repositório", func(t *testing.T) {
		called := false
		repo := &accountRepoStub{
			transferFn: func(ctx context.Context, fromID, toID string, amountCents int64) error {
				called = true
				return nil
			},
		}

		svc := service.NewTransferService(repo)
		err := svc.Execute(context.Background(), "a1", "a2", -500)

		if !errors.Is(err, domain.ErrInvalidAmount) {
			t.Fatalf("erro esperado ErrInvalidAmount, obtido: %v", err)
		}
		if called {
			t.Fatal("repositório não deveria ter sido chamado")
		}
	})

	t.Run("propaga erro de saldo insuficiente preservando errors.Is", func(t *testing.T) {
		repo := &accountRepoStub{
			transferFn: func(ctx context.Context, fromID, toID string, amountCents int64) error {
				return domain.ErrInsufficientFunds
			},
		}

		svc := service.NewTransferService(repo)
		err := svc.Execute(context.Background(), "a1", "a2", 99999)

		if !errors.Is(err, domain.ErrInsufficientFunds) {
			t.Fatalf("erro esperado ErrInsufficientFunds, obtido: %v", err)
		}
	})
}
```

---

## 4. Testando Handlers HTTP com `net/http/httptest`

Você não precisa subir uma porta TCP real para testar seus handlers, middlewares, status codes e headers JSON:

```go
func TestTransferHandler_BadJSON(t *testing.T) {
	repo := &accountRepoStub{}
	svc := service.NewTransferService(repo)
	handler := httpapi.NewTransferHandler(svc)

	body := strings.NewReader(`{"from_account_id": "a1", "campo_invalido": 123}`)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/transfers", body)
	req.Header.Set("Content-Type", "application/json")

	rec := httptest.NewRecorder()
	handler.HandleTransfer(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status esperado 400, obtido: %d (body: %s)", rec.Code, rec.Body.String())
	}
}
```

---

## 5. Testes de Integração Reais com PostgreSQL (Testcontainers)

Mocks provam que sua lógica de negócio funciona — mas **não provam** que sua query SQL está certa, nem que sua constraint `CHECK (balance_cents >= 0)` existe, nem que o `SELECT ... FOR UPDATE` evita *double-spending*.

Para isso, usamos **build tags** (`//go:build integration`) para separar testes unitários rápidos dos testes de integração que sobem um container PostgreSQL real via **Testcontainers-Go**:

```go
//go:build integration

package postgres_test

import (
	"context"
	"testing"
	"time"

	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func setupPostgres(t *testing.T) string {
	t.Helper()
	ctx := context.Background()

	pgContainer, err := postgres.Run(ctx,
		"postgres:16-alpine",
		postgres.WithDatabase("financas_test"),
		postgres.WithUsername("postgres"),
		postgres.WithPassword("postgres"),
	)
	if err != nil {
		t.Fatalf("falha ao subir container postgres: %v", err)
	}

	t.Cleanup(func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = pgContainer.Terminate(shutdownCtx)
	})

	connStr, err := pgContainer.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatalf("falha ao obter connection string: %v", err)
	}
	return connStr
}
```

No dia a dia:

* `go test -race ./...` → roda apenas unitários (em milissegundos!).
* `go test -race -tags=integration ./...` → roda também os testes de integração com Postgres real!

---

## 6. Comandos Essenciais de Qualidade e Cobertura

```bash
# 1. Roda todos os testes com Race Detector ativado (OBRIGATÓRIO no CI!)
go test -race -count=1 ./...

# 2. Gera relatório de cobertura de código
go test -coverprofile=coverage.out ./...
go tool cover -func=coverage.out

# 3. Abre mapa visual HTML no navegador mostrando linhas testadas (verde) e não testadas (vermelho)
go tool cover -html=coverage.out

# 4. Executa Benchmarks (alocações de memória por operação!)
go test -bench=. -benchmem ./...
```

---

## 7. Exercício Prático (Desafio da Aula 5.1)

No seu projeto `financas-arch` (da Aula 4.3):

1. Crie `internal/service/transfer_test.go` (em `package service_test`) com **table-driven tests** cobrindo:
   * Transferência válida (`nil`).
   * Valor zero ou negativo (`ErrInvalidAmount`).
   * Origem igual ao destino (`ErrSameAccount`).
   * Saldo insuficiente vindo do stub (`ErrInsufficientFunds`).
2. Crie `internal/httpapi/transfer_handler_test.go` usando **`httptest.NewRequest`** e **`httptest.NewRecorder`** validando `204 No Content` e `400 Bad Request`.
3. Rode `go test -race -cover ./...` e confira a cobertura gerada!

### Perguntas para fixação (responda nas suas anotações!)

1. Qual é a vantagem de escrever testes em `package service_test` em vez de `package service`?
2. Por que `go test -race` deve rodar sempre com `-count=1` no CI?
3. Para que serve `t.Helper()` em funções auxiliares de teste?