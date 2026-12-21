# Automação de consulta de CNPJs (Receita Federal via BrasilAPI)

## A ideia em 1 minuto
```
 CSV do CRM / Crédito ──► importar ──► BANCO (online) ◄── consultar (robô diário) ◄── BrasilAPI ◄── Receita
                                            │
                                            └──► painel cnpj-consulta.html / exportar CSV
```
- **importar**: coloca os CNPJs no banco, já limpos (14 dígitos) e com o dígito verificador conferido.
  CNPJ inválido nem chega a gastar consulta.
- **consultar**: pergunta à BrasilAPI um CNPJ por vez, com pausa de 1,5 s entre chamadas.
  Se a API responder "calma" (erro 429) ou cair, espera 2 s, 4 s, 8 s… e tenta de novo.
- **base viva**: cada CNPJ guarda a data da última consulta. O robô só reconsulta o que passou
  de N dias (45 no robô). Assim a base se mantém atualizada sem repetir trabalho.
- **divergência**: se razão social, situação, município ou UF da Receita não batem com o CRM,
  o CNPJ fica com status `divergente` e a lista dos campos.

## Status possíveis
| status | significado |
|---|---|
| pendente | ainda não consultado |
| ok | Receita confere com o CRM |
| divergente | algum campo difere (ver coluna `divergencias`) |
| nao_encontrado | a Receita não tem esse CNPJ |
| invalido | dígito verificador errado, nem consultamos |
| erro | a API falhou 5 vezes; será tentado de novo na próxima rodada |

## Testar no seu computador (sem banco online)
```bash
python consulta_cnpj.py importar ../dados/crm-empresas.csv --origem crm --invalidos invalidos.csv
python consulta_cnpj.py importar ../dados/credito-desqualificados.csv --origem credito
python consulta_cnpj.py consultar --limite 20        # só 20, para ver funcionando
python consulta_cnpj.py exportar resultado.csv
```
Isso cria o arquivo `cnpj.db` (SQLite) na pasta.

## Ligar o banco online
Basta definir a variável `DATABASE_URL` (endereço do Postgres, com usuário e senha) e
instalar `pip install -r requirements.txt`. Os mesmos comandos passam a gravar online.

## Passo a passo do Supabase (banco online grátis)
1. Crie a conta em supabase.com (pode entrar com o GitHub) e clique em **New project**.
   Região: **South America (São Paulo)**. Guarde a senha do banco num gerenciador de senhas.
2. No menu **SQL Editor**, cole o conteúdo de `supabase_schema.sql` e clique em **Run**.
3. Clique em **Connect** (topo da página) → aba **Connection string** → escolha
   **Session pooler** (o GitHub não fala IPv6, por isso não use a "Direct connection").
   Copie o endereço e troque `[YOUR-PASSWORD]` pela senha do passo 1.
3b. **Carregar os CNPJs**: no **Table Editor**, abra a tabela `empresas` → **Insert → Import data from CSV**
   e envie o arquivo `importar-supabase.csv` (gerado pelo comando `importar`; não fica no GitHub
   porque é dado de clientes). Confira que as colunas batem e clique em **Import**.
4. No repositório do GitHub: **Settings → Secrets and variables → Actions → New repository secret**,
   nome `DATABASE_URL`, valor = o endereço do passo 3. Nunca cole esse endereço no chat nem no código.
5. Em **Actions → Atualizar base de CNPJs → Run workflow** você roda na hora; depois ele roda sozinho.

Plano grátis do Supabase: 500 MB (a base inteira deve ocupar ~150 MB). Projetos grátis
pausam após 7 dias sem uso; o robô diário grava todo dia, o que deve manter o projeto ativo.

## Painel lendo a base online
1. No SQL Editor do Supabase, rode `supabase_painel.sql`. Ele cria a tabela `credito`, as visões
   do painel e a regra "só quem fez login lê". Ninguém grava pelo painel; só o robô grava.
2. **Table Editor → credito → Insert → Import data from CSV**: envie `credito-supabase.csv`.
3. **Authentication → Sign In / Providers**: desligue **Allow new users to sign up**
   (assim só entra quem você cadastrar).
4. **Authentication → Users → Add user → Create new user**: e-mail e senha de cada pessoa,
   com **Auto Confirm User** marcado.
5. **Project Settings → API Keys**: copie a chave **publishable** (`sb_publishable_...`).
   Ela é pública por natureza: quem protege os dados é o login + RLS. **Nunca** use a chave
   `secret`/`service_role` no painel (o painel recusa se você tentar).
6. Abra `cnpj-consulta.html` no navegador (duplo clique no arquivo), clique em
   **Entrar na base online** e informe e-mail, senha e, na primeira vez, a chave publishable.

## Quanto tempo leva
- São ~80.550 CNPJs únicos (CRM + crédito; 5.802 do crédito também estão no CRM).
- A 1,5 s por consulta: **~34 horas** para a primeira passada completa.
- O robô diário consulta 1.800 por dia (~45 min). A primeira carga é mais rápida rodando
  no seu computador durante uma noite/fim de semana; depois o robô só mantém.

## Segurança (o que foi pensado)
1. **Sem dado pessoal**: da resposta da Receita descartamos sócios (QSA), e-mail e telefones.
   Na importação, colunas como cpf, email, telefone, responsável e parecer são ignoradas.
2. **Senha fora do código**: a conexão vem da variável `DATABASE_URL`; no GitHub ela fica em
   *Settings → Secrets*, que ninguém consegue ler depois de salvo. `.gitignore` impede subir
   `.env`, `.db` e `.csv` por engano.
3. **Banco fechado por padrão**: `supabase_schema.sql` liga o RLS sem nenhuma política,
   então a chave pública não lê nem grava nada. Leitura só será liberada para usuários logados.
4. **Defesas na API**: tempo limite de 20 s, resposta limitada a 2 MB, validação do JSON,
   retentativa com espera crescente e pausa entre chamadas para não ser bloqueado.
5. **Robô com permissão mínima**: o workflow só lê o repositório e nunca roda duas vezes junto.

## Painel na internet (pasta `web/`)
O painel fica em `web/` e é publicado pela **Vercel**, ligada a este repositório: cada commit
no `main` vira uma nova versão no ar em ~1 minuto. A Vercel serve **só** a pasta `web/`
(Root Directory), então o robô, os SQL e qualquer arquivo fora dela nunca vão para o site.

- `index.html`, `style.css`, `app.js`: o painel (HTML/CSS/JS puros, sem build)
- `fonts/`: fontes Inter e Space Grotesk servidas pelo próprio site (nada de Google Fonts)
- `api/cnpj.mjs`: função da Vercel que faz o **Consultar** pelo próprio site (`/api/cnpj?c=...`),
  porque extensões e firewalls de empresa costumam bloquear brasilapi.com.br. Só responde a quem
  está logado (confere o token no Supabase), aceita só CNPJ válido e devolve só dados da empresa
  (sem sócios, e-mail ou telefone). Sem login, o painel consulta a BrasilAPI direto.
  **O resultado é salvo na base** com a mesma regra do robô (status, divergências, data). Quem grava
  é a função, com a chave secreta guardada só na variável `SUPABASE_SECRET_KEY` da Vercel
  (Settings → Environment Variables, marcada como Sensitive). O navegador não envia dados para
  gravar e continua sem permissão de escrita no banco (RLS). A função só atualiza CNPJs que já
  existem na base; não cria linhas novas.
- `vercel.json`: cabeçalhos de segurança
  - **CSP**: o navegador só aceita código do próprio site e só conversa com
    `phynwasvovspetnrhcec.supabase.co` (login e dados) e `brasilapi.com.br` (Consultar)
  - **frame-ancestors / X-Frame-Options**: ninguém consegue embutir o painel em outro site
  - **Referrer-Policy, HSTS, nosniff, Permissions-Policy**, e `noindex` para o Google não listar
- `config.js`: a chave *publishable* do Supabase. Ela é pública por natureza (só identifica
  o projeto), então pode ficar no site; o login pede só e-mail e senha. Os dados continuam
  protegidos pelo login + RLS (sem login o banco não devolve nada, cadastro público desligado).
  Nunca coloque ali a chave secret/service_role: o painel recusa.

## Arquivos
- `web/`: o painel publicado na Vercel
- `consulta_cnpj.py`: o programa (Python puro; psycopg só para o banco online)
- `supabase_schema.sql`: cria a tabela online com segurança
- `.github/workflows/atualizar-cnpjs.yml`: o robô diário no GitHub Actions
- `requirements.txt`, `.gitignore`
