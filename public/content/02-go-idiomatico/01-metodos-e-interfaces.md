# 2.1 Métodos e Interfaces Implícitas

> "Accept interfaces, return structs." — Go Proverb / Jack Lindamood\
> "The bigger the interface, the weaker the abstraction." — Rob Pike

Se você vem de Java, C# ou TypeScript, está acostumado a declarar explicitamente `class UserService implements Repository`. Em Go, **isso não existe**. Interfaces são satisfeitas **implicitamente**, e essa decisão de design muda completamente a forma como desacoplamos sistemas e escrevemos testes.

---

## 1. Métodos em Go: *Receivers*

Go não tem classes, mas permite anexar **métodos** a qualquer tipo nomeado definido no mesmo pacote (normalmente structs, mas também tipos customizados como `type Moeda int64`).

Um método é apenas uma função com um parâmetro especial chamado **receiver** entre a palavra-chave `func` e o nome do método:

```go
package main

import "fmt"

type Conta struct {
	Titular      string
	SaldoCentavos int64
}

// Value receiver (c Conta): recebe uma CÓPIA da struct
func (c Conta) Resumo() string {
	return fmt.Sprintf("%s: R$ %.2f", c.Titular, float64(c.SaldoCentavos)/100)
}

// Pointer receiver (c *Conta): recebe o ENDEREÇO da struct (pode mutar!)
func (c *Conta) Depositar(valorCentavos int64) {
	if valorCentavos <= 0 {
		return
	}
	c.SaldoCentavos += valorCentavos
}
```

### Value Receiver vs Pointer Receiver: Quando usar cada um?

| Critério | Value Receiver `(t T)` | Pointer Receiver `(t *T)` |
| :--- | :--- | :--- |
| **Precisa modificar o estado interno?** | Não (altera só a cópia) | **Sim (obrigatório)** |
| **Struct muito grande?** | Copia tudo a cada chamada | **Sim (copia só 8 bytes)** |
| **Consistência da struct** | Se nenhum método usa ponteiro | **Se UM método usa `*T`, use `*T` em todos** |
| **Structs imutáveis/pequenas** | **Ideal** (ex: `time.Time`) | Desnecessário |

> **Conveniência do compilador:** se `conta` é um valor (`Conta`), você ainda pode chamar `conta.Depositar(100)` — o compilador automaticamente reescreve como `(&conta).Depositar(100)`. O mesmo vale no sentido inverso (ponteiro chamando método de valor).

---

## 2. Interfaces Implícitas (*Structural Typing*)

Uma **interface** em Go é um contrato que define um conjunto de assinaturas de métodos. **Se um tipo possui todos os métodos da interface, ele automaticamente implementa a interface** — sem precisar da palavra `implements`.

```go
// Definimos a interface com o menor contrato possível
type Notificador interface {
	Enviar(destinatario, mensagem string) error
}

// Implementação 1: Email
type EmailNotificador struct{}

func (e EmailNotificador) Enviar(destinatario, mensagem string) error {
	fmt.Printf("[EMAIL] Para %s: %s\n", destinatario, mensagem)
	return nil
}

// Implementação 2: SMS
type SMSNotificador struct{}

func (s SMSNotificador) Enviar(destinatario, mensagem string) error {
	fmt.Printf("[SMS] Para %s: %s\n", destinatario, mensagem)
	return nil
}

// A função aceita QUALQUER coisa que tenha o método Enviar!
func AlertarCliente(n Notificador, destino string) error {
	return n.Enviar(destino, "Nova transação registrada.")
}
```

### Por que isso é revolucionário para arquitetura?

Em Go, **interfaces pertencem a quem consome, não a quem implementa**. Você não precisa que uma biblioteca externa ou um pacote de banco de dados "conheça" a sua interface. No seu `service`, você define exatamente os 2 métodos que precisa do repositório — o que torna criar *mocks* para testes unitários absurdamente simples!

### Convenção de Nomes em Go

Interfaces de um único método ganham o sufixo **`-er`** (ex: `io.Reader`, `io.Writer`, `fmt.Stringer`, `http.Handler`).

### Check de compilação para garantir implementação

Quando você quer que o compilador garanta que `*PostgresRepo` implementa `TransactionRepository`:

```go
var _ TransactionRepository = (*PostgresRepo)(nil)
```

Custo zero em tempo de execução, erro imediato de compilação se algum método mudar de assinatura!

---

## 3. Como uma Interface Funciona na Memória (A Armadilha do *Typed Nil*)

Por baixo dos panos, uma variável de interface em Go é uma pequena estrutura de **16 bytes** (2 ponteiros):

```text
Interface Value: (dynamic type, dynamic value)
```

Uma interface só é `== nil` quando **AMBOS** (`type` e `value`) são `nil`!

### O Bug Mais Famoso de Go: *Typed Nil Interface*

```go
type MeuErro struct{ Msg string }
func (e *MeuErro) Error() string { return e.Msg }

func falha() error {
	var err *MeuErro = nil // ponteiro tipado com valor nil
	return err             // retorna interface (type=*MeuErro, value=nil)
}

func main() {
	err := falha()
	if err != nil {
		// SURPRESA: entra AQUI! Porque type=*MeuErro não é nil!
		fmt.Println("erro não é nil:", err)
	}
}
```

**Regra de ouro:** quando não houver erro, retorne explicitamente o literal `nil` (`return nil`), nunca uma variável de tipo concreto que esteja `nil`.

---

## 4. `any` (`interface{}`), Type Assertions e Type Switches

Uma interface vazia (`interface{}`, com alias **`any`** desde o Go 1.18) não exige método nenhum — logo, **todos os tipos** satisfazem `any`.

Para recuperar o tipo concreto de volta com segurança, use o idioma **comma-ok** na *type assertion*:

```go
func imprimirTexto(v any) {
	// Forma segura: não dá panic se v não for string
	s, ok := v.(string)
	if !ok {
		fmt.Println("não é uma string")
		return
	}
	fmt.Println("texto:", s)
}
```

*(Evite `v.(string)` sem o `, ok`, pois causa **panic** se o tipo real for diferente).*

---

## 5. *Method Sets* (Por que meu ponteiro satisfaz a interface e meu valor não?)

* Se um método tem **value receiver `(t T)`**, tanto `T` quanto `*T` satisfazem a interface.
* Se um método tem **pointer receiver `(t *T)`**, **APENAS `*T`** satisfaz a interface (um valor `T` não satisfaz!).

Por isso, em APIs Go, quase sempre passamos `*MeuService` ou `*PostgresRepo` ao injetar dependências em interfaces.

---

## 6. Exercício Prático (Desafio da Aula 2.1)

Crie um programa `cmd/pagamentos/main.go`:

1. Defina a interface `ProcessadorPagamento` com o método `Cobrar(valorCentavos int64) error`.
2. Implemente duas structs que satisfaçam essa interface **implicitamente**:
   * `Pix` (aceita qualquer valor positivo).
   * `CartaoCredito` (possui um campo `LimiteCentavos int64`; se o valor for maior que o limite, retorna um erro; se passar, desconta do limite usando **pointer receiver**).
3. Crie uma função `FinalizarCompra(p ProcessadorPagamento, valor int64)` que chame `p.Cobrar(valor)` e exiba o resultado.
4. No `main()`, teste ambas as implementações (lembre-se de passar `&cartao` para satisfazer a interface!).
5. Adicione o check de compilação `var _ ProcessadorPagamento = (*CartaoCredito)(nil)`.

### Perguntas para fixação (responda nas suas anotações!)

1. O que significa o provérbio *"Accept interfaces, return structs"*?
2. Por que uma interface contendo `(type=*MeuErro, value=nil)` retorna `true` em `err != nil`?
3. Quando um método precisa de *pointer receiver* para alterar uma struct, por que passar o valor sem `&` falha ao satisfazer uma interface?