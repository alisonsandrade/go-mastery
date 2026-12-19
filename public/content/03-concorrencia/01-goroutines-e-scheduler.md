# 3.1 Goroutines e o Scheduler GMP (Deep Dive)

> "Concurrency is about dealing with lots of things at once. Parallelism is about doing lots of things at once." — Rob Pike\
> "Don't communicate by sharing memory; share memory by communicating." — Go Proverbs

Quando uma API em Java, Python ou Ruby tradicional precisa lidar com 50.000 conexões simultâneas, o sistema operacional sofre: cada *OS Thread* ocupa entre **1 MB e 8 MB** de memória apenas para sua *stack* fixa, e trocar o contexto entre threads (*context switch*) exige uma chamada cara ao kernel do SO (salvando dezenas de registradores e invalidando caches da CPU).

Em Go, você pode iniciar **100.000 goroutines** em um notebook comum sem suar. O segredo por trás disso não é "mágica" — é uma engenharia brilhante combinando **goroutines ultraleves em user space** com o **Scheduler GMP** embutido no runtime do Go.

Neste guia avançado vamos mergulhar em:

 1. A diferença real entre **Concorrência** e **Paralelismo**.
 2. **OS Threads vs Goroutines:** custo de memória, *stacks contíguas dinâmicas* e *context switch*.
 3. A anatomia interna de uma goroutine (`struct g`).
 4. Como o **Scheduler GMP** funciona por baixo dos panos (`G`, `M`, `P`, `GRQ`, `LRQ`, `runnext`).
 5. **Work Stealing** e balanceamento automático entre núcleos de CPU.
 6. Como o **Netpoller** (`epoll`/`kqueue`/`IOCP`) transforma I/O de rede em operações não-bloqueantes.
 7. O que acontece em **Syscalls Bloqueantes** (disco, CGO).
 8. **Preempção Cooperativa vs Assíncrona** (Go 1.14+, `SIGURG`).
 9. Observabilidade do Scheduler com `GODEBUG=schedtrace` e `runtime/trace`.
10. `runtime.GOMAXPROCS` em containers Docker / Kubernetes (*CPU throttling*).
11. **Goroutine Leaks** reais e como detectá-los com `goleak`.
12. Anatomia do lançamento de uma goroutine, closures e ciclo de vida.

---

## 1. Concorrência vs Paralelismo

Essas duas palavras são frequentemente usadas como sinônimos, mas em ciência da computação representam conceitos distintos:

* **Concorrência (estrutura / design):** é a capacidade de **compor** um programa em tarefas independentes que podem progredir de forma intercalada. Um programa concorrente pode rodar em **1 único núcleo de CPU**, alternando rapidamente entre tarefas enquanto uma espera por rede ou disco.
* **Paralelismo (execução física):** é a execução simultânea de múltiplas tarefas **no exato mesmo instante**, exigindo **múltiplos núcleos de CPU**.

Go foi desenhada para tornar fácil escrever programas **concorrentes**. Quando o hardware oferece múltiplos núcleos, o scheduler do Go automaticamente executa essas tarefas em **paralelo**.

```text
CONCORRÊNCIA (1 Core):
Core 0: [ Task A ][ Task B ][ Task A ][ Task C ][ Task B ]

PARALELISMO (2 Cores):
Core 0: [ Task A ][ Task A ][ Task A ]
Core 1: [ Task B ][ Task B ][ Task C ]
```

---

## 2. OS Threads vs Goroutines: Por que Go escala tanto?

| Característica | OS Thread (Kernel) | Goroutine (Go Runtime) |
| :--- | :--- | :--- |
| **Tamanho inicial da stack** | \~1 MB a 8 MB (fixa/reservada) | **2 KB** (dinâmica, cresce e encolhe sob demanda até 1 GB!) |
| **Quem gerencia?** | Kernel do Sistema Operacional | **Runtime do Go** (em *user space*) |
| **Custo de criação** | Alto (\~10–50 µs) | Baixíssimo (\~0.3–1 µs) |
| **Custo de *context switch*** | Alto (\~1–2 µs; salva todos os registradores + kernel/user mode) | Muito baixo (\~100–200 ns; salva apenas registradores essenciais: PC, SP, DX) |
| **Agendamento (Scheduling)** | Preemptivo pelo kernel | Cooperativo + Preempção assíncrona (\~10 ms) pelo runtime |
| **Quantidade viável por máquina** | Dezenas de milhares | **Centenas de milhares / milhões** |

### Como funcionam as *Stacks Contíguas Dinâmicas*?

Quando uma goroutine nasce, o runtime aloca apenas **2 KB** de stack.

1. No prólogo de quase toda função compilada pelo Go, há uma pequena checagem: *"a stack atual tem espaço suficiente para este frame?"*.
2. Se não tiver, o runtime aloca uma **nova stack com o dobro do tamanho** (2 KB → 4 KB → 8 KB → 16 KB...), **copia** os frames antigos para a nova região, ajusta os ponteiros internos da stack e continua a execução.
3. Quando a pilha volta a encolher significativamente durante o ciclo do Garbage Collector, o runtime reduz o tamanho da stack para devolver memória ao sistema.

---

## 3. Como Lançar uma Goroutine e Seu Ciclo de Vida

Basta prefixar qualquer chamada de função com a palavra-chave `go`:

```go
package main

import (
	"fmt"
	"time"
)

func processarRelatorio(id int) {
	fmt.Printf("Iniciando relatório #%d\n", id)
	time.Sleep(100 * time.Millisecond)
	fmt.Printf("Relatório #%d finalizado\n", id)
}

func main() {
	go processarRelatorio(1) // executa concorrentemente
	go processarRelatorio(2)

	// ATENÇÃO: A função main() TAMBÉM é uma goroutine (a 'main goroutine').
	// Se main() retornar, o processo inteiro é encerrado IMEDIATAMENTE,
	// matando todas as goroutines filhas sem esperar!
	time.Sleep(200 * time.Millisecond) // NÃO use Sleep em produção! Usaremos WaitGroup na Aula 3.3.
}
```

### Regra de Ouro sobre Closures e Parâmetros

Quando você lança uma função anônima como goroutine:

```go
func dispararJobs(ids []int) {
	for _, id := range ids {
		// Passar 'id' como argumento garante uma cópia imediata no momento do 'go'!
		go func(jobID int) {
			fmt.Println("processando job:", jobID)
		}(id)
	}
}
```

> **Nota histórica (Go 1.22+):** antes do Go 1.22, capturar `id` diretamente na closure sem passar por parâmetro fazia quase todas as goroutines imprimirem o **último valor do loop**, pois a variável era reutilizada em memória. A partir do Go 1.22, cada iteração do `for` possui sua própria variável — mesmo assim, passar argumentos explícitos continua sendo um ótimo hábito de clareza.

### Por que uma Goroutine não tem "ID" exposto?

Diferente de Java (`Thread.currentThread().getId()`), o Go **intencionalmente não expõe** o ID da goroutine na biblioteca padrão. O objetivo é impedir que desenvolvedores implementem *Thread-Local Storage (TLS)*, que dificulta o rastreio de estado em sistemas concorrentes. Em Go, contexto e metadados (request ID, trace ID, usuário autenticado) devem ser passados explicitamente via **`context.Context`**.

---

## 4. A Anatomia Interna: O Scheduler GMP

O runtime do Go implementa um escalonador **M:N**: ele multiplexa **$M$ goroutines** em **$N$ threads do sistema operacional**.

Toda a arquitetura gira em torno de três estruturas principais definidas em `runtime/runtime2.go`:

```text
          ┌──────────────────────────────────────────────┐
          │          Global Run Queue (GRQ)              │
          │        [G12] [G13] [G14] ...                 │
          └──────────────────────────────────────────────┘
                  │                             │
          ┌───────▼────────┐            ┌───────▼────────┐
          │ P0 (Processor) │            │ P1 (Processor) │
          │ runnext: [G5]  │            │ runnext: [G9]  │
          │ LRQ: [G1][G2]  │◄─ steals ──│ LRQ: [G6][G7]  │
          └───────┬────────┘            └───────┬────────┘
                  │                             │
          ┌───────▼────────┐            ┌───────▼────────┐
          │ M0 (OS Thread) │            │ M1 (OS Thread) │
          └───────┬────────┘            └───────┬────────┘
                  │                             │
             [ CPU Core 0 ]                [ CPU Core 1 ]
```

### **`G` — Goroutine**

Representa a unidade de trabalho. Guarda:

* Sua stack (`stack.lo`, `stack.hi`).
* O estado atual (`_Gidle`, `_Grunnable`, `_Grunning`, `_Gsyscall`, `_Gwaiting`, `_Gdead`).
* O registrador `PC` (Program Counter) e `SP` (Stack Pointer) para retomar a execução exatamente de onde parou.

### **`M` — Machine (OS Thread)**

Representa uma thread real gerenciada pelo kernel do sistema operacional.

* Uma `M` é criada pelo runtime sob demanda quando há trabalho paralelo ou quando outra `M` fica bloqueada em uma *syscall*.
* Por padrão, o limite máximo de `M`s é **10.000** (ajustável via `debug.SetMaxThreads`).

### **`P` — Processor (Contexto Lógico)**

É o "crachá" que autoriza uma `M` a executar código Go.

* A quantidade de `P`s ativos é determinada por **`GOMAXPROCS`** (por padrão, igual ao número de núcleos lógicos da CPU).
* Cada `P` possui:
  * Sua própria **Local Run Queue (`LRQ`)** com capacidade para até **256 goroutines** (sem necessidade de lock global!).
  * Um slot especial chamado **`runnext`**: quando uma goroutine `G1` cria uma nova goroutine `G2` com `go func()`, `G2` é colocada diretamente em `runnext` para rodar imediatamente no mesmo núcleo de CPU — maximizando a **localidade de cache L1/L2**!
  * Um cache local de alocação de memória (`mcache`) para que goroutines criem objetos pequenos sem disputar o lock do alocador global.

---

## 5. Como o Scheduler Escolhe a Próxima Goroutine

Sempre que uma `M` termina ou pausa a execução de uma `G`, o runtime executa `schedule()` seguindo uma ordem de prioridade bem definida:

1. **A cada 61 ticks**, checa primeiro a **Global Run Queue (GRQ)** — isso evita *starvation* (fome) de goroutines que ficaram presas na fila global quando os `P`s estão muito ocupados.
2. Verifica o slot **`runnext`** do `P` atual.
3. Verifica a **`LRQ` (Local Run Queue)** do `P` atual.
4. Verifica o **Netpoller** (alguma operação de rede pronta?).
5. Verifica novamente a **Global Run Queue (GRQ)**.
6. **Work Stealing:** tenta **roubar metade** das goroutines da `LRQ` de outro `P` escolhido aleatoriamente!
7. Se não encontrar nada em lugar nenhum, a thread `M` devolve o `P` para a lista de idle e vai dormir.

---

## 6. I/O de Rede vs *Syscalls* Bloqueantes

Essa é a parte que mais impressiona engenheiros que vêm de outros ecossistemas:

### Caso A: I/O de Rede (HTTP, PostgreSQL, Redis, gRPC)

Go integra diretamente com os mecanismos assíncronos do kernel (**Netpoller**):

* **Linux:** `epoll`
* **macOS / BSD:** `kqueue`
* **Windows:** `IOCP`

Quando uma goroutine `G1` faz `conn.Read()` e não há bytes disponíveis ainda:

1. O runtime **não bloqueia a OS Thread (`M`)**!
2. `G1` entra no estado `_Gwaiting` e é estacionada no **Netpoller**.
3. `M` + `P` ficam imediatamente livres para executar `G2`, `G3`, `G4`...
4. Assim que o pacote TCP chega na placa de rede, o Netpoller acorda `G1` e a coloca de volta em uma fila de execução (`_Grunnable`).

### Caso B: *Syscalls* Bloqueantes (CGO, leitura de disco local)

Sistemas operacionais tradicionais não expõem polling assíncrono uniforme para todo tipo de chamada de sistema (especialmente código C via CGO). Quando `G1` chama uma *syscall* bloqueante na thread `M1`:

1. O runtime executa `entersyscall()` e coloca `G1` em `_Gsyscall`.
2. O monitor em background (`sysmon`) detecta que `M1` está travada há mais de \~20µs–10ms.
3. **Handoff:** o runtime **desanexa o `P`** de `M1` e o entrega para uma nova thread `M2` (livre ou recém-criada).
4. O resto da aplicação continua rodando normalmente em `M2` + `P`!
5. Quando a *syscall* em `M1` finalmente termina (`exitsyscall`), `M1` tenta recuperar um `P`. Se todos os `P`s estiverem ocupados, ela coloca `G1` na **GRQ** e vai dormir no pool de threads.

---

## 7. Preempção: Cooperativa vs Assíncrona (Go 1.14+)

* **Antes do Go 1.14 (Cooperativa):** o runtime só conseguia trocar uma goroutine em pontos seguros (chamadas de função, operações em channels, alocação de memória). Um loop CPU-bound apertado sem chamadas de função (`for { x++ }`) podia **monopolizar um núcleo inteiro** e até travar o Garbage Collector!
* **A partir do Go 1.14 (Assíncrona):** o `sysmon` monitora goroutines rodando há mais de **10 ms**. Quando detecta um abuso, envia um sinal do sistema operacional (`SIGURG` no Linux/macOS) para a `M` correspondente. O signal handler interrompe a execução, salva o estado e devolve a `G` para a fila global, garantindo **justiça (fairness)** e baixa latência mesmo em código CPU-bound.

---

## 8. Observando o Scheduler na Prática

### 1. `GODEBUG=schedtrace`

Você pode pedir ao runtime do Go para imprimir um raio-X do scheduler diretamente no terminal a cada X milissegundos:

```bash
GODEBUG=schedtrace=1000 go run ./cmd/scheduler-demo
```

Exemplo de saída real:

```text
SCHED 1002ms: gomaxprocs=8 idleprocs=6 threads=12 spinningthreads=0 idlethreads=5 runqueue=0 [0 0 0 0 0 0 0 0]
```

* **`gomaxprocs=8`:** 8 `P`s ativos.
* **`idleprocs=6`:** 6 `P`s ociosos (apenas 2 trabalhando agora).
* **`threads=12`:** 12 `M`s criadas pelo runtime.
* **`spinningthreads=0`:** threads procurando trabalho ativamente (evita latência de acordar do kernel).
* **`runqueue=0`:** 0 goroutines na fila global (GRQ).
* **`[0 0 0 0 0 0 0 0]`:** tamanho da fila local (LRQ) de cada um dos 8 `P`s.

### 2. Execution Tracer (`go tool trace`)

Para visualizar graficamente cada goroutine, GC pause, syscall e troca de contexto em linha do tempo:

```go
f, _ := os.Create("trace.out")
trace.Start(f)
defer trace.Stop()
```

Depois, no terminal: `go tool trace trace.out`.

---

## 9. `GOMAXPROCS` em Containers Docker e Kubernetes

Em um servidor físico com 64 vCPUs, se você subir um pod Kubernetes com limite:

```yaml
resources:
  limits:
    cpu: "2"
```

Por padrão, `runtime.NumCPU()` (nas versões de Go mais antigas ou sem awareness completo de cgroup) pode ler os **64 cores do host** em vez dos **2 cores do container**!

* **Consequência:** o runtime cria **64 `P`s**, agenda 64 threads simultâneas, o kernel do Linux corta a execução por *CFS quota* e sua API sofre **CPU throttling severo** e picos de latência p99.
* **Solução em produção:**
  * Usar `GOMAXPROCS=2` na variável de ambiente do container; ou
  * Importar `_ "go.uber.org/automaxprocs"` no `cmd/api/main.go` (ele ajusta automaticamente `GOMAXPROCS` lendo a cota real do cgroup do Linux).

---

## 10. Goroutine Leaks: O Vazamento de Memória Silencioso

O Garbage Collector do Go **NÃO coleta goroutines bloqueadas**. Se uma goroutine estiver parada esperando um evento que nunca vai acontecer (um canal que ninguém escreve, um lock que nunca destrava, um `http.Get` sem timeout), ela — e tudo o que ela referencia na stack — fica presa na RAM para sempre.

### Exemplo clássico de Leak

```go
func buscarDados() <-chan string {
	ch := make(chan string) // unbuffered!
	go func() {
		resultado := "dados pesados"
		ch <- resultado // BLOQUEIA PARA SEMPRE se ninguém ler de 'ch'!
	}()
	return ch
}
```

### Regra de Ouro de Engenharia

> "Antes de escrever a palavra-chave `go`, responda exatamente: **quando** e **como** esta goroutine vai terminar?"

Em testes automatizados, times Go usam **`go.uber.org/goleak`** no `TestMain` para garantir que nenhum teste deixou goroutines vazadas para trás!

---

## 11. Exercício Prático (Desafio da Aula 3.1)

Crie um programa `cmd/scheduler-demo/main.go`:

1. Imprima `runtime.NumCPU()`, `runtime.GOMAXPROCS(0)` e `runtime.NumGoroutine()` logo no início do `main()`.
2. Lance **10.000 goroutines** onde cada uma dorme por `500ms` e executa uma pequena operação aritmética.
3. Imediatamente após o loop (enquanto estão dormindo), imprima:
   * `runtime.NumGoroutine()` (observe saltar para \~10.001).
   * A memória alocada no heap usando `var m runtime.MemStats; runtime.ReadMemStats(&m)` (`m.Alloc / 1024 / 1024` MB) — veja como 10.000 goroutines ocupam apenas alguns MB!
4. Aguarde `1 * time.Second` e imprima novamente `runtime.NumGoroutine()` para confirmar que voltou para `1`.
5. Rode no terminal com o raio-X do scheduler ativado:

   ```bash
   GODEBUG=schedtrace=200 go run ./cmd/scheduler-demo
   ```
6. Compare o comportamento rodando com `GOMAXPROCS=1` vs padrão.

### Perguntas para fixação (responda nas suas anotações!)

1. Qual é a função exata de cada componente no modelo **GMP** (`G`, `M` e `P`)?
2. Por que uma goroutine aguardando uma query PostgreSQL não bloqueia a thread do sistema operacional (`M`)?
3. Qual é a diferença entre o comportamento do scheduler no **I/O de rede** e em uma **syscall bloqueante** (ex: CGO)?
4. Para que serve o slot **`runnext`** dentro de cada `P`?
5. Por que `GOMAXPROCS` incorreto em Kubernetes causa *CPU throttling* e latência p99 alta?