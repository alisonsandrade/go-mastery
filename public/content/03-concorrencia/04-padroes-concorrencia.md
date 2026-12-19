# 3.4 Worker Pools, Fan-in e Fan-out (Deep Dive)

> "Concurrency is not parallelism; it's a way to structure your program." — Rob Pike\
> "Never start a goroutine without knowing how it will stop." — Dave Cheney

Conhecer a sintaxe de `goroutines`, `channels`, `select`, `sync` e `context` é como conhecer as peças de um motor. Agora vamos aprender a **montar motores reais de produção**.

Se você disparar 100.000 goroutines ao mesmo tempo para consultar um banco PostgreSQL ou uma API externa, você não vai ganhar performance — vai derrubar o banco por exaustão de conexões (`too many connections`) ou tomar *rate limit* (`HTTP 429`).

Para controlar a concorrência com elegância, backpressure, cancelamento limpo e zero vazamento de memória, a comunidade Go consolidou quatro padrões fundamentais:

1. **Worker Pool (Concorrência Limitada)**
2. **Fan-out / Fan-in (Distribuição e Agregação)**
3. **Pipelines (Fluxos de Transformação em Estágios)**
4. **Semáforo com Buffered Channel (Limite Leve sem Pool Fixo)**

---

## 1. Worker Pool: Concorrência Limitada e Resiliente

Um **Worker Pool** cria um número fixo de goroutines ($N$ workers) que consomem tarefas de um canal de entrada (`jobs`) e publicam resultados em um canal de saída (`results`).

```text
                        ┌─► Worker 1 ─┐
jobs (chan Job) ────────┼─► Worker 2 ─┼─► results (chan Result)
                        └─► Worker 3 ─┘
```

### Implementação Profissional (com `context` e `WaitGroup`)

Veja um exemplo realista de um processador paralelo de **transações financeiras** (ou envio de notificações / importação de extrato CSV):

```go
package main

import (
	"context"
	"fmt"
	"sync"
	"time"
)

type Job struct {
	ID            int
	AmountCentavos int64
}

type Result struct {
	JobID  int
	Status string
	Err    error
}

// processarJob simula I/O (ex: validar transação no banco ou gateway externo).
func processarJob(ctx context.Context, job Job) Result {
	select {
	case <-ctx.Done():
		return Result{JobID: job.ID, Err: ctx.Err()}
	case <-time.After(120 * time.Millisecond):
		return Result{
			JobID:  job.ID,
			Status: fmt.Sprintf("processado: R$ %.2f", float64(job.AmountCentavos)/100),
		}
	}
}

func runWorkerPool(ctx context.Context, numWorkers int, jobs <-chan Job) <-chan Result {
	results := make(chan Result)
	var wg sync.WaitGroup

	// 1. Sobe exatamente N workers
	for w := 1; w <= numWorkers; w++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()

			for {
				select {
				case <-ctx.Done():
					// Cancelamento imediato: nenhum worker fica travado!
					return
				case job, ok := <-jobs:
					if !ok {
						// Canal de jobs fechado e drenado -> encerra o worker
						return
					}
					res := processarJob(ctx, job)

					// Envio protegido por ctx.Done() para evitar goroutine leak!
					select {
					case <-ctx.Done():
						return
					case results <- res:
					}
				}
			}
		}(w)
	}

	// 2. Goroutine coordenadora: fecha 'results' SOMENTE quando todos os workers terminarem
	go func() {
		wg.Wait()
		close(results)
	}()

	return results
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	const totalJobs = 10
	jobs := make(chan Job, totalJobs)

	for i := 1; i <= totalJobs; i++ {
		jobs <- Job{ID: i, AmountCentavos: int64(i * 1500)}
	}
	close(jobs) // Produtor fecha o canal de entrada!

	inicio := time.Now()
	results := runWorkerPool(ctx, 3, jobs)

	for res := range results {
		if res.Err != nil {
			fmt.Printf("Job %d ERRO: %v\n", res.JobID, res.Err)
			continue
		}
		fmt.Printf("Job %d OK -> %s\n", res.JobID, res.Status)
	}

	fmt.Printf("Tempo total com 3 workers: %v\n", time.Since(inicio).Round(time.Millisecond))
}
```

### Por que esse código é nível produção?

1. **Backpressure natural:** apenas 3 jobs rodam ao mesmo tempo, protegendo seu banco de dados.
2. **Propriedade clara de fechamento:** o produtor fecha `jobs`; a goroutine coordenadora fecha `results` após `wg.Wait()`.
3. **Zero Goroutine Leaks:** tanto a leitura de `jobs` quanto o envio para `results` respeitam `<-ctx.Done()`.

---

## 2. Fan-out e Fan-in

* **Fan-out:** distribuir o trabalho de **um único canal de entrada** entre **múltiplas goroutines** para processar em paralelo.
* **Fan-in:** combinar os resultados de **múltiplos canais de entrada** em **um único canal de saída** (multiplexação).

```text
                ┌─► Worker A (outA) ─┐
in ─── Fan-out ─┼─► Worker B (outB) ─┼─ Fan-in ─► out
                └─► Worker C (outC) ─┘
```

### Implementação Idiomática de `fanIn`

```go
func fanIn[T any](ctx context.Context, channels ...<-chan T) <-chan T {
	var wg sync.WaitGroup
	out := make(chan T)

	output := func(c <-chan T) {
		defer wg.Done()
		for {
			select {
			case <-ctx.Done():
				return
			case v, ok := <-c:
				if !ok {
					return
				}
				select {
				case <-ctx.Done():
					return
				case out <- v:
				}
			}
		}
	}

	wg.Add(len(channels))
	for _, c := range channels {
		go output(c)
	}

	go func() {
		wg.Wait()
		close(out)
	}()

	return out
}
```

Notice como o uso de **Generics (`[T any]`)** torna o `fanIn` reutilizável para qualquer tipo de dado sem perder type-safety!

---

## 3. Pipelines em Go

Um **Pipeline** conecta vários estágios através de channels: a saída de uma função vira a entrada da próxima. Cada estágio pode rodar concorrentemente sem precisar carregar tudo na memória RAM de uma vez (*streaming*).

```go
// Estágio 1: gera valores
func gerar(ctx context.Context, nums ...int64) <-chan int64 {
	out := make(chan int64)
	go func() {
		defer close(out)
		for _, n := range nums {
			select {
			case <-ctx.Done():
				return
			case out <- n:
			}
		}
	}()
	return out
}

// Estágio 2: filtra apenas valores positivos (ex: receitas)
func filtrarPositivos(ctx context.Context, in <-chan int64) <-chan int64 {
	out := make(chan int64)
	go func() {
		defer close(out)
		for n := range in {
			if n <= 0 {
				continue
			}
			select {
			case <-ctx.Done():
				return
			case out <- n:
			}
		}
	}()
	return out
}

// Estágio 3: aplica taxa ou conversão
func aplicarBonus(ctx context.Context, in <-chan int64, bonus int64) <-chan int64 {
	out := make(chan int64)
	go func() {
		defer close(out)
		for n := range in {
			select {
			case <-ctx.Done():
				return
			case out <- n + bonus:
			}
		}
	}()
	return out
}
```

Compondo o pipeline:

```go
ctx, cancel := context.WithCancel(context.Background())
defer cancel()

stream := aplicarBonus(ctx, filtrarPositivos(ctx, gerar(ctx, 100, -50, 200, 0, 300)), 10)
for v := range stream {
	fmt.Println(v) // 110, 210, 310
}
```

---

## 4. O Padrão Semáforo (Limite Leve com Buffered Channel)

Quando você já tem um slice em memória e quer apenas limitar a concorrência máxima sem montar toda a estrutura de um Worker Pool fixo, um *buffered channel* de `struct{}` funciona como um **semáforo** perfeito:

```go
func processarComLimite(ctx context.Context, items []int64, maxConcurrency int) error {
	sem := make(chan struct{}, maxConcurrency)
	var wg sync.WaitGroup

	for _, item := range items {
		// Adquire uma "vaga" no semáforo (bloqueia se já houver maxConcurrency rodando)
		select {
		case <-ctx.Done():
			wg.Wait()
			return ctx.Err()
		case sem <- struct{}{}:
		}

		wg.Add(1)
		go func(v int64) {
			defer wg.Done()
			defer func() { <-sem }() // Libera a vaga ao terminar!

			// Trabalho concorrente aqui...
			time.Sleep(50 * time.Millisecond)
			fmt.Println("processado:", v)
		}(item)
	}

	wg.Wait()
	return nil
}
```

> **Alternativa ainda mais simples:** se você já estiver usando `golang.org/x/sync/errgroup`, basta chamar `g.SetLimit(maxConcurrency)`!

---

## 5. Exercício Prático (Desafio Final do Módulo 3)

Crie um programa `cmd/worker-financas/main.go` simulando o **gerador de relatórios mensais em background** que teremos no projeto final:

1. Crie um slice com 20 IDs de usuários (`user_1` até `user_20`).
2. Implemente um **Worker Pool com 4 workers** que processa os relatórios de cada usuário (simulando latência com `time.Sleep(100 * time.Millisecond)`).
3. Adicione suporte a cancelamento via `context.WithTimeout` (teste primeiro com `2 * time.Second` para ver todos concluírem, e depois com `250 * time.Millisecond` para ver o cancelamento limpo).
4. Execute com **`go run -race ./cmd/worker-financas`**.
5. Imprima ao final:
   * Quantos relatórios foram concluídos com sucesso.
   * Quantos foram cancelados/falharam.
   * `runtime.NumGoroutine()` para comprovar **zero vazamento de goroutines**.

### Perguntas para fixação (responda nas suas anotações!)

1. Por que em um Worker Pool a goroutine coordenadora deve aguardar `wg.Wait()` antes de chamar `close(results)`?
2. Qual é a diferença prática entre usar um **Worker Pool** fixo e um **Semáforo** com buffered channel?
3. Em um pipeline de múltiplos estágios, por que todo envio (`out <- v`) deve estar dentro de um `select` com `<-ctx.Done()`?