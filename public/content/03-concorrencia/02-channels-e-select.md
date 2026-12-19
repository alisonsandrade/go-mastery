# 3.2 Channels, Select e Prevenção de Deadlocks/Leaks (Deep Dive)

> "Do not communicate by sharing memory; instead, share memory by communicating." — Rob Pike (Go Proverbs)\
> "Channels orchestrate; mutexes serialize." — Go Wiki

Se as **goroutines** são o motor do Go, os **channels** são a transmissão que coordena o movimento entre elas de forma segura. Um channel é uma fila tipada e *thread-safe* que permite não apenas enviar dados entre goroutines, mas também **sincronizar o momento exato em que duas goroutines se encontram**.

Neste guia avançado vamos abrir o capô do runtime (`runtime/chan.go`) e dominar:

1. A anatomia interna de um channel (`struct hchan`).
2. **Unbuffered vs Buffered Channels** (semântica de *rendezvous* vs fila assíncrona).
3. A **Tabela da Verdade definitiva** dos channels (abertos, fechados e `nil`).
4. **Directional Channels** (`chan<-` e `<-chan`) para segurança em tempo de compilação.
5. **Regras de propriedade (*Ownership*)**: quem deve fechar um canal e como nunca tomar `panic`.
6. O comando **`select`**: multiplexação, `default` não-bloqueante, desativação dinâmica de cases com `nil channels`.
7. **Timeouts e `time.After`:** o vazamento de memória silencioso e o fix do Go 1.23+.
8. **Deadlocks** (e como o runtime detecta alguns — e **não** detecta outros).
9. Padrões reais para eliminar **Goroutine Leaks** em APIs e workers.

---

## 1. Como um Channel Funciona por Baixo dos Panos (`struct hchan`)

Um channel em Go **não é mágica sem lock**. Por baixo dos panos (em `runtime/chan.go`), `make(chan T, size)` aloca no **Heap** uma struct chamada `hchan` e retorna um ponteiro para ela:

```text
hchan (resumo simplificado do runtime):
┌──────────────────────────────────────────────────────────┐
│ qcount   uint           (quantos itens estão no buffer)  │
│ dataqsiz uint           (tamanho máximo do ring buffer)  │
│ buf      unsafe.Pointer (array circular alocado)         │
│ elemsize uint16         (tamanho de T em bytes)          │
│ closed   uint32         (0 = aberto, 1 = fechado)        │
│ sendx    uint           (índice de escrita no buffer)    │
│ recvx    uint           (índice de leitura no buffer)    │
│ recvq    waitq          (fila de goroutines esperando ler)│
│ sendq    waitq          (fila de goroutines esperando enviar)│
│ lock     mutex          (mutex interno protegendo o hchan!)│
└──────────────────────────────────────────────────────────┘
```

### 3 consequências diretas de conhecer o `hchan`:

1. **Channels são passados por referência (cópia do ponteiro para `hchan`).** Você **nunca** precisa passar `*chan T` para uma função!
2. **Um channel possui um `mutex` interno.** Ele é seguro para concorrência por design, mas sob altíssima contenção (milhões de ops/seg em um único canal), um `sync.Mutex` ou `atomic` pode ser mais rápido.
3. **Cópia direta de stack para stack (Otimização do Runtime):** quando uma goroutine `G1` envia um valor diretamente para uma goroutine `G2` que já está esperando em `recvq` (canal unbuffered ou buffer vazio), o runtime copia o dado **diretamente da stack de `G1` para a stack de `G2`**, sem sequer passar pelo buffer!

---

## 2. Unbuffered vs Buffered Channels

### Unbuffered Channel (`make(chan T)`) — *Rendezvous / Sincronização*

Não possui buffer (`dataqsiz == 0`).

* **Envio (`ch <- v`) bloqueia** até que outra goroutine esteja pronta para receber (`<-ch`).
* **Recebimento (`<-ch`) bloqueia** até que outra goroutine esteja pronta para enviar (`ch <- v`).
* Garante uma propriedade de **happens-before** fortíssima: quando `<-ch` retorna na goroutine B, ela tem certeza absoluta de que o envio já aconteceu na goroutine A.

```go
done := make(chan struct{}) // struct{} ocupa ZERO bytes na memória!

go func() {
	processarAlgo()
	done <- struct{}{} // sinaliza término
}()

<-done // bloqueia até o sinal chegar
```

> **Dica sênior:** para canais usados apenas como sinalização (sem transportar dados), use sempre **`chan struct{}`** em vez de `chan bool` ou `chan int`. O tipo `struct{}` tem tamanho `0` bytes (`unsafe.Sizeof(struct{}{}) == 0`).

### Buffered Channel (`make(chan T, N)`) — *Fila Assíncrona com Backpressure*

Possui um *ring buffer* de capacidade `N`.

* **Envio (`ch <- v`) NÃO bloqueia** enquanto `len(ch) < cap(ch)`. Quando o buffer enche, o envio bloqueia até alguém ler (*backpressure* natural!).
* **Recebimento (`<-ch`) NÃO bloqueia** enquanto `len(ch) > 0`. Quando o buffer esvazia, o recebimento bloqueia até alguém enviar.

```go
jobs := make(chan int, 10)
jobs <- 1 // não bloqueia!
jobs <- 2 // não bloqueia!
fmt.Println(len(jobs), cap(jobs)) // 2, 10
```

> **Regra de ouro sobre buffer:** nunca chute um buffer gigante (`make(chan T, 100000)`) para "esconder" um deadlock. Buffers grandes apenas mascaram problemas de consumo lento e aumentam o uso de RAM. Comece sempre com **unbuffered** ou um buffer pequeno e justificado (ex: número de workers).

---

## 3. A Tabela da Verdade dos Channels (Decore Isso!)

Quase todo bug grave com channels acontece por não lembrar exatamente o que acontece em cada estado:

| Operação | Channel `nil` | Channel Aberto | Channel Fechado |
| :--- | :--- | :--- | :--- |
| **`close(ch)`** | **`panic`** | Fecha o canal | **`panic`** (close of closed channel) |
| **`ch <- v` (enviar)** | **Bloqueia para sempre** | Bloqueia até haver espaço/leitor | **`panic`** (send on closed channel) |
| **`v := <-ch` (ler)** | **Bloqueia para sempre** | Bloqueia até haver dado | **Retorna `zero value` imediatamente** (nunca bloqueia!) |
| **`v, ok := <-ch`** | **Bloqueia para sempre** | `v, true` | `zero, false` (após drenar o buffer) |

### O Idioma `for v := range ch`

Ao usar `range` em um canal, o loop lê valores continuamente até que o canal seja **fechado** (`close(ch)`) e todo o buffer seja drenado:

```go
func consumidor(ch <-chan int) {
	for v := range ch {
		fmt.Println("recebido:", v)
	}
	fmt.Println("canal fechado e drenado!")
}
```

Se ninguém nunca fechar `ch`, `for v := range ch` **bloqueia para sempre** (goroutine leak!).

---

## 4. Directional Channels (Contratos de Tipo)

Em assinaturas de funções, sempre restrinja a direção do canal para deixar explícito quem produz e quem consome:

```go
// Apenas ENVIA para o canal (send-only)
func produtor(out chan<- int) {
	defer close(out)
	for i := range 5 {
		out <- i
	}
}

// Apenas LÊ do canal (receive-only)
func consumidor(in <-chan int) {
	for v := range in {
		fmt.Println(v)
	}
}
```

Se o consumidor tentar chamar `close(in)` ou `in <- 1`, o compilador **barra imediatamente**. Isso transforma uma regra de arquitetura em garantia estática de compilação!

---

## 5. Regras de Propriedade (*Channel Ownership*)

Para nunca sofrer com `panic: send on closed channel` ou `panic: close of closed channel`, siga o axioma de ouro da concorrência em Go:

1. **Apenas quem ENVIA (o produtor) deve fechar o canal.** Nunca o consumidor!
2. **Apenas um único dono** fecha o canal.
3. **Quando há múltiplos produtores** escrevendo no mesmo canal, **nenhum deles** fecha diretamente: uma goroutine coordenadora espera todos com `sync.WaitGroup` e fecha o canal após `wg.Wait()`.
4. Se um canal nunca for usado com `range` nem depender de sinal de término por fechamento, **você não precisa fechá-lo!** O Garbage Collector coleta channels abertos sem referências automaticamente (diferente de arquivos ou conexões TCP).

---

## 6. `select`: Multiplexação de Concorrência

O `select` é como um `switch`, mas cada `case` é uma operação de comunicação (envio ou recebimento) em um channel:

```go
select {
case msg := <-ch1:
	fmt.Println("veio de ch1:", msg)
case msg := <-ch2:
	fmt.Println("veio de ch2:", msg)
case ch3 <- 42:
	fmt.Println("enviado 42 para ch3")
}
```

### Regras de funcionamento do `select`:

1. **Bloqueia** até que pelo menos um dos `cases` esteja pronto (a menos que exista um `default`).
2. **Escolha pseudo-aleatória justa:** se mais de um `case` estiver pronto ao mesmo tempo, o runtime escolhe **aleatoriamente** um deles — evitando *starvation* (um canal rápido sufocar um canal mais lento).
3. **`select` com `default` (Operação Não-Bloqueante):**

   ```go
   select {
   case ch <- evento:
   	// enviado com sucesso
   default:
   	// buffer cheio! descarta ou contabiliza métrica sem travar o handler HTTP
   }
   ```
4. **`select {}` vazio:** bloqueia a goroutine atual para sempre (com 0% de uso de CPU).

### O Truque Profissional: Desativando Cases com `nil` Channel

Lembra da Tabela da Verdade? Um channel `nil` em um `select` **nunca fica pronto** — o que significa que o `select` simplesmente **ignora aquele `case`**!

Esse padrão é excelente para fazer *merge* de dois canais fechando corretamente quando ambos terminam:

```go
func merge(a, b <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for a != nil || b != nil {
			select {
			case v, ok := <-a:
				if !ok {
					a = nil // desativa este case!
					continue
				}
				out <- v
			case v, ok := <-b:
				if !ok {
					b = nil // desativa este case!
					continue
				}
				out <- v
			}
		}
	}()
	return out
}
```

---

## 7. Timeouts e o Leak Clássico de `time.After`

Em produção, **toda** operação de espera em canal deve ter um mecanismo de timeout ou cancelamento (`context.Done()`):

```go
select {
case res := <-resultadoCh:
	return res, nil
case <-ctx.Done():
	return "", ctx.Err()
case <-time.After(2 * time.Second):
	return "", errors.New("timeout excedido")
}
```

### A Armadilha do `time.After` dentro de Loops

* **Antes do Go 1.23:** cada chamada a `time.After(5 * time.Minute)` dentro de um `for { select { ... } }` alocava um `time.Timer` que **não podia ser coletado pelo GC** até os 5 minutos expirarem! Em um loop de 100.000 msgs/seg, isso explodia a memória RAM da API.
* **No Go 1.23+:** o runtime passou a coletar timers sem referência automaticamente, mitigando o vazamento.
* **Boa prática universal (funciona em todas as versões):** fora de loops curtos, prefira reutilizar `time.NewTimer` com `defer timer.Stop()` ou usar `context.WithTimeout`.

---

## 8. Deadlocks e Goroutine Leaks

### Quando o runtime detecta Deadlock?

Se **TODAS** as goroutines do programa estiverem bloqueadas simultaneamente, o runtime encerra com:

```text
fatal error: all goroutines are asleep - deadlock!
```

**Atenção:** se você tiver uma API HTTP com um servidor `http.ListenAndServe` rodando em uma goroutine e duas goroutines filhas entrarem em deadlock mútuo, o runtime **NÃO** vai detectar — porque o servidor ainda está vivo!

### O Padrão `done` para Matar Goroutines Filhas (Zero Leaks!)

Sempre passe um canal de cancelamento (ou `context.Context`) para goroutines produtoras:

```go
func geradorSeguro(ctx context.Context) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for i := 0; ; i++ {
			select {
			case <-ctx.Done():
				return // garante encerramento limpo!
			case out <- i:
			}
		}
	}()
	return out
}
```

---

## 9. Exercício Prático (Desafio da Aula 3.2)

Crie um programa `cmd/channels-deep/main.go`:

1. Implemente a função `merge(a, b <-chan int) <-chan int` usando o truque de `nil` channel visto na seção 6.
2. Crie dois produtores (`produtorA` e `produtorB`) que:
   * Recebem `ctx context.Context` e retornam `<-chan int`.
   * Fecham o próprio canal com `defer close(out)`.
   * Respeitam `<-ctx.Done()` dentro de um `select` para nunca vazar goroutines.
3. No `main()`, crie um contexto com timeout de `150ms` (`context.WithTimeout`), faça `merge` dos dois produtores e consuma com `for v := range merged`.
4. Ao final, imprima quantos valores foram recebidos e `runtime.NumGoroutine()` para comprovar que nenhuma goroutine vazou.

### Perguntas para fixação (responda nas suas anotações!)

1. O que acontece ao **ler**, **escrever** e **fechar** um channel que vale `nil`?
2. Por que enviar um dado em um channel **fechado** causa `panic`, mas ler de um channel fechado não?
3. Por que o padrão `a = nil` dentro de um `select` evita *busy loop* quando um canal é fechado?
4. Por que um consumidor nunca deve chamar `close(ch)`?