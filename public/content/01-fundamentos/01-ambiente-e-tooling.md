# 1.1 Ambiente, Go Modules e Tooling

> "Clear is better than clever." — Rob Pike (Go Proverbs)

Antes de escrever a primeira linha de código de uma API em produção, um engenheiro Go precisa dominar o ecossistema ao redor da linguagem. Diferente de ecossistemas onde você gasta horas configurando bundlers, linters externos, gerenciadores de pacotes concorrentes e runtimes pesados, **Go entrega uma toolchain completa, opinativa e extremamente rápida diretamente da fábrica**.

---

## 1. A Filosofia de Engenharia do Go

Go (criada no Google por Robert Griesemer, Rob Pike e Ken Thompson) nasceu em 2007 e foi lançada publicamente em 2009 para resolver problemas reais de engenharia em larga escala:

* **Compilação lentíssima** em projetos gigantes de C++.
* **Complexidade acidental** na concorrência (threads do SO, locks manuais e race conditions).
* **Dificuldade de manutenção** em times grandes com estilos de código muito diferentes.
* **Gerenciamento frágil de dependências**.

Como consequência, Go foi desenhada com três pilares que vão guiar todo o nosso curso:

1. **Simplicidade intencional:** a linguagem tem apenas 25 palavras-chave. O objetivo é que qualquer engenheiro do time consiga ler e entender um código Go que não escreveu.
2. **Binário estático único:** seu código, suas dependências e o runtime (Garbage Collector + Scheduler) são compilados em **um único executável nativo**, sem precisar de JVM, interpretador Python ou `node_modules` em produção.
3. **Retrocompatibilidade rígida (Go 1 Compatibility Guarantee):** código escrito em Go 1.0 (2012) normalmente continua compilando e rodando em versões modernas do Go.

---

## 2. Como o Go Funciona por Baixo dos Panos (`go env`)

Execute `go env` no seu terminal. Ele mostra todas as variáveis de ambiente que controlam como o compilador e o gerenciador de módulos operam. As mais importantes para entender de verdade são:

| Variável | O que controla | Por que importa na prática |
| :--- | :--- | :--- |
| **`GOROOT`** | Diretório onde o compilador e a Standard Library do Go estão instalados. | Você raramente altera isso. É o "coração" da instalação do Go. |
| **`GOPATH`** | Diretório de trabalho do usuário (padrão: `~/go`). | Mesmo com Go Modules, o Go ainda usa `$GOPATH/bin` para instalar ferramentas CLI e `$GOPATH/pkg/mod` para cache de dependências. |
| **`GOMODCACHE`** | Cache global de módulos baixados (`$GOPATH/pkg/mod`). | Evita baixar a mesma biblioteca várias vezes entre projetos diferentes. |
| **`GOPROXY`** | Servidor proxy para download de módulos (padrão: `https://proxy.golang.org,direct`). | Garante builds rápidos e reprodutíveis mesmo que um repositório no GitHub seja apagado. |
| **`GOOS` / `GOARCH`** | Sistema operacional e arquitetura de destino da compilação. | Permite **cross-compilation trivial** (ex: compilar um binário Linux ARM64 direto do seu Windows ou Linux x86_64). |
| **`CGO_ENABLED`** | Habilita (`1`) ou desabilita (`0`) interoperabilidade com código C. | Com `CGO_ENABLED=0`, você gera um binário **100% estático**, ideal para containers `scratch` ou `alpine`. |

### Dica de ouro no terminal

Verifique se `$GOPATH/bin` está no seu `PATH`. Sempre que você rodar `go install github.com/alguma/ferramenta@latest`, o binário vai para lá. Se não estiver no `PATH`, o terminal vai dizer `command not found`.

---

## 3. Go Modules: `go.mod`, `go.sum` e MVS

Antigamente, projetos Go precisavam ficar obrigatoriamente dentro de `$GOPATH/src`. Hoje, com **Go Modules** (padrão desde Go 1.13+), seu projeto pode ficar em qualquer pasta do seu computador.

### Iniciando um módulo

```bash
mkdir meu-projeto && cd meu-projeto
go mod init github.com/seu-usuario/meu-projeto
```

O nome do módulo (`module path`) não é apenas um rótulo: ele é o **prefixo de importação** de todos os pacotes internos do seu projeto. Se você criar o pacote `internal/user`, em outro arquivo você vai importá-lo como:

```go
import "github.com/seu-usuario/meu-projeto/internal/user"
```

### Anatomia do `go.mod`

```go
module github.com/seu-usuario/meu-projeto

go 1.23.0

require (
	github.com/jackc/pgx/v5 v5.7.1
	github.com/stretchr/testify v1.9.0
)

require (
	github.com/jackc/pgpassfile v1.0.0 // indirect
	golang.org/x/sync v0.8.0 // indirect
)
```

* **`// indirect`:** indica dependências transitivas (bibliotecas usadas pelas bibliotecas que você importou diretamente). Você normalmente não edita isso na mão — deixa o `go mod tidy` gerenciar.
* **Semantic Import Versioning (`/v2`, `/v3`, ...):** em Go, se uma biblioteca lança uma versão com breaking change (major >= 2), o sufixo `/v2`, `/v5` faz parte do caminho de importação. Isso permite que duas versões incompatíveis da mesma biblioteca coexistam sem conflito no mesmo projeto.

### O que é o `go.sum`?

Diferente do `package-lock.json` (que trava toda a árvore de resolução), o `go.sum` é um **banco de hashes criptográficos (SHA-256)** de cada módulo e do `go.mod` de cada dependência.

* Ele garante que ninguém (nem um ataque *supply-chain*) alterou o código de uma versão já publicada.
* **Regra absoluta:** sempre commite `go.mod` e `go.sum` no Git.

### Minimal Version Selection (MVS)

Enquanto outros gerenciadores tentam sempre puxar a versão mais recente compatível (o que pode quebrar builds silenciosamente), Go usa **MVS**: ele seleciona a **menor versão mínima** que satisfaz todos os requisitos declarados no grafo de dependências. O resultado são builds extremamente previsíveis e determinísticos.

### Comandos essenciais de módulos

```bash
# Adiciona, remove dependências não usadas e atualiza go.mod + go.sum
go mod tidy

# Verifica se os arquivos no cache batem com os hashes do go.sum
go mod verify

# Baixa as dependências sem compilar o projeto (útil para cache de Docker!)
go mod download

# Explica por que uma dependência está no seu projeto
go mod why github.com/alguma/lib
```

---

## 4. Estrutura Padrão de Projetos Profissionais

Go **não impõe** uma arquitetura rígida de pastas, mas a comunidade convergiu para convenções muito claras (especialmente para APIs e serviços backend):

```text
financas-api/
├── cmd/
│   └── api/
│       └── main.go            # Ponto de entrada (wiring, config, server start)
├── internal/                  # Código PRIVADO (protegido pelo compilador!)
│   ├── config/                # Carregamento e validação de env vars
│   ├── http/                  # Handlers, middlewares, roteamento
│   ├── domain/                # Entidades e regras de negócio puras
│   ├── service/               # Casos de uso / orquestração
│   └── repository/            # Acesso a banco de dados (PostgreSQL)
├── migrations/                # Arquivos SQL versionados
├── pkg/                       # (Opcional) Utilitários realmente reutilizáveis por terceiros
├── .env.example
├── Dockerfile
├── Makefile
├── go.mod
└── go.sum
```

### O poder oculto do diretório `internal/`

O diretório `internal/` **não é apenas uma convenção visual** — é uma regra imposta pelo próprio compilador do Go. Qualquer pacote dentro de `a/b/internal/c` **só pode ser importado** por código que esteja dentro da subárvore de `a/b`. Se outro módulo externo tentar importar seu `internal/`, o código **não compila**.

### Quando criar `pkg/`?

Na maioria dos projetos de API ou microserviços, você **não precisa** de `pkg/`. Coloque tudo em `internal/`. Só crie `pkg/` se você tiver um código genuinamente genérico e estável que outros repositórios vão importar diretamente.

---

## 5. A Toolchain Nativa (Seu Canivete Suíço)

O Go vem com ferramentas integradas que eliminam discussões estéreis em code review:

| Comando | O que faz |
| :--- | :--- |
| `go run ./cmd/api` | Compila em um diretório temporário e executa imediatamente. |
| `go build -o bin/api ./cmd/api` | Gera o binário executável em `bin/api`. |
| `gofmt -w .` / `go fmt ./...` | Formata todo o código no padrão oficial do Go (tabs, alinhamento, chaves). |
| `go vet ./...` | Análise estática nativa que detecta bugs sutis (ex: `Printf` com argumentos errados, cópia acidental de `sync.Mutex`, código inalcançável). |
| `go test ./...` | Executa todos os testes do módulo. |
| `go test -race ./...` | Executa os testes com o **Race Detector** ativado (essencial em código concorrente). |
| `go doc fmt.Println` | Mostra a documentação oficial direto no terminal, sem abrir navegador. |

### Cross-compilation em uma única linha

Quer gerar o binário da sua API para rodar em um servidor Linux 64-bit, totalmente estático, saindo da sua máquina local?

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o bin/api-linux ./cmd/api
```

* **`-ldflags="-s -w"`:** remove a tabela de símbolos (`-s`) e informações de debug DWARF (`-w`), reduzindo o tamanho do binário em cerca de 25%–35%.

---

## 6. O Padrão `package main` e o Ciclo de Vida de um Programa

Todo executável Go começa em um pacote chamado `main` com uma função `main()` sem parâmetros e sem retorno:

```go
package main

import "fmt"

func main() {
	fmt.Println("Go Mastery iniciado!")
}
```

### Armadilhas comuns para quem vem de outras linguagens

1. **Imports e variáveis não utilizados são erro de compilação.** Go não emite *warning* — ele recusa compilar. Isso mantém o código limpo e acelera a compilação.
2. **A chave de abertura `{` precisa estar na mesma linha.**
   * Por causa da inserção automática de ponto e vírgula (*semicolon insertion*) feita pelo lexer do Go, colocar `{` na linha de baixo causa erro de sintaxe.
3. **Nomes com letra Maiúscula são exportados (públicos); minúscula são privados ao pacote.** Não existe `public`, `private` ou `protected`.
   * `UserService` → visível fora do pacote.
   * `userService` → visível apenas dentro do mesmo pacote.
4. **Um diretório = um pacote.** Todos os arquivos `.go` dentro da mesma pasta pertencem ao mesmo pacote (com exceção de arquivos de teste `*_test.go` que podem usar `package nome_test` para testes caixa-preta).

---

## 7. Checklist de Setup Recomendado

Antes de avançar para a próxima aula, garanta que seu ambiente tem:

* Go instalado em versão atual (`go version` >= 1.22).
* Extensão oficial **Go** configurada no VS Code ou **gopls** (LSP) no Neovim, com **format on save** ativo.
* `$GOPATH/bin` adicionado ao `PATH` do seu shell (`.zshrc` / `.bashrc`).
* Uma pasta de exercícios separada no seu computador ou repositório de estudos.

---

## 8. Exercício Prático (Desafio da Aula 1.1)

Crie um mini-projeto chamado `hello-tooling` aplicando exatamente as convenções profissionais:

1. Inicialize o módulo com `go mod init github.com/seu-usuario/hello-tooling`.
2. Crie a estrutura:
   * `cmd/app/main.go`
   * `internal/greeter/greeter.go`
3. No pacote `internal/greeter`, exporte uma função `Greet(name string) string` que retorne `"Olá, <name>! Ambiente Go configurado."` (e mantenha uma função auxiliar privada `defaultName() string` que retorne `"Dev"` caso `name` esteja vazio).
4. No `cmd/app/main.go`, importe `internal/greeter` e imprima o resultado no terminal.
5. Execute `go fmt ./...`, `go vet ./...` e `go run ./cmd/app`.
6. Gere um binário estático Linux com `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o bin/app ./cmd/app` e confira o tamanho gerado com `ls -lh bin/app`.

### Perguntas para fixação (responda nas suas anotações!)

1. Qual a diferença real entre `go.mod` e `go.sum`?
2. Por que colocar código em `internal/` impede acoplamento indevido entre projetos?
3. O que acontece se você deixar uma variável declarada e não usada no Go?