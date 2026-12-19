# 1.2 Sintaxe, Tipos, Zero Values e Ponteiros

> "Make the zero value useful." — Rob Pike (Go Proverbs)

Para escrever código Go idiomático e de alta performance, não basta decorar a sintaxe: você precisa entender **como a memória é alocada, como Go representa dados internamente e por que não existe passagem por referência verdadeira na linguagem**.

Nesta aula vamos mergulhar nos fundamentos de variáveis, tipos, constantes, *zero values* e ponteiros.

---

## 1. Declaração de Variáveis: `var` vs `:=`

Go é **estaticamente e fortemente tipada**. Isso significa que o tipo de toda variável é conhecido em tempo de compilação e **não existe conversão implícita** entre tipos (nem mesmo entre `int` e `int64`!).

Existem duas formas principais de declarar variáveis:

```go
package main

import "fmt"

// Escopo de pacote: apenas 'var' é permitido (':=' dá erro de compilação!)
var appName string = "Finanças API"
var maxRetries = 3 // tipo inferido: int

func main() {
	// 1. Forma explícita com 'var' (ideal quando você quer o zero value)
	var saldo int64 // começa valendo 0 automaticamente

	// 2. Short variable declaration (:=) — apenas dentro de funções
	usuario := "Alison"
	ativo := true

	// 3. Declaração agrupada (ótima para legibilidade)
	var (
		host string = "localhost"
		port int    = 8080
	)

	// 4. Atribuição múltipla
	x, y := 10, 20
	x, y = y, x // swap sem variável temporária!

	fmt.Println(appName, maxRetries, saldo, usuario, ativo, host, port, x, y)
}
```

### A Regra do `:=` com múltiplas variáveis

Você pode usar `:=` mesmo se uma das variáveis já existir, **desde que pelo menos uma nova variável** seja declarada no mesmo escopo:

```go
val, err := doSomething() // 'val' e 'err' são novas
val2, err := doAnother()  // válido! 'val2' é nova, 'err' é apenas reatribuída
```

### Armadilha Clássica: *Variable Shadowing*

Dentro de um bloco interno (`if`, `for`, `{}`), o operador `:=` **cria uma nova variável local** que esconde (*shadows*) a variável do escopo externo com o mesmo nome:

```go
func exemploShadowing() {
	err := error(nil)

	if true {
		// CUIDADO: este 'err' é uma NOVA variável que morre no fim do if!
		err := fmt.Errorf("algo falhou")
		fmt.Println("dentro do if:", err)
	}

	// Continua sendo nil!
	fmt.Println("fora do if:", err)
}
```

---

## 2. Sistema de Tipos Primitivos

Go oferece tipos numéricos de tamanho explícito e dependente de arquitetura:

| Categoria | Tipos | Observações importantes |
| :--- | :--- | :--- |
| **Inteiros com sinal** | `int`, `int8`, `int16`, `int32`, `int64` | `int` tem 32 bits em SO 32-bit e 64 bits em SO 64-bit. |
| **Inteiros sem sinal** | `uint`, `uint8`, `uint16`, `uint32`, `uint64`, `uintptr` | Cuidado com *underflow* (`uint(0) - 1` vira o maior valor possível!). |
| **Ponto flutuante** | `float32`, `float64` | Padrão IEEE 754. **Nunca use para dinheiro!** (ex: `0.1 + 0.2 != 0.3`). |
| **Complexos** | `complex64`, `complex128` | Úteis em computação científica. |
| **Booleano** | `bool` | `true` ou `false`. Não aceita `0`/`1` como em C/Python. |
| **Texto / Strings** | `string` | Sequência **imutável** de bytes (UTF-8 por convenção). |
| **Aliases semânticos** | `byte` (`uint8`), `rune` (`int32`) | `byte` representa dados binários; `rune` representa um **code point Unicode**. |

### Por que `byte` vs `rune` importa no Brasil (UTF-8)?

Em Go, `len(s)` retorna o número de **bytes**, não o número de caracteres humanos!

```go
s := "Olá, café!"
fmt.Println(len(s))                    // 12 bytes ('á' e 'é' ocupam 2 bytes cada em UTF-8)
fmt.Println(len([]rune(s)))            // 10 caracteres (runes)
fmt.Println(utf8.RuneCountInString(s)) // 10 caracteres (sem alocar um novo slice!)
```

### Conversões sempre explícitas

```go
var a int32 = 10
var b int64 = 20

// soma := a + b        // ERRO DE COMPILAÇÃO: mismatched types int32 and int64
soma := int64(a) + b    // Correto!
```

---

## 3. Zero Values (Adeus `undefined` e Lixo de Memória)

Em C, declarar uma variável sem inicializar pode conter "lixo" de memória. Em JavaScript, ela começa como `undefined`. Em Go, **toda variável não inicializada recebe automaticamente um *zero value* seguro e determinístico**:

| Tipo | Zero Value |
| :--- | :--- |
| Numéricos (`int`, `float64`, etc.) | `0` |
| `bool` | `false` |
| `string` | `""` (string vazia) |
| Ponteiros (`*T`), slices (`[]T`), maps (`map[K]V`), channels, funcs, interfaces | `nil` |
| Structs | Cada campo recebe seu próprio zero value |

Um dos mantras do Go é projetar suas structs para que o *zero value* já seja pronto para uso (por exemplo, `var buf bytes.Buffer` e `var mu sync.Mutex` funcionam imediatamente sem precisar de construtor!).

---

## 4. Constantes e `iota`

Constantes em Go (`const`) são avaliadas em **tempo de compilação** e podem ser *untyped* (sem tipo fixo), o que permite uma precisão arbitrária antes de serem atribuídas a uma variável.

### Enums idiomáticos com `iota`

Go não tem a palavra-chave `enum`. Em vez disso, combinamos `type` customizado + `const` + `iota` (um contador que começa em `0` e incrementa a cada linha do bloco `const`):

```go
type TransactionType int

const (
	TransactionUnknown TransactionType = iota // 0 (zero value seguro!)
	TransactionIncome                         // 1
	TransactionExpense                        // 2
	TransactionTransfer                       // 3
)
```

Você também pode usar `iota` com expressões bitwise (muito comum para permissões/flags e unidades de tamanho):

```go
const (
	_  = iota             // descarta o 0
	KB = 1 << (10 * iota) // 1024
	MB                    // 1048576
	GB                    // 1073741824
)
```

---

## 5. Ponteiros (`*` e `&`) e Passagem por Valor

**Regra fundamental do Go:** **TUDO em Go é passado por valor (cópia).** Não existe passagem por referência verdadeira como o `&` do C++.

Quando você passa uma variável para uma função, Go **copia** o valor dela para o parâmetro da função. Se você quiser que uma função altere a variável original (ou evitar copiar uma struct muito grande), você passa uma **cópia do endereço de memória** — um ponteiro!

### Os dois operadores de ponteiros

* **`&x` (address-of):** obtém o endereço de memória da variável `x`. Se `x` é `int`, `&x` tem tipo `*int`.
* **`*p` (dereference):** acessa ou modifica o valor armazenado no endereço apontado por `p`.

```go
package main

import "fmt"

func dobrarCopia(n int) {
	n = n * 2 // altera apenas a cópia local
}

func dobrarPonteiro(n *int) {
	if n == nil {
		return // SEMPRE proteja contra nil pointer dereference!
	}
	*n = *n * 2 // altera o valor no endereço original
}

func main() {
	x := 10

	dobrarCopia(x)
	fmt.Println("após dobrarCopia:", x) // 10

	dobrarPonteiro(&x)
	fmt.Println("após dobrarPonteiro:", x) // 20
}
```

### `nil pointer dereference` (o *panic* mais comum)

Tentar desreferenciar (`*p`) um ponteiro que vale `nil` causa um **panic em tempo de execução** (`runtime error: invalid memory address or nil pointer dereference`).

### Aritmética de ponteiros?

Por segurança de memória, Go **proíbe** aritmética de ponteiros (como `p++` em C). Você não pode sair navegando pela memória arbitrariamente.

---

## 6. Stack vs Heap e *Escape Analysis*

Como engenheiro Go, você não precisa decidir manualmente se uma variável vai para a **Stack** (rápida, liberada automaticamente quando a função retorna) ou para o **Heap** (gerenciada pelo Garbage Collector). O compilador faz isso sozinho usando **Escape Analysis**:

```go
func criarInt() *int {
	x := 42
	return &x // 'x' escapa para o Heap! Completamente seguro em Go.
}
```

Em C, retornar o endereço de uma variável local seria um bug gravíssimo (*dangling pointer*). Em Go, o compilador detecta que `&x` vai sobreviver após o retorno de `criarInt()` e aloca `x` automaticamente no **Heap**!

> **Curiosidade de performance:** você pode ver exatamente quais variáveis escapam para o heap rodando:
>
> ```bash
> go build -gcflags="-m" ./cmd/app
> ```

---

## 7. Quando usar Ponteiro vs Valor na prática?

1. **Use ponteiro (`*T`) quando:**
   * A função/método precisa **modificar** o estado original.
   * Você precisa distinguir entre **"valor ausente"** (`nil`) e **"zero value"** (`0`, `""`, `false`) — muito comum em DTOs de PATCH/update em APIs JSON!
   * A struct é **muito grande** e copiá-la com frequência seria custoso.
2. **Prefira valor (`T`) quando:**
   * O tipo é pequeno e imutável (ex: `int`, `time.Time`, structs pequenas de 2–3 campos).
   * Você quer reduzir pressão no Garbage Collector (menos objetos no Heap).

---

## 8. Exercício Prático (Desafio da Aula 1.2)

Crie um mini-programa `cmd/wallet/main.go` simulando uma carteira financeira simples em **centavos (`int64`)**:

1. Defina um tipo `type Moeda int64` (sempre representando centavos, ex: `1050` = R\$ 10,50).
2. Defina um enum usando `iota` para `Operacao` (`OperacaoDeposito`, `OperacaoSaque`).
3. Crie uma função `AplicarOperacao(saldo *Moeda, op Operacao, valor Moeda) bool`:
   * Se `saldo == nil` ou `valor <= 0`, retorne `false`.
   * Se for depósito, some `valor` ao saldo apontado.
   * Se for saque, só subtraia se houver saldo suficiente; caso contrário retorne `false`.
4. No `main()`, teste um depósito de `R$ 100,00` (`10000`), um saque válido de `R$ 35,50` (`3550`) e uma tentativa de saque maior que o saldo, imprimindo o saldo final formatado.
5. Rode `go build -gcflags="-m" ./cmd/wallet` e observe o que o compilador informa sobre as alocações!

### Perguntas para fixação (responda nas suas anotações!)

1. Por que `len("café")` retorna `5` e não `4` em Go?
2. Por que em Go é seguro retornar o ponteiro `&x` de uma variável local de uma função?
3. Qual é a principal vantagem de usar `*string` ou `*int64` em um payload JSON de atualização parcial (`PATCH`)?