# 4.1 `net/http`, Middlewares e JSON (Deep Dive)

> "The standard library is one of Go's greatest strengths." — Comunidade Go\
> "Don't reach for a web framework until you know what `net/http` already gives you."

Diferente de Node.js (onde você precisa de Express/Fastify), Python (Django/FastAPI) ou Java (Spring Boot), o **Go já traz um servidor HTTP de nível produção direto na biblioteca padrão (`net/http`)**.

E, com o **Go 1.22+**, o roteador nativo (`http.ServeMux`) ganhou suporte a **métodos HTTP** (`GET`, `POST`, `PUT`, `DELETE`) e **path parameters** (`{id}`), eliminando o principal motivo pelo qual muita gente instalava frameworks externos.

Nesta aula avançada vamos dominar:

1. A arquitetura de **`http.Handler`**, **`http.HandlerFunc`** e **`http.ServeMux`** (Go 1.22+).
2. **Timeouts obrigatórios do `http.Server`** (por que `http.ListenAndServe` direto é perigoso em produção!).
3. **Middlewares idiomáticos** e composição em cadeia (Logging, Recovery, Auth, CORS, Request ID).
4. **Encoding / Decoding seguro de JSON:** `json.NewDecoder` vs `json.Unmarshal`, `DisallowUnknownFields`, limite de tamanho do body (`http.MaxBytesReader`).
5. **Struct tags** avançadas (`omitempty`, `-`, `string`) e o truque de ponteiros para `PATCH`.
6. **Validação de payloads** e respostas padronizadas (`writeJSON` / `readJSON`).
7. **Graceful Shutdown** (desligamento gracioso sem derrubar requisições em andamento).

---

## 1. A Arquitetura do `net/http`

Tudo no servidor HTTP do Go gira em torno de **uma única interface**:

```go
type Handler interface {
	ServeHTTP(ResponseWriter, *Request)
}
```

Qualquer struct que implemente `ServeHTTP` é um handler HTTP. Para evitar criar uma struct para cada rota, a biblioteca padrão oferece o tipo adaptador **`http.HandlerFunc`**:

```go
type HandlerFunc func(ResponseWriter, *Request)

func (f HandlerFunc) ServeHTTP(w ResponseWriter, r *Request) {
	f(w, r)
}
```

Essa simplicidade é genial: **rotas, handlers, middlewares e o próprio servidor inteiro (`ServeMux`) satisfazem a mesma interface `http.Handler`**, tornando tudo perfeitamente componível.

### Cada Requisição em sua Própria Goroutine

Quando um cliente conecta no seu servidor HTTP em Go, o `net/http` **automaticamente lança uma goroutine dedicada** para atender aquela requisição.

* Por isso, você nunca precisa de "async/await" em handlers Go.
* E por isso, **qualquer estado compartilhado entre handlers** (caches, contadores, structs globais) precisa ser *thread-safe* (`sync.Mutex`, `atomic` ou banco de dados).

---

## 2. O Novo Roteador Nativo (`http.ServeMux` no Go 1.22+)

Antes do Go 1.22, `http.ServeMux` não diferenciava `GET /users` de `POST /users` nem extraía `{id}` da URL. Agora, tudo isso é nativo:

```go
package main

import (
	"fmt"
	"net/http"
)

func main() {
	mux := http.NewServeMux()

	// Método + rota exata ({$} garante match exato em "/")
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "API de Finanças v1")
	})

	// Rotas REST com método e path parameter
	mux.HandleFunc("GET /api/v1/transactions", listarTransacoes)
	mux.HandleFunc("POST /api/v1/transactions", criarTransacao)
	mux.HandleFunc("GET /api/v1/transactions/{id}", buscarTransacao)
	mux.HandleFunc("DELETE /api/v1/transactions/{id}", deletarTransacao)

	// Wildcard (captura tudo após /static/)
	mux.HandleFunc("GET /static/{path...}", func(w http.ResponseWriter, r *http.Request) {
		path := r.PathValue("path")
		fmt.Fprintf(w, "arquivo solicitado: %s\n", path)
	})
}

func buscarTransacao(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id") // extrai {id} nativamente!
	if id == "" {
		http.Error(w, "id obrigatório", http.StatusBadRequest)
		return
	}
	fmt.Fprintf(w, "transação: %s\n", id)
}
```

### Query Parameters

```go
func listarTransacoes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page := q.Get("page")         // "" se não existir
	categoria := q.Get("category")
	_ = page
	_ = categoria
}
```

---

## 3. Configuração de Produção do `http.Server` (Nunca use o padrão!)

Um erro muito comum em tutoriais é fazer:

```go
// PERIGOSO EM PRODUÇÃO! Sem timeouts!
http.ListenAndServe(":8080", mux)
```

O servidor padrão do Go **não tem timeout de leitura nem de escrita**. Um cliente malicioso (ataque *Slowloris*) pode abrir 10.000 conexões lentas e esgotar sua memória e *file descriptors*.

### Configuração Segura de Produção

```go
srv := &http.Server{
	Addr:              ":8080",
	Handler:           handlerComMiddlewares,
	ReadHeaderTimeout: 5 * time.Second,  // protege contra Slowloris
	ReadTimeout:       10 * time.Second, // tempo máximo para ler headers + body
	WriteTimeout:      15 * time.Second, // tempo máximo para escrever resposta
	IdleTimeout:       60 * time.Second, // keep-alive ocioso
	MaxHeaderBytes:    1 << 20,          // limite de 1 MB para headers
}
```

---

## 4. Middlewares Idiomáticos em Go

Um **middleware** é simplesmente uma função que recebe um `http.Handler` e retorna um novo `http.Handler` embrulhando o original:

```go
type Middleware func(http.Handler) http.Handler
```

### 1. Middleware de Request ID (Rastreabilidade)

```go
type ctxKey string
const requestIDKey ctxKey = "request_id"

func RequestIDMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqID := r.Header.Get("X-Request-ID")
		if reqID == "" {
			reqID = fmt.Sprintf("req_%d", time.Now().UnixNano())
		}
		w.Header().Set("X-Request-ID", reqID)
		ctx := context.WithValue(r.Context(), requestIDKey, reqID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
```

### 2. Middleware de Logging Estruturado (com captura de Status Code)

O `http.ResponseWriter` padrão não expõe o status HTTP que o handler gravou. O padrão Go é embrulhá-lo em uma pequena struct:

```go
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (rec *statusRecorder) WriteHeader(code int) {
	rec.status = code
	rec.ResponseWriter.WriteHeader(code)
}

func LoggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{
			ResponseWriter: w,
			status:         http.StatusOK, // default se WriteHeader não for chamado
		}

		next.ServeHTTP(rec, r)

		slog.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	})
}
```

### 3. Encadeando Middlewares de Forma Limpa

Em vez de aninhar `A(B(C(mux)))`, crie um helper `Chain`:

```go
func Chain(h http.Handler, middlewares ...Middleware) http.Handler {
	for i := len(middlewares) - 1; i >= 0; i-- {
		h = middlewares[i](h)
	}
	return h
}

// A ordem de execução é exatamente de cima para baixo!
handler := Chain(
	mux,
	RecoverMiddleware,
	RequestIDMiddleware,
	LoggingMiddleware,
)
```

---

## 5. JSON Profissional em APIs REST (`readJSON` e `writeJSON`)

### Struct Tags Essenciais

```go
type CreateTransactionInput struct {
	Description string `json:"description"`
	AmountCents int64  `json:"amount_cents"`
	Category    string `json:"category,omitempty"` // omite se for ""
	InternalRef string `json:"-"`                  // NUNCA serializa/deserializa
}
```

### Atualização Parcial (`PATCH`) com Ponteiros

Como distinguir no JSON se o cliente **não enviou** `"description"` ou se ele enviou `"description": ""` para limpar o campo? Use ponteiros na struct de input:

```go
type UpdateTransactionInput struct {
	Description *string `json:"description"` // nil = não enviado; "" = enviado vazio
	AmountCents *int64  `json:"amount_cents"`
}
```

### Helper Seguro `writeJSON`

```go
func writeJSON(w http.ResponseWriter, status int, data any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(data)
}
```

### Helper Seguro `readJSON` (Blindado contra Payloads Gigantes e Campos Inválidos)

```go
func readJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	// 1. Limita o body a 1 MB (protege contra DoS de memória!)
	const maxBytes = 1 << 20
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)

	dec := json.NewDecoder(r.Body)
	// 2. Rejeita campos desconhecidos enviados pelo cliente
	dec.DisallowUnknownFields()

	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("json inválido: %w", err)
	}

	// 3. Garante que não há "lixo" extra após o primeiro objeto JSON
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return errors.New("body deve conter apenas um objeto JSON")
	}

	return nil
}
```

> **Sempre lembre:** o servidor HTTP do Go fecha `r.Body` automaticamente após o handler retornar, mas em **clientes HTTP (`http.Get`)**, você é **obrigado** a chamar `defer resp.Body.Close()`.

---

## 6. Graceful Shutdown (Zero Downtime no Deploy)

Quando o Kubernetes ou o Docker envia um `SIGTERM` para atualizar sua API, matar o processo na hora corta requisições no meio (transações bancárias pela metade!). Com **Graceful Shutdown**:

```go
func main() {
	srv := &http.Server{
		Addr:         ":8080",
		Handler:      handler,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 15 * time.Second,
	}

	// Escuta sinais de encerramento do SO (Ctrl+C ou SIGTERM do Docker/K8s)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		slog.Info("servidor HTTP iniciado", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("falha no servidor HTTP", "err", err)
			os.Exit(1)
		}
	}()

	// Bloqueia até receber Ctrl+C ou SIGTERM
	<-ctx.Done()
	slog.Info("sinal recebido, iniciando graceful shutdown...")

	// Dá até 10 segundos para as requisições em andamento finalizarem
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("shutdown forçado", "err", err)
		return
	}

	slog.Info("servidor encerrado com segurança")
}
```

---

## 7. Exercício Prático (Desafio da Aula 4.1)

Crie um servidor REST completo em `cmd/http-native/main.go` usando **apenas a biblioteca padrão** (`net/http`, `encoding/json`, `log/slog`):

1. Defina a struct `Transaction` (`ID string`, `Description string`, `AmountCents int64`, `CreatedAt time.Time`).
2. Guarde as transações em memória em uma struct `Store` protegida por **`sync.RWMutex`**.
3. Implemente as rotas usando o **`http.ServeMux` do Go 1.22+**:
   * `GET /health` → retorna `{"status":"ok"}`.
   * `GET /api/v1/transactions` → retorna a lista (sempre `[]`, nunca `null`!).
   * `POST /api/v1/transactions` → lê com `readJSON` (1 MB max + `DisallowUnknownFields`), valida e retorna `201 Created`.
   * `GET /api/v1/transactions/{id}` → usa `r.PathValue("id")` e retorna `404` se não existir.
   * `DELETE /api/v1/transactions/{id}` → remove e retorna `204 No Content`.
4. Encadeie `RequestIDMiddleware` e `LoggingMiddleware`.
5. Configure timeouts no `http.Server` e **Graceful Shutdown** com `signal.NotifyContext`.
6. Teste com `curl` no terminal e com `go run -race ./cmd/http-native`!

### Perguntas para fixação (responda nas suas anotações!)

1. Por que passar `http.ListenAndServe(":8080", mux)` direto é perigoso em produção?
2. Como o `statusRecorder` permite que o middleware de log descubra o status HTTP retornado pelo handler?
3. Por que usamos `dec.DisallowUnknownFields()` e `http.MaxBytesReader` no `readJSON`?
4. O que acontece durante um `srv.Shutdown(shutdownCtx)` com uma requisição que ainda está rodando?