# 2.3 Composição e Generics (Deep Dive)

> "Clear is better than clever."\
> "Don't design with interfaces, discover them." — Rob Pike\
> "Write Go code with concrete types first; only introduce generics when you have a proven need."

Se você vem de linguagens orientadas a objetos clássicas (Java, C#, C++), provavelmente aprendeu a modelar sistemas usando **herança** (`class ContaCorrente extends ContaBancaria`). Go rejeitou completamente a herança tradicional em favor de **composição** — especificamente através de *struct embedding* e *interface embedding*.

E, por mais de 10 anos, Go não teve Generics. Quando eles finalmente chegaram no Go 1.18, a comunidade estabeleceu regras muito claras sobre **quando usar** (estruturas de dados, helpers de slices/maps, paginação de APIs) e **quando evitar**.

Nesta aula avançada vamos dominar:

* **Struct Embedding:** como funciona por baixo dos panos e por que **não é herança**.
* Promoção de campos e métodos, conflitos de nomes (*ambiguity errors*) e *method shadowing*.
* **Interface Embedding:** compondo contratos pequenos em contratos maiores.
* **Design de Pacotes em Go:** evitando dependências circulares e pacotes `utils`/`common`.
* **Generics (Go 1.18+):** *type parameters*, *constraints*, operador `~` (underlying types), `comparable` e inferência de tipos.
* Os 5 erros clássicos de quem abusa de Generics em Go.

---

## 1. Composição via *Struct Embedding*

Em Go, você pode embutir uma struct (ou um ponteiro para struct) **sem dar um nome ao campo**:

```go
package domain

import "time"

type AuditFields struct {
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (a *AuditFields) Touch() {
	a.UpdatedAt = time.Now().UTC()
}

type Conta struct {
	AuditFields        // Struct embedding (campo anônimo!)
	ID          string `json:"id"`
	Nome        string `json:"nome"`
	SaldoCents  int64  `json:"saldo_cents"`
}
```

### Promoção de Campos e Métodos

Por causa do *embedding*, todos os campos e métodos de `AuditFields` são **promovidos** para `Conta`:

```go
c := Conta{
	ID:   "acc_1",
	Nome: "Nubank",
}
c.CreatedAt = time.Now().UTC() // Acesso direto! (equivalente a c.AuditFields.CreatedAt)
c.Touch()                      // Chamada direta! (equivalente a c.AuditFields.Touch())
```

### ATENÇÃO: *Struct Embedding* NÃO é Herança!

Essa é a confusão número #1 de quem vem de Java/C#:

1. **Não existe polimorfismo de subtipo:** você **não pode** passar `Conta` para uma função que espera `AuditFields`:

   ```go
   func salvarAuditoria(a AuditFields) {}
   
   c := Conta{}
   // salvarAuditoria(c) // ERRO DE COMPILAÇÃO: cannot use c (Conta) as AuditFields!
   salvarAuditoria(c.AuditFields) // Correto!
   ```
2. **O *receiver* do método promovido continua sendo o tipo embutido:** quando você chama `c.Touch()`, dentro de `Touch()` o `a` é um `*AuditFields` — ele **não enxerga** `c.ID` ou `c.SaldoCents`. Não existe `this` dinâmico nem sobrescrita polimórfica (*virtual dispatch*).

### *Method Shadowing* (Sombreamento)

Se `Conta` definir seu próprio método `Touch()`, ele esconde o método promovido de `AuditFields` — mas o original ainda existe e pode ser chamado explicitamente via `c.AuditFields.Touch()`.

### Embutindo Ponteiros vs Valores

```go
type Service struct {
	*Logger // CUIDADO: se Logger for nil, chamar s.Info() causa PANIC!
}
```

Se você embutir um ponteiro (`*T`), sempre inicialize-o no construtor (`NewService`). Em geral, prefira embutir **por valor** quando a struct for pequena e segura no *zero value* (como `sync.Mutex` ou `AuditFields`).

> **Armadilha de Concorrência em APIs:** nunca embuta `sync.Mutex` diretamente em uma struct pública/exportada! Se você fizer `type Cache struct { sync.Mutex }`, qualquer código externo poderá chamar `cache.Lock()` e `cache.Unlock()`, quebrando seu encapsulamento. Em vez disso, use um campo privado nomeado: `mu sync.Mutex`.

---

## 2. *Interface Embedding* (Interfaces Compostas)

Assim como structs, interfaces podem embutir outras interfaces. Esse é o segredo por trás de pacotes lendários da biblioteca padrão como `io`:

```go
package io

type Reader interface {
	Read(p []byte) (n int, err error)
}

type Writer interface {
	Write(p []byte) (n int, err error)
}

type Closer interface {
	Close() error
}

// Composição pura!
type ReadWriter interface {
	Reader
	Writer
}

type ReadWriteCloser interface {
	Reader
	Writer
	Closer
}
```

### Vantagem na Arquitetura de APIs

Se você tem uma interface grande `TransactionRepository` com 10 métodos, mas seu caso de uso `GerarRelatorio` só precisa listar transações, você não precisa mockar 10 métodos no teste unitário: basta aceitar uma interface pequena `TransactionReader` que tenha apenas `List(...)`!

---

## 3. Design de Pacotes Idiomático em Go

Em Go, **um pacote bem nomeado vale mais que 10 comentários**:

1. **Nunca crie pacotes `utils`, `helpers`, `common` ou `shared`:** esses nomes viram "gavetas de bagunça" que atraem acoplamento. Nomeie o pacote pelo que ele **faz** (`money`, `auth`, `postgres`, `pagination`).
2. **Evite *stutter* (gagueira) nos nomes:**
   * Ruim: `money.MoneyFormat()`, `user.UserService`, `config.ConfigLoad()`.
   * Bom: `money.Format()`, `user.Service`, `config.Load()`.
3. **Dependências circulares são erro de compilação:** se `pkgA` importa `pkgB` e `pkgB` importa `pkgA`, o código não compila. Isso força você a manter um **grafo acíclico direcionado (DAG)** limpo entre suas camadas.

---

## 4. Generics (Go 1.18+): Fundamentos e Poder Real

Generics permitem escrever funções e estruturas de dados que funcionam com **múltiplos tipos**, mantendo **segurança total de tipos em tempo de compilação** (sem `any` e sem *type assertions*).

### Sintaxe de uma Função Genérica

```go
// [T any] é a lista de Type Parameters.
// 'T' é o parâmetro de tipo; 'any' é a constraint (restrição).
func Primeiro[T any](items []T) (T, bool) {
	if len(items) == 0 {
		var zero T // truque idiomático para obter o zero value de qualquer T!
		return zero, false
	}
	return items[0], true
}

// Inferência de tipo automática (não precisa escrever Primeiro[string](...)):
nome, ok := Primeiro([]string{"Nubank", "Inter"})
valor, ok := Primeiro([]int64{100, 200})
```

### A Constraint `comparable`

Se a sua função precisa usar `==` ou `!=` (ou usar `T` como chave de um `map[K]V`), a constraint `any` não basta — você usa **`comparable`**:

```go
func Contem[T comparable](slice []T, alvo T) bool {
	for _, item := range slice {
		if item == alvo {
			return true
		}
	}
	return false
}
```

### Constraints Customizadas e o Operador `~` (Underlying Type)

Em Go, podemos criar constraints usando interfaces com **union types (`|`)**:

```go
type Numero interface {
	~int | ~int64 | ~float64
}

func Somar[T Numero](valores []T) T {
	var total T
	for _, v := range valores {
		total += v
	}
	return total
}
```

**Por que o til (`~`) é tão importante?** Sem o `~`, `int64` aceitaria **apenas** o tipo literal `int64`. Se você tivesse um tipo de domínio `type Centavos int64`, ele **não** satisfaria a constraint `int64`. Com **`~int64`**, qualquer tipo cujo *underlying type* seja `int64` (incluindo `Centavos`) satisfaz a constraint automaticamente!

*(Na prática, no dia a dia você também pode usar a constraint `cmp.Ordered` da biblioteca padrão `cmp` para `<`, `<=`, `>`, `>=`).*

---

## 5. Caso Real de Produção: Resposta Paginada Genérica em APIs REST

Um dos melhores usos de **structs genéricas** no backend em Go é padronizar respostas paginadas sem duplicar structs para cada entidade (`PaginatedTransactions`, `PaginatedAccounts`, `PaginatedUsers`...):

```go
type Page[T any] struct {
	Items      []T `json:"items"`
	Page       int `json:"page"`
	PageSize   int `json:"page_size"`
	TotalItems int `json:"total_items"`
	TotalPages int `json:"total_pages"`
}

func NewPage[T any](items []T, page, pageSize, totalItems int) Page[T] {
	if items == nil {
		items = make([]T, 0) // garante [] no JSON em vez de null!
	}
	totalPages := 0
	if pageSize > 0 {
		totalPages = (totalItems + pageSize - 1) / pageSize
	}
	return Page[T]{
		Items:      items,
		Page:       page,
		PageSize:   pageSize,
		TotalItems: totalItems,
		TotalPages: totalPages,
	}
}
```

No handler HTTP:

```go
resp := NewPage(transacoes, 1, 20, 145) // tipo inferido: Page[Transaction]!
```

---

## 6. Quando NÃO Usar Generics (Anti-Padrões)

1. **Não substitua interfaces por Generics à toa:**
   * Se você só precisa chamar métodos em um valor (`io.Reader`, `Repository`), use uma **interface normal**, não `[T io.Reader]`.
2. **Não crie um `GenericRepository[T]` cedo demais:**
   * Um CRUD genérico parece lindo no dia 1, mas no dia 30 você precisa de joins, filtros complexos e locking otimista que cada entidade resolve de um jeito diferente.
3. **Não reimplemente o que já existe na stdlib:**
   * Antes de escrever `Filter`, `Contains` ou `Clone`, confira os pacotes nativos **`slices`**, **`maps`** e **`cmp`** (Go 1.21+).

---

## 7. Exercício Prático (Desafio da Aula 2.3)

Crie um programa `cmd/generics-comp/main.go`:

1. Crie uma struct `BaseEntity` com `ID string`, `CreatedAt time.Time` e um método `SetID(id string)`.
2. Crie duas structs (`Conta` e `Categoria`) que façam **embedding** de `BaseEntity`.
3. Crie um tipo customizado `type Centavos int64`.
4. Crie uma constraint `Monetario` usando `~int64` e uma função genérica `Somar[T Monetario](valores []T) T` e prove que ela funciona tanto com `[]int64` quanto com `[]Centavos`.
5. Implemente a struct genérica `Page[T any]` e a função `NewPage`, gerando um `Page[Conta]` e serializando para JSON com `json.MarshalIndent` para conferir que `items` nunca sai como `null`.

### Perguntas para fixação (responda nas suas anotações!)

1. Qual é a diferença fundamental entre *struct embedding* em Go e herança em Java/C#?
2. Por que não devemos embutir `sync.Mutex` anonimamente em uma struct exportada?
3. Para que serve o operador `~` dentro de uma *type constraint* genérica?