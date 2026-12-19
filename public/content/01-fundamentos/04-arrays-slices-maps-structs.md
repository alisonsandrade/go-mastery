# 1.4 Arrays, Slices, Maps e Structs

> "A slice is not an array; it describes a piece of an array." — Rob Pike

Dominar as estruturas de dados nativas do Go é o divisor de águas entre alguém que apenas "traduz" código de outra linguagem para Go e um engenheiro que escreve código **performático, seguro e livre de vazamentos de memória**.

Nesta aula vamos abrir o capô de **Arrays**, **Slices**, **Maps** e **Structs** para entender exatamente o que acontece na memória.

---

## 1. Arrays: Tamanho Fixo e Cópia Integral

Em Go, um **array** tem tamanho fixo definido em tempo de compilação — e **o tamanho faz parte do tipo**.

```go
var a [3]int = [3]int{10, 20, 30}
var b [4]int = [4]int{10, 20, 30, 40}
// a = b // ERRO DE COMPILAÇÃO: [3]int e [4]int são tipos completamente diferentes!

// O compilador pode contar o tamanho automaticamente com [...]
c := [...]string{"BRL", "USD", "EUR"} // tipo: [3]string
```

### A característica mais importante dos Arrays em Go

Diferente de C (onde um array decai para um ponteiro), em Go **arrays são valores**. Se você passar um `[1000000]int` para uma função sem ponteiro, Go vai **copiar todos os 1 milhão de inteiros** na memória! Por isso, na prática, raramente usamos arrays diretamente — usamos **Slices**.

---

## 2. Slices: A Estrutura Mais Usada (e Mais Mal Compreendida)

Um **slice** (`[]T`) não guarda os dados diretamente. Ele é uma pequena estrutura de **24 bytes** (em arquiteturas 64-bit) chamada *slice header*, composta por 3 campos:

```text
Slice Header (24 bytes):
┌───────────┬───────────┬───────────┐
│  Pointer  │    Len    │    Cap    │
│ (8 bytes) │ (8 bytes) │ (8 bytes) │
└─────┬─────┴───────────┴───────────┘
      │
      ▼
Backing Array (na memória):
[ 10 | 20 | 30 |  0 |  0 ]
  ▲              ▲
  len = 3        cap = 5
```

* **Pointer:** endereço do primeiro elemento do slice no *backing array* (array subjacente).
* **`len(s)` (Length):** quantos elementos estão atualmente acessíveis no slice.
* **`cap(s)` (Capacity):** quantos elementos existem no *backing array* a partir do ponteiro inicial até o final do array.

### Criando Slices corretamente com `make`

Quando você já sabe (ou estima) o tamanho final de um slice, **pré-aloque a capacidade com `make`**. Isso evita múltiplas realocações e cópias de memória durante `append`:

```go
// Nil slice: len=0, cap=0, não aloca memória ainda
var s1 []int

// Empty slice literal: len=0, cap=0 (não é nil!)
s2 := []int{}

// Pré-alocado: len=0, cap=100 (pronto para receber até 100 appends sem realocar!)
s3 := make([]int, 0, 100)

// Pré-preenchido com zero values: len=5, cap=5
s4 := make([]int, 5)
```

> **Dica de API JSON:** `var s []int` (nil slice) serializa para `null` em JSON, enquanto `[]int{}` ou `make([]int, 0)` serializa para `[]`. Em respostas de APIs REST, prefira inicializar com `make([]T, 0)` para nunca devolver `null` onde o front espera uma lista!

### Como o `append` funciona por baixo dos panos

1. Se `len < cap`: `append` escreve o novo elemento diretamente no *backing array* atual e incrementa `len`. (Custo $O(1)$).
2. Se `len == cap`: não há mais espaço! O runtime aloca um **novo *backing array* maior** (geralmente dobrando a capacidade para slices pequenos, e crescendo \~25% para slices muito grandes), copia todos os elementos antigos, adiciona o novo e retorna um **novo slice header** apontando para o novo array.

Por isso você **sempre** precisa atribuir o retorno do `append`:

```go
s = append(s, 42)
```

### Armadilha 1: Sub-slices compartilham o mesmo *Backing Array*!

Fazer *slicing* (`s[inicio:fim]`) **não copia os dados** — apenas cria um novo *header* apontando para o mesmo array subjacente:

```go
original := []int{10, 20, 30, 40, 50}
sub := original[1:3] // [20, 30], len=2, cap=4

sub[0] = 999
fmt.Println(original) // [10, 999, 30, 40, 50] -> ALTEROU O ORIGINAL!

// Pior ainda: como sub tem cap=4, um append em 'sub' sobrescreve original[3]!
sub = append(sub, 777)
fmt.Println(original) // [10, 999, 30, 777, 50]
```

**Como evitar isso:**

* Use **full slice expression** `original[1:3:3]` (força `cap = 3 - 1 = 2`, obrigando qualquer `append` a alocar um novo array).
* Ou copie explicitamente usando `copy` ou `slices.Clone(sub)` (da biblioteca padrão `slices`, Go 1.21+).

### Armadilha 2: Vazamento de Memória com Sub-slices

Se você carrega um arquivo de 100 MB em `[]byte` e retorna apenas `dados[0:10]`, o Garbage Collector **não pode liberar os 100 MB** porque o pequeno slice de 10 bytes ainda mantém um ponteiro para o *backing array* gigante!

* **Solução:** copie os 10 bytes para um novo slice independente (`res := make([]byte, 10); copy(res, dados[0:10])`).

---

## 3. Maps: Tabelas Hash Nativas

Maps (`map[K]V`) implementam tabelas hash de acesso rápido ($O(1)$ em média). A chave `K` pode ser qualquer tipo **comparável** (tipos primitivos, ponteiros, structs cujos campos sejam comparáveis — **não** pode ser slice, map ou func).

```go
// Criação recomendada com capacidade inicial estimada
saldos := make(map[string]int64, 10)
saldos["nubank"] = 150000
saldos["inter"] = 45000

// Ou literal
moedas := map[string]string{
	"BRL": "Real Brasileiro",
	"USD": "Dólar Americano",
}
```

### Armadilha Clássica: Escrever em um `nil` map causa `panic`!

* **Ler** de um `nil` map é seguro (retorna o *zero value*).
* **Escrever** em um `nil` map causa **panic imediato** (`assignment to entry in nil map`).

```go
var m map[string]int // nil!
_ = m["chave"]       // OK, retorna 0
// m["chave"] = 10   // PANIC! Sempre inicialize com make() ou {}
```

### O Idioma *Comma-Ok* (Distinguindo "não existe" de "zero value")

Se `saldos["caixa"]` retorna `0`, a conta existe com saldo zero ou nem existe no map? Use o segundo retorno booleano:

```go
valor, ok := saldos["caixa"]
if !ok {
	fmt.Println("Conta não encontrada")
} else {
	fmt.Printf("Saldo encontrado: %d centavos\n", valor)
}
```

### Regras essenciais de Maps em Go

1. **Ordem de iteração é intencionalmente aleatória:** nunca dependa da ordem de `for k, v := range m`. Se precisar de ordem, extraia as chaves para um slice e ordene com `slices.Sort(keys)`.
2. **Deletar chaves:** use `delete(m, "chave")` (é seguro mesmo se a chave não existir).
3. **Maps NÃO são seguros para concorrência (*not thread-safe*):** se duas goroutines lerem e escreverem no mesmo map simultaneamente, o runtime encerra o programa com um **fatal error** (que nem `recover` consegue segurar!). Para concorrência, usamos `sync.RWMutex` ou `sync.Map` (veremos no Módulo 3).

---

## 4. Structs: Modelando o Domínio

Go não tem classes. A modelagem de dados é feita com **structs**, que agrupam campos tipados de forma contígua na memória.

```go
type Transaction struct {
	ID          string    `json:"id"`
	Description string    `json:"description"`
	AmountCents int64     `json:"amount_cents"`
	CreatedAt   time.Time `json:"created_at"`
}
```

### Inicialização idiomática (sempre com campos nomeados!)

```go
tx := Transaction{
	ID:          "tx_001",
	Description: "Almoço",
	AmountCents: -4500,
	CreatedAt:   time.Now(),
}
```

Evite inicializar sem o nome dos campos (`Transaction{"tx_001", ...}`), pois se alguém adicionar um novo campo na struct no futuro, o código quebra ou atribui valores nos lugares errados.

### Struct Tags (Metadados em Tempo de Compilação)

As strings entre crases (`` `json:"amount_cents,omitempty"` ``) são **struct tags**. Elas são lidas via `reflect` por pacotes como `encoding/json`, validadores e drivers de banco de dados (`db:"amount_cents"`).

* **Importante:** apenas campos **exportados** (começando com letra Maiúscula) são visíveis para `encoding/json`!

### Alinhamento de Memória (*Memory Alignment & Padding*)

Em sistemas de alta performance, a **ordem dos campos** dentro de uma struct altera quanto de RAM ela ocupa, devido ao alinhamento de memória da CPU:

```go
// Ocupa 24 bytes (por causa do padding entre bool e int64)
type Ruim struct {
	Ativo  bool  // 1 byte + 7 bytes de padding
	Valor  int64 // 8 bytes
	Pago   bool  // 1 byte + 7 bytes de padding
}

// Ocupa apenas 16 bytes! (ordenando do maior para o menor)
type Bom struct {
	Valor  int64 // 8 bytes
	Ativo  bool  // 1 byte
	Pago   bool  // 1 byte + 6 bytes de padding
}
```

Em milhões de registros em memória, essa simples organização economiza gigabytes de RAM!

### Structs Anônimas (Ótimas para Testes e Payloads Rápidos)

```go
payload := struct {
	Status string `json:"status"`
}{
	Status: "ok",
}
```

---

## 5. Exercício Prático (Desafio da Aula 1.4)

Crie um programa `cmd/extrato/main.go` que consolide gastos por categoria:

1. Defina a struct `Transacao` com os campos: `Descricao string`, `Categoria string` e `ValorCentavos int64` (com tags `json` apropriadas).
2. Crie um slice de `Transacao` com pelo menos 6 lançamentos (misturando categorias como `"alimentacao"`, `"transporte"`, `"moradia"`).
3. Crie uma função `AgruparPorCategoria(txs []Transacao) map[string]int64` que:
   * Inicialize o map corretamente com `make`.
   * Some os valores de cada categoria.
4. No `main()`, imprima o resumo por categoria em **ordem alfabética** (dica: extraia as chaves do map para um slice `[]string`, ordene com `slices.Sort` e itere sobre o slice ordenado!).
5. **Bônus:** Use `unsafe.Sizeof()` para testar na prática a diferença de tamanho entre as structs `Ruim` e `Bom` mostradas na seção 4.

### Perguntas para fixação (responda nas suas anotações!)

1. Quais são os 3 campos que compõem o *header* de um slice em Go?
2. Por que fazer `sub := original[1:3]` seguido de `sub = append(sub, 99)` pode corromper o slice `original`?
3. O que acontece se você tentar escrever em um `var m map[string]int` sem usar `make`?