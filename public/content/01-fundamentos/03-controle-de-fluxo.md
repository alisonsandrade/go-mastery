# 1.3 Controle de Fluxo e `defer`

> "Avoid nesting by handling errors first." — Go Code Review Comments

Go foi projetada para que o fluxo de execução de qualquer função seja **linear, previsível e fácil de ler de cima para baixo**. Por isso ela removeu parênteses desnecessários, eliminou `while` e `do-while`, inverteu o comportamento perigoso do `switch` do C e trouxe uma das melhores ferramentas de gerenciamento de recursos da engenharia de software moderna: o **`defer`**.

---

## 1. Condicionais (`if` / `else`) e o Padrão *Guard Clause*

Em Go, a condição do `if` **não usa parênteses**, as chaves `{}` são **obrigatórias** e o tipo da expressão precisa ser estritamente `bool` (nada de *truthy* ou *falsy* como em JavaScript/Python).

```go
if saldo > 0 {
	fmt.Println("Saldo positivo")
}
```

### *Short Statement* (Inicialização no `if`)

Você pode declarar uma variável de escopo restrito ao bloco `if / else if / else`. Esse é um dos idiomas mais usados em Go, especialmente para tratamento de erros:

```go
if err := validarValor(valor); err != nil {
	return err // 'err' só existe dentro deste bloco if/else!
}
// Aqui fora, 'err' não polui o escopo da função.
```

### O Padrão *Guard Clause* (Early Return)

Código Go idiomático **evita `else`**. Sempre que o `if` terminar com `return`, `continue` ou `break`, não use `else` — mantenha o "caminho feliz" (*happy path*) alinhado à esquerda:

```go
// Ruim (muito aninhamento)
func processar(valor int64) error {
	if valor > 0 {
		if valor <= 100000 {
			// lógica principal escondida aqui...
			return nil
		} else {
			return errors.New("acima do limite")
		}
	} else {
		return errors.New("valor inválido")
	}
}

// Idiomático (linear e limpo)
func processar(valor int64) error {
	if valor <= 0 {
		return errors.New("valor inválido")
	}
	if valor > 100000 {
		return errors.New("acima do limite")
	}

	// lógica principal aqui, sem indentação extra!
	return nil
}
```

---

## 2. `for`: O Único Loop do Go

Não existe `while`, `do-while` ou `forEach` em Go. O único comando de repetição é o `for`, que assume 4 formas claras:

```go
// 1. Clássico (estilo C)
for i := 0; i < 5; i++ {
	fmt.Println(i)
}

// 2. Equivalente ao 'while'
tentativas := 0
for tentativas < 3 {
	tentativas++
}

// 3. Loop infinito (comum em servidores e workers)
for {
	// use 'break' ou 'return' para sair
	break
}

// 4. Range sobre coleções (slices, arrays, maps, strings, channels)
frutas := []string{"maçã", "banana", "uva"}
for i, fruta := range frutas {
	fmt.Printf("%d: %s\n", i, fruta)
}
```

### Novidade Moderna: `range` sobre inteiros (Go 1.22+)

A partir do Go 1.22, você pode iterar diretamente sobre um inteiro:

```go
for i := range 5 {
	fmt.Println(i) // imprime 0, 1, 2, 3, 4
}
```

### A Armadilha Histórica de Captura de Variável no `for` (e o fix do Go 1.22+)

Antes do Go 1.22, a variável de iteração `v` em `for _, v := range slice` era **reutilizada** na mesma posição de memória a cada volta do loop. Se você criasse uma goroutine ou salvasse `&v` dentro do loop, todos os ponteiros apontavam para o **último elemento**!

* **A partir do Go 1.22**, cada iteração cria sua própria variável em memória automaticamente, eliminando essa classe inteira de bugs.

### `for range` em Strings

Ao usar `for i, r := range "café"`, Go itera por **runes (code points Unicode)**, e não por bytes crus:

* `i` é o índice de **byte** onde aquela rune começa (`0, 1, 2, 3`).
* `r` é a **rune (`int32`)** decodificada (`'c', 'a', 'f', 'é'`).

### Labels com `break` e `continue`

Para sair de loops aninhados sem criar flags booleanas extras:

```go
outer:
for i := range 5 {
	for j := range 5 {
		if i*j > 6 {
			break outer // encerra o loop externo!
		}
	}
}
```

---

## 3. `switch` Inteligente (Sem `break` Acidental)

Em C, Java e JavaScript, esquecer um `break` em um `switch` causa o temido *fallthrough* (executa o próximo case sem querer). Em Go, **cada `case` quebra automaticamente** no final.

```go
switch dia {
case "sábado", "domingo": // múltiplos valores no mesmo case!
	fmt.Println("Fim de semana")
case "segunda":
	fmt.Println("Começo da semana")
default:
	fmt.Println("Dia útil")
}
```

### `switch` sem expressão (Tagless Switch)

Substitui longas cadeias de `if / else if / else` de forma muito mais legível:

```go
switch {
case saldo < 0:
	fmt.Println("No cheque especial")
case saldo == 0:
	fmt.Println("Zerado")
default:
	fmt.Println("Saldo positivo")
}
```

Se você realmente precisar cair no próximo `case` (raro), existe a palavra-chave explícita `fallthrough`.

### `type switch`

Permite inspecionar o tipo concreto armazenado em uma interface (veremos mais a fundo no Módulo 2):

```go
func descrever(v any) {
	switch t := v.(type) {
	case int:
		fmt.Printf("inteiro: %d\n", t)
	case string:
		fmt.Printf("string com %d bytes\n", len(t))
	default:
		fmt.Printf("tipo desconhecido: %T\n", t)
	}
}
```

---

## 4. `defer`: Gerenciamento Determinístico de Recursos

O `defer` agenda a execução de uma chamada de função para acontecer **imediatamente antes da função atual retornar** — seja por um `return` normal, um erro ou até mesmo um `panic`.

É o padrão ouro em Go para:

* Fechar arquivos (`defer f.Close()`).
* Fechar corpo de respostas HTTP (`defer resp.Body.Close()`).
* Liberar mutexes (`defer mu.Unlock()`).
* Fazer rollback de transações de banco de dados se não houver commit.

```go
func lerArquivo(caminho string) error {
	f, err := os.Open(caminho)
	if err != nil {
		return err
	}
	defer f.Close() // garantido que será fechado quando lerArquivo retornar!

	// resto da leitura...
	return nil
}
```

### Regra 1: Ordem LIFO (*Last-In, First-Out*)

Múltiplos `defer` são empilhados (pilha): o **último** a ser registrado é o **primeiro** a ser executado:

```go
func main() {
	defer fmt.Println("1 - executado por último")
	defer fmt.Println("2 - executado no meio")
	defer fmt.Println("3 - executado primeiro")
	fmt.Println("corpo da função")
}
```

Saída:

```text
corpo da função
3 - executado primeiro
2 - executado no meio
1 - executado por último
```

### Regra 2: Argumentos são avaliados **no momento do `defer`**, não na execução!

Essa é uma das pegadinhas favoritas de entrevistas Go:

```go
x := 10
defer fmt.Println("valor no defer:", x) // x já é avaliado como 10 AQUI!
x = 20
fmt.Println("valor atual:", x)
```

Saída:

```text
valor atual: 20
valor no defer: 10
```

Se você quiser que o `defer` enxergue o valor final de `x`, envolva-o em uma *closure* (função anônima):

```go
defer func() {
	fmt.Println("valor final via closure:", x) // imprime 20!
}()
```

### Regra 3: `defer` pode modificar retornos nomeados

Se a função declara um retorno nomeado (como `(err error)`), uma closure em `defer` consegue inspecionar ou alterar esse valor antes da função entregar o resultado ao chamador:

```go
func salvar() (err error) {
	defer func() {
		if err != nil {
			err = fmt.Errorf("falha ao salvar: %w", err)
		}
	}()
	return errors.New("conexão perdida")
}
```

### Regra 4: **NUNCA** coloque `defer` dentro de um loop grande sem necessidade

Como `defer` só executa quando a **função** termina (e não quando a iteração do `for` termina), fazer `defer file.Close()` dentro de um loop de 10.000 arquivos vai manter os 10.000 descritores de arquivo abertos até o fim da função — causando *file descriptor leak*!

* **Solução:** extraia o corpo do loop para uma função auxiliar (assim o `defer` roda ao fim de cada arquivo).

---

## 5. Exercício Prático (Desafio da Aula 1.3)

Crie um programa `cmd/fluxo/main.go` que:

1. Receba uma lista fixa de transações (valores `int64` em centavos, positivos para receita e negativos para despesa), por exemplo: `[]int64{10000, -2500, -8000, 5000, 0}`.
2. Crie uma função `Classificar(valor int64) string` usando `switch` sem expressão para retornar `"receita"`, `"despesa"` ou `"invalida"`.
3. Use um `for range` para iterar as transações:
   * Ignore transações `"invalida"` com `continue`.
   * Acumule `totalReceitas`, `totalDespesas` e `saldo`.
4. Adicione um `defer` no início da função de processamento que registre `"Processamento finalizado"` e, via *closure*, imprima o `saldo` final calculado.
5. No `main()`, chame essa função e confira a ordem exata das mensagens no terminal.

### Perguntas para fixação (responda nas suas anotações!)

1. Por que o padrão *guard clause* melhora a leitura de código Go?
2. O que acontece com os argumentos passados diretamente para `defer fmt.Println(x)` se `x` mudar depois?
3. Por que colocar `defer f.Close()` diretamente dentro de um `for` que lê muitos arquivos é um bug de produção?