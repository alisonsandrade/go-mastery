# 3.3 Pacotes `sync` e `context` (Deep Dive)

> "Channels orchestrate; mutexes serialize." — Go Wiki\
> "The first parameter of a function that performs I/O should be `ctx context.Context`." — Convenção Go

Na Aula 3.2 aprendemos a orquestrar fluxos de dados usando **channels** e **`select`**. Mas nem todo problema de concorrência fica mais simples com channels. Quando você precisa apenas:

* Proteger um contador, um cache em memória ou uma struct compartilhada (**estado**);
* Esperar N goroutines terminarem;
* Garantir que uma inicialização aconteça exatamente uma vez;
* Propagar **cancelamento, timeout e metadados** por toda a árvore de chamadas de uma requisição HTTP;

As ferramentas certas são os pacotes **`sync`**, **`sync/atomic`**, **`golang.org/x/sync/errgroup`** e **`context`**.

Nesta aula avançada vamos dominar:

1. **`sync.WaitGroup`** (e as 3 regras fatais de uso).
2. **`sync.Mutex` vs `sync.RWMutex`:** contenção, granularidade de locks e por que **nunca copiar um Mutex**.
3. **`sync.Once` e `sync.OnceValue` (Go 1.21+):** inicialização *lazy* thread-safe.
4. **`sync/atomic`:** operações *lock-free* para alta performance.
5. **`errgroup.Group`:** o padrão ouro para rodar múltiplas goroutines que retornam erro.
6. **`context.Context` em detalhes:** árvore de cancelamento, `WithCancel`, `WithTimeout`, `WithDeadline`, `WithValue` (e como **não** abusar dele).
7. **Propagação de cancelamento ponta a ponta** (HTTP Handler → Service → PostgreSQL).
8. O **Race Detector (`go test -race`)** e como pensar em *data races*.

---

## 1. `sync.WaitGroup`: Esperando um Grupo de Goroutines

Um `WaitGroup` mantém um contador interno *thread-safe*:

* `wg.Add(delta)`: incrementa o contador.
* `wg.Done()`: decrementa o contador em 1 (equivalente a `wg.Add(-1)`).
* `wg.Wait()`: bloqueia até que o contador chegue a `0`.

```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	var wg sync.WaitGroup

	for i := range 5 {
		wg.Add(1) // REGRA 1: SEMPRE chame Add ANTES de lançar a goroutine!
		go func(id int) {
			defer wg.Done() // REGRA 2: SEMPRE use defer para garantir Done mesmo em return/panic!
			fmt.Printf("Worker %d concluído\n", id)
		}(i)
	}

	wg.Wait() // bloqueia até os 5 chamarem Done()
	fmt.Println("Todos finalizados!")
}
```

### As 3 Regras Fatais do `WaitGroup`

1. **Nunca chame `wg.Add(1)` dentro da goroutine filha:** o `wg.Wait()` pode executar *antes* da goroutine começar a rodar, vendo o contador ainda em `0` e retornando cedo demais!
2. **Nunca passe `sync.WaitGroup` por valor para uma função:** sempre passe **`*sync.WaitGroup`**. Passar por valor copia o contador interno e a goroutine vai decrementar a cópia, causando **deadlock** no `Wait()`.
3. **Não reutilize um `WaitGroup` antes do `Wait()` anterior retornar.**

---

## 2. `sync.Mutex` e `sync.RWMutex`: Serializando Acesso ao Estado

Quando duas ou mais goroutines acessam a mesma variável na memória e **pelo menos uma delas escreve**, ocorre uma **Data Race** (comportamento indefinido e corrupção silenciosa de dados).

```go
type Contador struct {
	mu    sync.Mutex // privado e NÃO embutido!
	valor int64
}

func (c *Contador) Incrementar() {
	c.mu.Lock()
	defer c.mu.Unlock() // garante destravar mesmo em caso de panic
	c.valor++
}

func (c *Contador) Valor() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.valor
}
```

### Boas práticas de Engenharia com `Mutex`

* **Seção crítica mínima:** segure o lock apenas pelo menor tempo possível (idealmente só para ler/escrever a memória). **Nunca** faça chamadas HTTP, queries SQL ou `time.Sleep` segurando um `Mutex`!
* **Nunca copie uma struct que contém um `Mutex`:** isso é detectado pelo `go vet`. Sempre use *pointer receivers* `(c *Contador)`.
* **Mutexes em Go NÃO são reentrantes:** se uma função segurando `mu.Lock()` chamar outra função que também tenta `mu.Lock()`, a goroutine entra em **deadlock consigo mesma**.

### `sync.RWMutex` (Leitura Paralela, Escrita Exclusiva)

Ideal para caches em memória com **muitas leituras e poucas escritas** (ex: 95% reads, 5% writes):

* `RLock()` / `RUnlock()`: múltiplas goroutines podem **ler ao mesmo tempo**.
* `Lock()` / `Unlock()`: bloqueia tanto novos leitores quanto outros escritores até a escrita terminar.

```go
type Cache struct {
	mu    sync.RWMutex
	itens map[string]int64
}

func (c *Cache) Get(chave string) (int64, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	v, ok := c.itens[chave]
	return v, ok
}

func (c *Cache) Set(chave string, valor int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.itens[chave] = valor
}
```

---

## 3. `sync.Once` e `sync.OnceValue` (Go 1.21+)

Garante que uma função seja executada **exatamente uma vez** durante toda a vida do processo, mesmo que 1.000 goroutines chamem simultaneamente:

```go
var (
	once     sync.Once
	instance *Config
)

func GetConfig() *Config {
	once.Do(func() {
		instance = carregarConfigDoAmbiente()
	})
	return instance
}
```

A partir do Go 1.21, ficou ainda mais elegante com `sync.OnceValue`:

```go
var GetConfig = sync.OnceValue(func() *Config {
	return carregarConfigDoAmbiente()
})
```

---

## 4. `sync/atomic`: Performance *Lock-Free*

Para contadores simples, flags booleanas ou métricas, `sync/atomic` usa instruções atômicas diretas da CPU (muito mais rápidas que um `Mutex`):

```go
var totalRequests atomic.Int64 // Go 1.19+ (tipos seguros!)

// Em qualquer goroutine:
totalRequests.Add(1)
atual := totalRequests.Load()
```

---

## 5. `errgroup.Group`: Concorrência com Tratamento de Erros

No dia a dia de APIs reais, `sync.WaitGroup` tem uma limitação chata: ele **não captura erros** retornados pelas goroutines nem cancela as demais se uma falhar.

O pacote oficial `golang.org/x/sync/errgroup` resolve isso de forma brilhante:

```go
import "golang.org/x/sync/errgroup"

func carregarDashboard(ctx context.Context, userID string) (*Dashboard, error) {
	g, ctx := errgroup.WithContext(ctx)

	var (
		saldo   int64
		gastos  []Transacao
		alertas []Alerta
	)

	// Roda as 3 queries no banco em PARALELO!
	g.Go(func() error {
		var err error
		saldo, err = repo.BuscarSaldo(ctx, userID)
		return err
	})

	g.Go(func() error {
		var err error
		gastos, err = repo.ListarGastos(ctx, userID)
		return err
	})

	g.Go(func() error {
		var err error
		alertas, err = repo.ListarAlertas(ctx, userID)
		return err
	})

	// Se QUALQUER uma falhar, o 'ctx' derivado é cancelado automaticamente
	// e g.Wait() retorna o primeiro erro encontrado!
	if err := g.Wait(); err != nil {
		return nil, fmt.Errorf("carregar dashboard: %w", err)
	}

	return &Dashboard{Saldo: saldo, Gastos: gastos, Alertas: alertas}, nil
}
```

> **Dica de ouro:** `g.SetLimit(5)` (disponível em versões recentes do `errgroup`) limita quantas goroutines podem rodar simultaneamente — um *worker pool* instantâneo em 1 linha!

---

## 6. `context.Context`: O Sistema Nervoso de APIs Go

O pacote `context` resolve três problemas críticos em sistemas distribuídos:

1. **Cancelamento:** se o cliente HTTP fechar a aba ou cancelar a requisição, abortar imediatamente as queries SQL e chamadas externas.
2. **Timeouts / Deadlines:** garantir que nenhuma operação fique pendurada eternamente consumindo conexões.
3. **Metadados de escopo de requisição:** `request_id`, `trace_id`, usuário autenticado.

### A Árvore de Contextos

Contextos são **imutáveis** e formam uma árvore. Quando um contexto pai é cancelado, **todos os contextos filhos** são cancelados em cascata — mas cancelar um filho **nunca** afeta o pai.

```text
context.Background()
    └── httpRequest.Context() (cancelado se o cliente desconectar)
            ├── context.WithTimeout(ctx, 2*time.Second) -> Query Postgres
            └── context.WithTimeout(ctx, 500*time.Millisecond) -> Chamada API externa
```

### As 5 funções essenciais de `context`:

* **`context.Background()`:** raiz usada em `main()`, testes ou workers em background.
* **`context.TODO()`:** placeholder temporário quando você ainda não decidiu qual contexto passar.
* **`context.WithCancel(parent)`:** retorna um `ctx` e uma função `cancel()`.
* **`context.WithTimeout(parent, duration)`:** cancela automaticamente após a duração.
* **`context.WithDeadline(parent, time)`:** cancela em um instante exato do relógio.

```go
ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
defer cancel() // SEMPRE chame defer cancel() para liberar recursos do timer imediatamente!

user, err := repo.FindByID(ctx, id)
if err != nil {
	if errors.Is(err, context.DeadlineExceeded) {
		// timeout!
	}
	return err
}
```

### Regras de Ouro para `context.Context`

1. **Sempre** como o **primeiro parâmetro** da função: `func DoWork(ctx context.Context, ...)`.
2. **Nunca** armazene um `context.Context` dentro de uma `struct`.
3. **Nunca** passe `nil` como contexto — se não tiver um, passe `context.TODO()`.
4. **Cuidado com `context.WithValue`:** use **apenas** para dados de rastreamento/identidade da requisição (ex: `userID`, `requestID`). **Nunca** passe dependências (conexão de banco, logger, regras de negócio) pelo contexto! E sempre use um **tipo privado não-exportado** como chave para evitar colisões entre pacotes:

   ```go
   type ctxKey struct{}
   var userIDKey = ctxKey{}
   
   ctx = context.WithValue(ctx, userIDKey, "usr_123")
   ```

---

## 7. O Race Detector (`go test -race` / `go run -race`)

O Go inclui um detector dinâmico de *data races* excepcional (baseado no *ThreadSanitizer*). Em desenvolvimento e no CI/CD, rode seus testes **sempre** com `-race`:

```bash
go test -race ./...
go run -race ./cmd/meu-app
```

Se duas goroutines tocarem na mesma região de memória sem sincronização adequada, ele imprime exatamente a linha e as duas *stack traces* envolvidas no conflito!

---

## 8. Exercício Prático (Desafio da Aula 3.3)

Crie um programa `cmd/sync-context/main.go`:

1. Implemente uma struct `Cofre` com `mu sync.RWMutex` e `saldo int64`, expondo os métodos `Depositar(valor int64)` e `Saldo() int64`.
2. Lance **100 goroutines** usando `sync.WaitGroup`, cada uma depositando `10` centavos `100` vezes (saldo final esperado: `100000` centavos).
3. Rode com **`go run -race ./cmd/sync-context`** e confirme zero data races.
4. Depois, comente temporariamente `c.mu.Lock()` e `c.mu.Unlock()` e rode novamente com **`-race`** para ver o Race Detector pegando o bug na hora!
5. Implemente uma função `buscarComTimeout(ctx context.Context, duracao time.Duration) error` que respeita `ctx.Done()` usando `select` e teste com `context.WithTimeout` de `100ms` contra uma tarefa de `300ms`.

### Perguntas para fixação (responda nas suas anotações!)

1. Por que `wg.Add(1)` deve ser chamado sempre **antes** de `go func()`?
2. Qual é a diferença entre `sync.Mutex` e `sync.RWMutex` em um cenário de cache?
3. Por que devemos sempre chamar `defer cancel()` após `context.WithTimeout`?
4. Por que chaves de `context.WithValue` devem usar um tipo privado (`type ctxKey struct{}`) em vez de `string`?