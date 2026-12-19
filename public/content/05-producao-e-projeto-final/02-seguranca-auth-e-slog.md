# 5.2 Auth (JWT/RBAC), `slog` e Produção (Deep Dive)

> "Security is not a feature you sprinkle on at the end; it's an architectural invariant."\
> "Logs are for machines to query and humans to read during an incident at 3 AM."

Antes de construir o nosso **Projeto Final (API de Finanças Pessoais)**, precisamos dominar as peças que separam um protótipo de estudo de uma **API pronta para produção**:

1. **Segurança de Senhas:** por que SHA-256/MD5 são proibidos e como usar **`bcrypt`** (ou **`argon2id`**).
2. **Autenticação JWT (JSON Web Token):** *Access Token* curto + *Refresh Token* seguro, assinatura HMAC (`HS256`), validação estrita de algoritmo.
3. **Autorização (RBAC):** middleware de proteção de rotas e injeção segura de identidade no `context.Context`.
4. **Configuração via Variáveis de Ambiente:** *fail-fast* no boot da aplicação.
5. **Logs Estruturados Nativos (`log/slog`, Go 1.21+):** JSON em produção, texto legível em dev, e proteção contra vazamento de dados sensíveis (`LogValuer`).
6. **Build e Deploy Profissional:** `Dockerfile` *multi-stage* gerando uma imagem final mínima (\~15 MB) com usuário não-root.

---

## 1. Hashing de Senhas (Nunca Criptografe, Faça Hash Lento!)

Senhas **nunca** devem ser salvas em texto puro nem com hashes rápidos (MD5, SHA-1, SHA-256). Um atacante com uma GPU moderna testa bilhões de SHA-256 por segundo.

Use algoritmos propositalmente **lentos e com *salt* automático**: **`bcrypt`** (`golang.org/x/crypto/bcrypt`) ou **`argon2id`** (recomendação máxima da OWASP).

```go
package auth

import (
	"fmt"

	"golang.org/x/crypto/bcrypt"
)

const defaultCost = 12 // equilibra segurança (~250ms) e performance

func HashPassword(plain string) (string, error) {
	if len(plain) < 8 {
		return "", fmt.Errorf("senha deve ter pelo menos 8 caracteres")
	}
	bytes, err := bcrypt.GenerateFromPassword([]byte(plain), defaultCost)
	if err != nil {
		return "", fmt.Errorf("gerar hash bcrypt: %w", err)
	}
	return string(bytes), nil
}

func CheckPassword(hash, plain string) bool {
	// CompareHashAndPassword já faz comparação em tempo constante (evita timing attacks!)
	err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(plain))
	return err == nil
}
```

---

## 2. JWT Profissional (Access Token + Validação Estrita)

Um JWT é composto por três partes codificadas em Base64URL: `HEADER.PAYLOAD.SIGNATURE`.

> **Aviso crítico:** o payload de um JWT **NÃO é criptografado** — qualquer pessoa pode decodificá-lo! **Nunca** coloque senhas, CPF ou dados bancários sensíveis nas *claims*.

### Gerando e Validando Tokens com `golang-jwt/jwt/v5`

```bash
go get github.com/golang-jwt/jwt/v5
```

```go
package auth

import (
	"errors"
	"fmt"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

var ErrInvalidToken = errors.New("token inválido ou expirado")

type Claims struct {
	UserID string `json:"sub"`
	Role   string `json:"role"`
	jwt.RegisteredClaims
}

type TokenManager struct {
	secret []byte
	issuer string
	ttl    time.Duration
}

func NewTokenManager(secret, issuer string, ttl time.Duration) *TokenManager {
	return &TokenManager{
		secret: []byte(secret),
		issuer: issuer,
		ttl:    ttl,
	}
}

func (m *TokenManager) Generate(userID, role string) (string, error) {
	now := time.Now().UTC()
	claims := Claims{
		UserID: userID,
		Role:   role,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    m.issuer,
			Subject:   userID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.ttl)),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString(m.secret)
	if err != nil {
		return "", fmt.Errorf("assinar jwt: %w", err)
	}
	return signed, nil
}

func (m *TokenManager) Verify(tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(
		tokenStr,
		&Claims{},
		func(t *jwt.Token) (any, error) {
			// PROTEÇÃO CRÍTICA: impede ataque de troca de algoritmo ("alg: none")!
			if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
				return nil, fmt.Errorf("método de assinatura inesperado: %v", t.Header["alg"])
			}
			return m.secret, nil
		},
		jwt.WithIssuer(m.issuer),
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
	if err != nil {
		return nil, ErrInvalidToken
	}

	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, ErrInvalidToken
	}

	return claims, nil
}
```

### Estratégia Access + Refresh Token

* **Access Token:** vida curta (`15 minutos`). Enviado no header `Authorization: Bearer <token>`.
* **Refresh Token:** vida longa (`7 dias`), salvo como **hash no banco de dados** (para permitir revogação imediata no logout!).

---

## 3. Middlewares de Autenticação e RBAC

```go
type ctxKey struct{}

var claimsKey = ctxKey{}

func AuthMiddleware(tokens *auth.TokenManager) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			header := r.Header.Get("Authorization")
			if !strings.HasPrefix(header, "Bearer ") {
				writeJSON(w, http.StatusUnauthorized, map[string]string{
					"error": "token ausente ou malformado",
				})
				return
			}

			rawToken := strings.TrimPrefix(header, "Bearer ")
			claims, err := tokens.Verify(rawToken)
			if err != nil {
				writeJSON(w, http.StatusUnauthorized, map[string]string{
					"error": "token inválido ou expirado",
				})
				return
			}

			ctx := context.WithValue(r.Context(), claimsKey, claims)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func RequireRole(allowedRoles ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := r.Context().Value(claimsKey).(*auth.Claims)
			if !ok {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "não autenticado"})
				return
			}
			for _, role := range allowedRoles {
				if claims.Role == role {
					next.ServeHTTP(w, r)
					return
				}
			}
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "acesso negado"})
		})
	}
}
```

---

## 4. Logs Estruturados Nativos com `log/slog` (Go 1.21+)

O pacote `fmt.Println` e `log.Println` dificultam buscas em produção. A partir do Go 1.21, a biblioteca padrão inclui o **`log/slog`**, que emite logs estruturados em JSON de altíssima performance:

```go
func NewLogger(env string) *slog.Logger {
	var handler slog.Handler
	if env == "production" {
		handler = slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
			Level: slog.LevelInfo,
		})
	} else {
		handler = slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{
			Level: slog.LevelDebug,
		})
	}
	return slog.New(handler)
}
```

Exemplo de log gerado em JSON:

```json
{"time":"2026-12-19T17:45:00Z","level":"INFO","msg":"transferência realizada","from":"acc_1","to":"acc_2","amount_cents":15000}
```

### Protegendo Dados Sensíveis com `slog.LogValuer`

Você pode implementar a interface `slog.LogValuer` em qualquer tipo sensível (CPF, email, token) para garantir que ele **nunca vaze em logs** por acidente:

```go
type Secret string

func (s Secret) LogValue() slog.Value {
	return slog.StringValue("[REDACTED]")
}
```

---

## 5. Dockerfile Multi-Stage Profissional (\~15 MB)

Um `Dockerfile` de produção em Go compila o binário estático em uma imagem SDK e copia **apenas o executável** para uma imagem mínima (sem compilador, sem código-fonte, sem shell desnecessário, rodando como usuário não-root):

```dockerfile
# Stage 1: Build
FROM golang:1.23-alpine AS builder

WORKDIR /app

# Aproveita cache de camadas do Docker baixando dependências primeiro!
COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -ldflags="-s -w" -o /app/bin/api ./cmd/api

# Stage 2: Runtime mínimo
FROM alpine:3.20

RUN apk add --no-cache ca-certificates tzdata && \
    adduser -D -H -s /sbin/nologin appuser

USER appuser
WORKDIR /app

COPY --from=builder /app/bin/api /app/api

EXPOSE 8080
ENTRYPOINT ["/app/api"]
```

---

## 6. Exercício Prático (Desafio da Aula 5.2)

1. Implemente um pacote `internal/auth` com `HashPassword`, `CheckPassword` e `TokenManager` (`Generate` e `Verify`).
2. Escreva um teste unitário em `internal/auth/auth_test.go` garantindo que:
   * Uma senha hasheada valida corretamente com `CheckPassword`.
   * Um token gerado é validado corretamente com `Verify`.
   * Um token assinado com outro segredo ou expirado retorna `ErrInvalidToken`.
3. Crie um `Dockerfile` multi-stage para um dos seus mini-projetos e rode `docker build -t go-api:test .` + `docker images go-api:test` para ver o tamanho final!

### Perguntas para fixação (responda nas suas anotações!)

1. Por que `jwt.ParseWithClaims` precisa validar explicitamente o algoritmo (`SigningMethodHMAC` / `WithValidMethods`)?
2. Qual é a diferença entre HTTP `401 Unauthorized` e `403 Forbidden` em um middleware de Auth/RBAC?
3. Por que o `Dockerfile` copia `go.mod` e `go.sum` antes de copiar o resto do código (`COPY . .`)?