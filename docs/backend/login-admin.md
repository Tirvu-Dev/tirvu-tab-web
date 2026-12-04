# Rota que falta: `POST Login/ValidarUsuario`

> **Código pronto em [`t-credentials/`](t-credentials/)**: `loginAdminRepository.js`
> (a consulta) e `loginAdminRoute.js` (a rota + espera progressiva por IP). Escritos
> sem o repositório em mãos, seguindo o que o vault registra do t-credentials
> (Node + Express + mysql2). Dois pontos marcados `AJUSTAR` dependem de como a
> conexão por tenant é obtida aí; o resto é independente disso.
>
> Sondado em 22/08/2026: o t-credentials responde **só** `api/Login/login` (o do
> colaborador, CPF + senha). Nenhuma rota administrativa em 11 nomes testados.

O painel de cadastro de biometria do coletor precisa autenticar um **usuário do
TirvuAdm** (e-mail + senha contra `tab_adm_usuario`). Essa rota **não existe** hoje.

Medido em 22/08/2026 contra `https://tab.tirvumais.com.br/api` — todas 404:

```
Login/login          Login/loginUsuario   Login/LoginUsuario   Usuario/login
Usuarios/login       Login/loginAdm       Login/autenticar     Acesso/login
Auth/login           Login/validarUsuario Login/ValidarUsuario
```

Também não respondem: `login.`, `auth.`, `tirvulogin.tirvumais.com.br`.
E `adm.tirvumais.com.br` devolve **500 em qualquer rota** — é o `ConexaoRepository`
estourando sem os headers de identidade, coerente com o fato de o TirvuAdm não ter
autenticação de servidor.

O app já está pronto: `services/Api.tsx → Api.admin.login`. No dia em que a rota
subir **no mesmo host das demais chamadas**, o painel autentica sem tocar em nada
no cliente.

---

## Contrato

### Requisição
```
POST {API}/Login/ValidarUsuario
Header: Hash: <hash_user do tenant>      ← mesmo header do ValidarHash
Content-Type: application/json

{ "email": "fulano@empresa.com.br", "senha": "..." }
```

O `Hash` resolve **em qual das ~1080 bases** procurar. Sem ele não há como saber
de que empresa é o usuário — e é o mesmo mecanismo que o resto do Tab já usa.

### Resposta — 200 (credenciais corretas)
```json
{
  "id_adm_usuario": 42,
  "id_adm_usuario_tipo": 3,
  "nome": "Fulano de Tal",
  "email": "fulano@empresa.com.br"
}
```

### Resposta — 401 (não confere)
```json
{ "mensagem": "E-mail ou senha inválidos" }
```

O app já lê `mensagem` (é a chave de erro padrão do ecossistema) e trata 404 com
mensagem própria, para o fiscal não ficar meia hora conferindo a senha quando o
problema é a rota não existir.

---

## O SQL

```sql
SELECT id_adm_usuario,
       id_adm_usuario_tipo,
       nome,
       email
  FROM tab_adm_usuario
 WHERE email = @email
   AND senha = @senha
   AND ativo = 'S'
 LIMIT 1;
```

⚠️ **Confirmar o nome da tabela.** A nota [[Usuários]] do vault registra
`tab_adm_usuario` (singular); o pedido veio como `tab_adm_usuarios` (plural).
Conferir antes de implementar. Também confirmar se a coluna de ativação é `ativo`
e se o valor é `'S'` — se não houver, remover a condição.

### Injeção de SQL — o que exatamente proteger

**Parâmetro, nunca interpolação.** O e-mail vem de um formulário num tablet exposto
ao público: concatenar na string é entregar a base.

```csharp
// ✅
cmd.CommandText = "SELECT ... WHERE email = @email AND senha = @senha ...";
cmd.Parameters.AddWithValue("@email", email);
cmd.Parameters.AddWithValue("@senha", senha);

// ❌ NUNCA
cmd.CommandText = $"SELECT ... WHERE email = '{email}' AND senha = '{senha}'";
```

Isso vale mesmo "sabendo" que o campo é e-mail: validação de formato no cliente não
é defesa — o atacante fala direto com a API.

Complementos que valem o esforço:
- **`LIMIT 1` + leitura de UMA linha.** Sem ele, um `email` que casasse com várias
  linhas deixaria a escolha ao acaso. É o mesmo erro do `LIKE '%login'` que fez o
  T-Client lançar ponto na pessoa errada (ver [[Identificação do Colaborador]]).
- **Sem `SELECT *`.** Colunas nomeadas: as ~1080 bases têm *schema drift*, e `*`
  traz coluna a mais/a menos conforme a base.
- **Mesma resposta para e-mail inexistente e senha errada.** Mensagens diferentes
  transformam o endpoint num oráculo de "esse e-mail existe".
- **Rate limit / bloqueio por tentativas no servidor.** O app já faz espera
  progressiva local (`services/AdminAuth.ts`), mas isso protege só quem passa pelo
  app — a API está aberta a quem chamar direto.

### 🔴 As senhas estão em texto puro

A nota [[Autenticação e Sessão]] do vault registra que a autenticação do ecossistema
compara **senha em texto puro** (`AuthRepository` do TirvuLogin: "texto puro +
`UCASE`"), e que a recuperação de senha é um humano lendo ou sobrescrevendo o campo.

O SQL acima segue esse formato porque é o que existe. Se um dia entrar hash, esta
rota muda junto — e é um bom lugar para começar, por ser nova e ter um único
consumidor.

---

## Onde o app usa

| Arquivo | Papel |
|---|---|
| `services/Api.tsx → Api.admin.login` | monta a chamada (único ponto a ajustar se o contrato mudar) |
| `services/AdminAuth.ts` | sessão em memória, TTL de 5 min, espera progressiva |
| `components/biometria/BiometriaOffcanvas.tsx` | o formulário e o painel |

## Alternativa, se a rota demorar

O T-ARC já tem `Login/login` (CPF + senha do colaborador) e
`Colaborador/validaEncarregado?codigoColaborador=&codigoCliente=`, que confirma se a
pessoa é o encarregado **daquele posto**. Dá para trocar o gate para isso sem
backend novo — só mexendo em `Api.admin.login` e no rótulo do formulário.
