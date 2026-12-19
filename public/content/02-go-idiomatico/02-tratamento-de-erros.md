# 2.2 Tratamento de Erros Profissional (Deep Dive)

> "Errors are values." — Rob Pike (Go Proverbs)\
> "Don't just check errors, handle them gracefully." — Dave Cheney\
> "Handle errors once." — Princípio de Arquitetura Go

Em linguagens com exceções (`try/catch`), erros são um mecanismo de *goto* invisível que salta pela *call stack*, quebrando o fluxo linear de leitura e frequentemente escondendo falhas reais em blocos `catch (Exception e)` genéricos.

Go tomou uma decisão radical e extremamente pragmática: **não existem exceções para controle de fluxo**. Em Go, um erro é um **valor comum** (como um `int` ou uma `string`) retornado explicitamente pela função. Isso força o engenheiro a olhar nos olhos de cada falha possível exatamente no ponto onde ela pode acontecer.

Neste guia avançado, vamos dominar:

* O contrato interno da interface `error` e como erros vivem na memória.
* As 4 estratégias oficiais de criação e inspeção de erros (`errors.New`, *Sentinel*, *Custom Types*, *Opaque Errors*).
* Árvores de erro com `%w`, `errors.Is`, `errors.As` e `errors.Join` (e como implementar `Unwrap() []error`).
* O padrão **"Handle Errors Once"** (evitando logs duplicados em todas as camadas).
* Como mapear erros de domínio para respostas **HTTP REST profissionais** (RFC 9457 / Problem Details) sem vazar detalhes internos do banco de dados.
* `panic` e `recover` em produção (incluindo o comportamento com goroutines).
* Os 7 anti-padrões mais perigosos em código Go real.

---

## 1. A Interface `error` por Baixo dos Panos

O tipo embutido `error` em Go não é mágico — ele é apenas uma interface pré-declarada com um único método:

```go
type error interface {
	Error() string
}
```

Na biblioteca padrão (`src/errors/errors.go`), a implementação padrão é assustadoramente simples:

```go
// Implementação simplificada do pacote padrão 'errors'
func New(text string) error {
	return &errorString{text}
}

type errorString struct {
	s string
}

func (e *errorString) Error() string {
	return e.s
}
```

### Por que `errors.New` retorna um ponteiro (`&errorString{text}`)?

Se retornasse um valor (`errorString{text}`), duas chamadas separadas a `errors.New("falha")` seriam consideradas **iguais** (`==`) pelo Go apenas porque têm o mesmo texto! Ao retornar um **ponteiro**, cada chamada a `errors.New(...)` gera um endereço de memória único. Assim, dois *sentinel errors* distintos nunca colidem por acidente, mesmo que tenham mensagens idênticas.

### A Regra do Retorno

Quando uma função pode falhar, `error` é **sempre o último valor de retorno**:

```go
func BuscarConta(ctx context.Context, id string) (*Conta, error) {
	if id == "" {
		return nil, errors.New("id da conta não pode ser vazio")
	}
	// ...
	return &Conta{ID: id}, nil
}
```

No chamador, tratamos imediatamente com *guard clause* (sem aninhar o caminho feliz):

```go
conta, err := BuscarConta(ctx, "acc_123")
if err != nil {
	return nil, fmt.Errorf("buscar conta %s: %w", "acc_123", err)
}
```

### A Armadilha Mortal do *Typed Nil* (Recapitulação Crítica)

```go
type RepoError struct{ Msg string }
func (e *RepoError) Error() string { return e.Msg }

func consultar() error {
	var err *RepoError = nil // ponteiro tipado valendo nil
	// ... nada deu errado ...
	return err // BUG! Retorna interface(type=*RepoError, value=nil)
}

func main() {
	if err := consultar(); err != nil {
		// VAI ENTRAR AQUI! Porque o 'type' dentro da interface não é nil!
		fmt.Println("falso positivo de erro:", err)
	}
}
```

**Regra absoluta:** se a operação teve sucesso, retorne sempre o literal `nil` (`return nil`), **nunca** uma variável de tipo concreto.

---

## 2. As 4 Estratégias de Erros em Go

Um erro comum de quem aprende Go é usar apenas `errors.New` ou `fmt.Errorf` para tudo. Em sistemas profissionais, escolhemos a estratégia certa conforme o contrato que queremos oferecer ao chamador:

### Estratégia A: Sentinel Errors (Erros Sentinela)

São variáveis globais de erro que representam estados de domínio conhecidos e previsíveis (como `sql.ErrNoRows`, `io.EOF` ou `context.DeadlineExceeded`).

```go
package domain

import "errors"

var (
	ErrContaNaoEncontrada = errors.New("conta não encontrada")
	ErrSaldoInsuficiente  = errors.New("saldo insuficiente")
	ErrValorInvalido      = errors.New("valor deve ser maior que zero")
	ErrTransferenciaMesma = errors.New("conta de origem e destino devem ser diferentes")
)
```

* **Quando usar:** quando o chamador precisa tomar uma decisão específica baseada naquele erro (ex: retornar HTTP 404 ou 422), mas **não precisa de metadados extras** no erro.
* **Convenção de nomes:** prefixo **`Err`** (`ErrSaldoInsuficiente`). Mensagem sempre em **minúsculas** e **sem pontuação final**.
* **Perigo:** *sentinel errors* criam acoplamento de API pública. Só exporte os que realmente fazem parte do contrato do seu pacote.

### Estratégia B: Custom Error Types (Structs com Metadados)

Quando o erro precisa carregar informações estruturadas para o chamador (ex: qual campo falhou, qual era o limite disponível, qual o código HTTP ou status do banco):

```go
type ValidationError struct {
	Field   string
	Rule    string
	Message string
}

func (e *ValidationError) Error() string {
	return fmt.Sprintf("campo '%s' inválido (%s): %s", e.Field, e.Rule, e.Message)
}

type LimiteExcedidoError struct {
	LimiteCentavos    int64
	TentativaCentavos int64
}

func (e *LimiteExcedidoError) Error() string {
	return fmt.Sprintf(
		"valor %d excede o limite de %d centavos",
		e.TentativaCentavos,
		e.LimiteCentavos,
	)
}
```

* **Convenção de nomes:** sufixo **`Error`** (`ValidationError`).
* **Quando usar:** quando a camada superior (ex: handler HTTP) precisa ler esses campos para montar um JSON detalhado para o front-end ou registrar métricas.

### Estratégia C: Opaque Errors (Erros Opacos / Comportamentais)

Padrão famoso de Dave Cheney: em vez de expor *sentinel errors* ou structs concretas, você expõe uma **interface de comportamento** para o erro:

```go
// No pacote de rede/integração
type TemporaryError interface {
	error
	Temporary() bool
}

// Função auxiliar para checar sem depender da struct concreta!
func IsTemporary(err error) bool {
	var te TemporaryError
	return errors.As(err, &te) && te.Temporary()
}
```

Assim, seu código de *retry* pode repetir requisições quando `IsTemporary(err)` for `true`, sem precisar saber se o erro veio de timeout TCP, HTTP 503 ou fila cheia.

### Estratégia D: Erros de Contexto (Inline)

Quando o erro é inesperado e o chamador não vai reagir de forma especial a ele (ex: erro ao parsear JSON interno ou falha inesperada de driver SQL), apenas retorne `fmt.Errorf("descrição clara da operação: %w", err)`.

---

## 3. Error Wrapping (`%w`) e Árvores de Erros

Quando uma falha acontece lá embaixo no `repository`, ela atravessa várias camadas até chegar no `handler`. Em cada camada, queremos **adicionar contexto útil** sem destruir a causa raiz.

### `%w` vs `%v` — A Diferença Vital

```go
// Cenário 1: usando %w (preserva a cadeia!)
err := fmt.Errorf("buscar saldo da conta %s: %w", contaID, domain.ErrContaNaoEncontrada)
// errors.Is(err, domain.ErrContaNaoEncontrada) -> TRUE!

// Cenário 2: usando %v (APENAS formata texto, quebra a cadeia!)
err := fmt.Errorf("buscar saldo da conta %s: %v", contaID, domain.ErrContaNaoEncontrada)
// errors.Is(err, domain.ErrContaNaoEncontrada) -> FALSE!
```

* **Use `%w`** em camadas internas (`repository` → `service`) para que o chamador ainda consiga inspecionar a causa raiz.
* **Use `%v`** quando você estiver atravessando uma **fronteira de abstração** e **não quiser** que o chamador dependa dos erros internos de uma lib de terceiros (ex: esconder detalhes do driver `pgx` da camada pública).

### Implementando `Unwrap()` na sua Struct Customizada

Se você criar um erro customizado que embrulha outro erro, basta implementar o método `Unwrap() error`:

```go
type DomainError struct {
	Code    string
	Message string
	Cause   error // erro original interno
}

func (e *DomainError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("[%s] %s: %v", e.Code, e.Message, e.Cause)
	}
	return fmt.Sprintf("[%s] %s", e.Code, e.Message)
}

func (e *DomainError) Unwrap() error {
	return e.Cause // permite que errors.Is / errors.As desçam até o Cause!
}
```

### Múltiplos `%w` no mesmo `fmt.Errorf` (Go 1.20+)

A partir do Go 1.20, você pode embrulhar **mais de um erro** na mesma chamada! O `fmt.Errorf` cria internamente um erro que implementa `Unwrap() []error`:

```go
err := fmt.Errorf("operação falhou (%w): %w", domain.ErrSaldoInsuficiente, errAuditoria)

errors.Is(err, domain.ErrSaldoInsuficiente) // true!
errors.Is(err, errAuditoria)                // true!
```

---

## 4. `errors.Is`, `errors.As` e `errors.Join` em Detalhes

**Nunca** compare erros com `==` ou faça type assertion direta `err.(*ValidationError)` em código de produção. Se qualquer camada tiver embrulhado o erro com `%w`, `==` e type assertion direta **vão falhar silenciosamente**.

### `errors.Is` (Comparando Identidade/Valor)

```go
if errors.Is(err, sql.ErrNoRows) {
	return nil, domain.ErrContaNaoEncontrada
}
```

Como funciona internamente: `errors.Is` verifica `err == target`. Se for falso, ele tenta chamar `err.Unwrap()` recursivamente em busca de `target` (e se o erro implementar `Is(error) bool`, ele usa essa lógica customizada).

### `errors.As` (Extraindo o Tipo Concreto)

```go
var valErr *ValidationError
if errors.As(err, &valErr) {
	// 'valErr' agora está preenchido com o ponteiro do erro encontrado na cadeia!
	fmt.Printf("Campo com erro: %s\n", valErr.Field)
}
```

> **Pegadinha comum:** repare no **`&valErr`** (ponteiro para o ponteiro!). Se você passar apenas `valErr`, `errors.As` entra em `panic` em runtime porque precisa de um endereço onde possa gravar o valor encontrado.

### `errors.Join` (Agrupando Múltiplos Erros)

Ideal para validações onde você não quer parar no primeiro campo inválido, mas sim devolver **todos os problemas de uma vez** para o usuário:

```go
func (r *CreateTransactionRequest) Validate() error {
	var errs []error

	if strings.TrimSpace(r.Description) == "" {
		errs = append(errs, &ValidationError{
			Field:   "description",
			Rule:    "required",
			Message: "a descrição é obrigatória",
		})
	}

	if r.AmountCents <= 0 {
		errs = append(errs, &ValidationError{
			Field:   "amount_cents",
			Rule:    "gt_zero",
			Message: "o valor deve ser maior que zero",
		})
	}

	if len(r.Currency) != 3 {
		errs = append(errs, &ValidationError{
			Field:   "currency",
			Rule:    "len_3",
			Message: "a moeda deve seguir o padrão ISO (ex: BRL, USD)",
		})
	}

	return errors.Join(errs...) // retorna nil se len(errs) == 0!
}
```

---

## 5. O Princípio *"Handle Errors Once"* (Pare de Logar em Todo Lugar!)

Um dos piores vícios em APIs reais é logar o mesmo erro no `repository`, depois logar de novo no `service` e depois logar uma terceira vez no `handler`. Resultado: **3 linhas de log gigantes e poluídas para a mesma requisição falhada**.

### A Regra de Ouro:

**Para cada erro, você deve escolher APENAS UMA opção:**

1. **Tratar ali mesmo** (fazer fallback, retry, retornar valor padrão) e **não retornar erro** para cima; **OU**
2. **Enriquecer com contexto e retornar** (`fmt.Errorf("...: %w", err)`) para a camada superior decidir; **OU**
3. **Logar e encerrar** (normalmente **apenas na borda do sistema**: handler HTTP, worker consumer ou `main`).

```text
Repository: retorna o erro puro (ou mapeado para ErrContaNaoEncontrada)
    │
    ▼ (NÃO loga aqui!)
Service:    adiciona contexto de negócio com fmt.Errorf("transferir %s->%s: %w", ..., err)
    │
    ▼ (NÃO loga aqui!)
Handler:    decide o status HTTP + LOGA o erro estruturado (uma única vez!)
```

---

## 6. Padrão Profissional: Mapeando Erros para HTTP REST

Veja como isso brilha na prática na nossa futura **API de Finanças Pessoais**. O `handler` HTTP não precisa conhecer detalhes de SQL nem strings mágicas — ele apenas inspeciona erros de domínio e responde com um JSON limpo:

```go
type ProblemResponse struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func HandleHTTPError(w http.ResponseWriter, r *http.Request, err error) {
	var valErr *ValidationError

	switch {
	case errors.As(err, &valErr):
		writeJSON(w, http.StatusBadRequest, ProblemResponse{
			Code:    "VALIDATION_ERROR",
			Message: valErr.Error(),
		})

	case errors.Is(err, domain.ErrContaNaoEncontrada):
		writeJSON(w, http.StatusNotFound, ProblemResponse{
			Code:    "ACCOUNT_NOT_FOUND",
			Message: "a conta informada não existe",
		})

	case errors.Is(err, domain.ErrSaldoInsuficiente):
		writeJSON(w, http.StatusUnprocessableEntity, ProblemResponse{
			Code:    "INSUFFICIENT_FUNDS",
			Message: "saldo insuficiente para concluir a operação",
		})

	default:
		// Erro inesperado (ex: queda do banco):
		// 1. Loga o erro COMPLETO internamente (com toda a cadeia de %w!)
		slog.Error("erro interno não tratado",
			"method", r.Method,
			"path", r.URL.Path,
			"err", err,
		)
		// 2. Devolve mensagem GENÉRICA para o cliente (nunca vaze SQL ou stack trace!)
		writeJSON(w, http.StatusInternalServerError, ProblemResponse{
			Code:    "INTERNAL_ERROR",
			Message: "ocorreu um erro interno, tente novamente mais tarde",
		})
	}
}
```

---

## 7. `panic` e `recover` em Produção

### Quando `panic` é aceitável:

* Na função `main()` / inicialização (variável de ambiente crítica ausente, falha ao conectar no banco no boot).
* Invariantes internas impossíveis (bug de programação).
* Helpers `Must...` chamados apenas em tempo de inicialização (`regexp.MustCompile`).

### Middleware de Recovery para Servidores HTTP

Em produção, um `panic` em uma requisição HTTP não deve derrubar a API para os outros 10.000 usuários:

```go
func RecoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("panic recuperado no servidor HTTP",
					"panic", rec,
					"path", r.URL.Path,
					"stack", string(debug.Stack()),
				)
				writeJSON(w, http.StatusInternalServerError, ProblemResponse{
					Code:    "INTERNAL_ERROR",
					Message: "erro interno inesperado",
				})
			}
		}()
		next.ServeHTTP(w, r)
	})
}
```

### Aviso Crítico sobre Goroutines!

Um `recover()` colocado em uma goroutine **não captura** um `panic` que acontece dentro de **outra goroutine**! Se uma goroutine filha der `panic` sem seu próprio `defer recover()`, **todo o processo Go é encerrado imediatamente**.

---

## 8. Os 7 Anti-Padrões Mais Perigosos em Go

1. **Ignorar erros silenciosamente com `_`:**
   * `_ = f.Close()` em arquivos abertos só para leitura é tolerável; mas ignorar erro de escrita ou commit de banco é bug grave.
2. **Checar texto da mensagem de erro (`strings.Contains(err.Error(), "not found")`):**
   * Frágil! Se alguém traduzir ou melhorar a mensagem, sua lógica quebra em produção. Use `errors.Is` ou `errors.As`.
3. **Logar e retornar o mesmo erro:**
   * Viola *Handle Errors Once* e enche seu observability/Datadog de ruído duplicado.
4. **Retornar mensagens com letra Maiúscula ou ponto final:**
   * Quebra a estética quando o erro é embrulhado (`"falha: Conta não encontrada."`).
5. **Vazar erros de banco de dados direto para o cliente JSON:**
   * Nunca mande `pq: duplicate key value violates unique constraint "users_email_key"` para o front-end. Mapeie para um erro de domínio (`ErrEmailJaCadastrado`).
6. **Usar `panic` para validação de input ou regra de negócio:**
   * Deixa o controle de fluxo imprevisível e caro.
7. **Esquecer de preservar o erro original ao traduzir:**
   * Em `service`, prefira `fmt.Errorf("criar transação: %w", err)` em vez de `errors.New("erro ao criar transação")`.

---

## 9. Exercício Prático (Desafio Completo da Aula 2.2)

Crie um mini-sistema `cmd/banking-errors/main.go` simulando as 3 camadas (`repository` → `service` → `handler`) sem precisar de banco de dados real:

1. Defina:
   * Sentinel errors: `ErrContaNaoEncontrada` e `ErrSaldoInsuficiente`.
   * Erro customizado: `ValidationError` (`Field`, `Message`).
   * Erro customizado com `Unwrap()`: `AppError` (`Op`, `Err`).
2. Na camada **Repository**, simule `BuscarConta(id string)` que retorna `ErrContaNaoEncontrada` se `id == "999"`.
3. Na camada **Service**, implemente `Transferir(origem, destino string, valorCentavos int64) error`:
   * Valide `valorCentavos <= 0` retornando `*ValidationError`.
   * Valide `origem == destino` usando `errors.Join` se houver múltiplos problemas.
   * Chame o repository e embrulhe qualquer erro com **`fmt.Errorf("service transferir: %w", err)`**.
   * **Não logue** nada no service!
4. Na camada **Handler** (função `simularRequest`), chame `Transferir` e use um `switch` com **`errors.Is`** e **`errors.As`** para imprimir:
   * O status HTTP simulado (`400`, `404`, `422` ou `500`).
   * O JSON de resposta seguro para o cliente.
   * O log interno completo apenas uma vez.
5. **Desafio Bônus:** Adicione uma função `safeWorker(fn func())` que execute uma função em uma goroutine com `defer recover()` próprio e prove que um `panic` dentro dela não derruba o `main()`.

### Perguntas para fixação (responda nas suas anotações!)

1. Por que `errors.New` retorna `&errorString{text}` (ponteiro) e não um valor?
2. Por que `errors.As(err, &valErr)` exige o operador `&` na variável alvo?
3. Explique o princípio *"Handle Errors Once"* e onde os logs devem acontecer em uma API em camadas.
4. O que acontece se uma goroutine filha disparar um `panic` e apenas o `main()` tiver um `defer recover()`?