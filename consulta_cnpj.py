#!/usr/bin/env python3
"""
Automação de consulta de CNPJs na Receita Federal (via BrasilAPI).

O que este script faz, em ordem:
  1. Lê um ou mais CSVs com uma coluna "cnpj" (ex.: dados/crm-empresas.csv).
  2. Limpa cada CNPJ (só dígitos, completa zeros à esquerda até 14) e confere os
     dígitos verificadores. CNPJ inválido não gasta consulta: é marcado e pulado.
  3. Consulta a BrasilAPI (/api/cnpj/v1/{cnpj}) devagar, respeitando um intervalo
     entre chamadas e tentando de novo quando a API pede calma (erro 429) ou falha.
  4. Guarda SÓ dados da empresa no banco (sócios, e-mail e telefone são descartados).
  5. Compara com o que veio do CRM e marca "divergente" quando situação, UF,
     município ou razão social não batem.
  6. É incremental: na próxima execução, só reconsulta o que está mais velho que
     N dias (padrão 30). Assim a base fica "viva" sem repetir trabalho.

Banco de dados:
  - Sem configuração: um arquivo SQLite local (cnpj.db). Bom para testar.
  - Com a variável DATABASE_URL (Postgres, ex.: Supabase): grava online.
    A senha fica na variável de ambiente, NUNCA no código.

Uso:
  python consulta_cnpj.py importar dados/crm-empresas.csv --origem crm
  python consulta_cnpj.py consultar --limite 500
  python consulta_cnpj.py exportar saida.csv
  python consulta_cnpj.py resumo
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import random
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

API_BASE = os.environ.get("BRASILAPI_BASE", "https://brasilapi.com.br/api/cnpj/v1/")
USER_AGENT = "consulta-cnpj-automacao/1.0"

# Campos que vêm da Receita e que guardamos (só dados da empresa).
CAMPOS_RF = [
    "razao_social", "nome_fantasia", "situacao", "data_situacao", "motivo_situacao",
    "abertura", "cnae", "cnae_desc", "natureza", "cod_natureza", "porte",
    "capital_social", "matriz", "simples", "mei", "municipio", "uf",
]
# Campos comparados com o CRM para apontar divergência.
CAMPOS_COMPARA = ["razao_social", "situacao", "municipio", "uf"]
# No CRM a coluna "situacao" às vezes traz o setor (PRIVADO/PUBLICO/MISTA), que não é
# situação cadastral. Só comparamos quando o CRM traz um valor que a Receita usa.
SITUACOES_RF = {"ATIVA", "INAPTA", "BAIXADA", "SUSPENSA", "NULA"}


# Alguns cadastros têm e-mail digitado no nome fantasia. E-mail é dado de contato:
# apagamos qualquer valor que contenha um.
EMAIL_RE = re.compile(r"[\w.+-]+\s*@\s*[\w-]+(\.[\w-]+)*", re.I)


def sem_email(valor):
    return "" if isinstance(valor, str) and EMAIL_RE.search(valor) else valor


# ---------------------------------------------------------------- validação
def limpar_cnpj(valor: str) -> str:
    """Tira pontos/traços/barras e devolve 14 dígitos (completa zeros à esquerda,
    que o Excel costuma apagar). Devolve '' se não houver dígitos."""
    dig = "".join(ch for ch in str(valor or "") if ch.isdigit())
    if not dig or len(dig) > 14:
        return dig
    return dig.zfill(14)


def cnpj_valido(cnpj: str) -> bool:
    """Confere os 2 dígitos verificadores (regra oficial do CNPJ numérico)."""
    if len(cnpj) != 14 or not cnpj.isdigit() or cnpj == cnpj[0] * 14:
        return False

    def dv(base: str) -> str:
        pesos = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2][-len(base):]
        resto = sum(int(d) * p for d, p in zip(base, pesos)) % 11
        return "0" if resto < 2 else str(11 - resto)

    return cnpj[12] == dv(cnpj[:12]) and cnpj[13] == dv(cnpj[:13])


def cpf_valido(cpf: str) -> bool:
    d = cpf.zfill(11)
    if len(d) != 11 or not d.isdigit() or d == d[0] * 11:
        return False
    for n in (9, 10):
        t = sum(int(d[i]) * (n + 1 - i) for i in range(n))
        if (t * 10) % 11 % 10 != int(d[n]):
            return False
    return True


def parece_cpf(cnpj: str) -> bool:
    """CPF (pessoa física) que virou "CNPJ" ao ganhar zeros à esquerda.
    Regra: sem os zeros cabe em 11 dígitos, é um CPF válido e
      - ou não é um CNPJ válido,
      - ou é CNPJ válido mas o número da filial (posições 9-12) é > 0100,
        o que quase nunca acontece em CNPJ de verdade.
    Ex.: 00000151870551 é o CPF 001.518.705-51, não um CNPJ."""
    resto = cnpj.lstrip("0")
    if not resto or len(resto) > 11 or not cpf_valido(resto):
        return False
    return not cnpj_valido(cnpj) or int(cnpj[8:12]) > 100


def normalizar(txt: str) -> str:
    """Para comparar textos: sem acento, maiúsculo, sem pontuação, sem espaços duplicados.
    Ex.: "GCS Indústria Gráfica, Visual" == "GCS INDUSTRIA GRAFICA VISUAL"."""
    t = unicodedata.normalize("NFKD", str(txt or "")).encode("ascii", "ignore").decode()
    t = "".join(ch if ch.isalnum() else " " for ch in t.upper())
    return " ".join(t.split())


def normalizar_razao(txt: str) -> str:
    """Na razão social do MEI a Receita põe o começo do CNPJ na frente
    ("41.095.360 DANILO ...") e o CRM às vezes não. Tiramos esse número para comparar."""
    t = normalizar(txt).split()
    while t and t[0].isdigit():
        t.pop(0)
    return " ".join(t)


# ---------------------------------------------------------------- API
def _data_br(v) -> str:
    s = str(v or "")
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return f"{s[8:10]}/{s[5:7]}/{s[0:4]}"
    return s


def _sim_nao(v) -> str:
    return "" if v is None else ("Sim" if v else "Não")


def extrair_empresa(d: dict) -> dict:
    """Converte a resposta da BrasilAPI no nosso formato, descartando dados
    pessoais (qsa/sócios, e-mail, telefones)."""
    cnae = str(d.get("cnae_fiscal") or "").zfill(7) if d.get("cnae_fiscal") else ""
    mf = d.get("identificador_matriz_filial")
    return {k: sem_email(v) for k, v in {
        "razao_social": d.get("razao_social") or "",
        "nome_fantasia": d.get("nome_fantasia") or "",
        "situacao": d.get("descricao_situacao_cadastral") or "",
        "data_situacao": _data_br(d.get("data_situacao_cadastral")),
        "motivo_situacao": d.get("descricao_motivo_situacao_cadastral") or "",
        "abertura": _data_br(d.get("data_inicio_atividade")),
        "cnae": f"{cnae[:4]}-{cnae[4]}/{cnae[5:]}" if cnae else "",
        "cnae_desc": d.get("cnae_fiscal_descricao") or "",
        "natureza": d.get("natureza_juridica") or "",
        "cod_natureza": str(d.get("codigo_natureza_juridica") or ""),
        "porte": d.get("porte") or d.get("descricao_porte") or "",
        "capital_social": "" if d.get("capital_social") is None else str(d.get("capital_social")),
        "matriz": "" if mf is None else ("Sim" if int(mf) == 1 else "Não"),
        "simples": _sim_nao(d.get("opcao_pelo_simples")),
        "mei": _sim_nao(d.get("opcao_pelo_mei")),
        "municipio": d.get("municipio") or "",
        "uf": d.get("uf") or "",
    }.items()}


class ErroTemporario(Exception):
    """Falha que vale tentar de novo (rede, 429, 5xx)."""


def consultar_api(cnpj: str, timeout: int = 20) -> tuple[str, dict | None, str]:
    """Faz UMA chamada. Devolve (status, dados, mensagem).
    status: 'ok' | 'nao_encontrado'. Erros temporários viram ErroTemporario."""
    req = urllib.request.Request(API_BASE + cnpj,
                                 headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            corpo = resp.read(2_000_000)  # limite de 2 MB por resposta (defesa)
            dados = json.loads(corpo)
            if not isinstance(dados, dict) or not dados.get("cnpj"):
                raise ErroTemporario("resposta inesperada da API")
            return "ok", extrair_empresa(dados), ""
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return "nao_encontrado", None, "CNPJ não encontrado na Receita"
        if e.code == 400:
            return "nao_encontrado", None, "CNPJ recusado pela API (400)"
        raise ErroTemporario(f"HTTP {e.code}") from e
    except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError) as e:
        raise ErroTemporario(str(e)) from e


def consultar_com_retentativa(cnpj: str, tentativas: int = 5) -> tuple[str, dict | None, str]:
    espera = 2.0
    for n in range(1, tentativas + 1):
        try:
            return consultar_api(cnpj)
        except ErroTemporario as e:
            if n == tentativas:
                return "erro", None, f"falhou após {tentativas} tentativas: {e}"
            # "backoff exponencial": espera 2s, 4s, 8s... (+ um pouco de sorteio)
            time.sleep(espera + random.uniform(0, 1))
            espera = min(espera * 2, 60)
    return "erro", None, "sem resposta"


# ---------------------------------------------------------------- banco
SCHEMA = """
CREATE TABLE IF NOT EXISTS empresas (
  cnpj            TEXT PRIMARY KEY,
  origem          TEXT,              -- crm / credito / outra
  cnpj_valido     INTEGER,           -- 1 = dígitos conferem
  crm_dados       TEXT,              -- JSON com o que veio do CRM (só empresa)
  rf_dados        TEXT,              -- JSON com o que veio da Receita
  status          TEXT,              -- pendente | ok | divergente | nao_encontrado | invalido | erro
  divergencias    TEXT,              -- campos que não batem, separados por vírgula
  mensagem        TEXT,
  consultado_em   TEXT,              -- data/hora (UTC) da última consulta
  atualizado_em   TEXT
);
CREATE INDEX IF NOT EXISTS idx_empresas_status ON empresas(status);
CREATE INDEX IF NOT EXISTS idx_empresas_consultado ON empresas(consultado_em);
"""


class Banco:
    """Fala com SQLite (local) ou Postgres (online) usando os mesmos comandos."""

    def __init__(self, url: str | None, caminho_sqlite: str = "cnpj.db"):
        self.pg = bool(url)
        if self.pg:
            try:
                import psycopg  # instalado só quando for usar Postgres
            except ImportError:
                sys.exit("Para usar DATABASE_URL instale: pip install 'psycopg[binary]'")
            self.con = psycopg.connect(url, autocommit=False)
        else:
            self.con = sqlite3.connect(caminho_sqlite)
        self.ph = "%s" if self.pg else "?"
        cur = self.con.cursor()
        for cmd in filter(None, (c.strip() for c in SCHEMA.split(";"))):
            cur.execute(cmd)
        self.con.commit()

    def q(self, sql: str, params=()):
        cur = self.con.cursor()
        cur.execute(sql.replace("?", self.ph), params)
        return cur

    def upsert_importacao(self, linhas: list[tuple]):
        sql = ("INSERT INTO empresas (cnpj, origem, cnpj_valido, crm_dados, status, atualizado_em) "
               "VALUES (?,?,?,?,?,?) ON CONFLICT (cnpj) DO UPDATE SET "
               "origem=CASE WHEN empresas.origem LIKE '%' || excluded.origem || '%' THEN empresas.origem "
               "ELSE empresas.origem || '+' || excluded.origem END, "
               "cnpj_valido=excluded.cnpj_valido, "
               # Os dados do CRM têm prioridade; outra origem só preenche se estiver vazio.
               "crm_dados=CASE WHEN excluded.origem='crm' THEN excluded.crm_dados "
               "ELSE COALESCE(empresas.crm_dados, excluded.crm_dados) END, "
               "atualizado_em=excluded.atualizado_em")
        cur = self.con.cursor()
        cur.executemany(sql.replace("?", self.ph), linhas)
        self.con.commit()

    def salvar_consulta(self, cnpj, rf, status, diverg, msg, quando):
        self.q("UPDATE empresas SET rf_dados=?, status=?, divergencias=?, mensagem=?, "
               "consultado_em=?, atualizado_em=? WHERE cnpj=?",
               (json.dumps(rf, ensure_ascii=False) if rf else None, status, diverg, msg,
                quando, quando, cnpj))
        self.con.commit()


# ---------------------------------------------------------------- comandos
COLUNAS_PROIBIDAS = {"cpf", "email", "e-mail", "telefone", "celular", "socio", "socios",
                     "responsavel", "analista", "parecer"}


def importar(banco: Banco, caminho: str, origem: str, invalidos_csv: str | None = None) -> None:
    rel_f = open(invalidos_csv, "a", encoding="utf-8", newline="") if invalidos_csv else None
    relatorio = csv.writer(rel_f, delimiter=";") if rel_f else None
    if rel_f and rel_f.tell() == 0:
        relatorio.writerow(["cnpj_digitado", "codigo_crm", "origem"])
    with open(caminho, encoding="utf-8-sig", newline="") as f:
        amostra = f.read(4096)
        f.seek(0)
        sep = ";" if amostra.count(";") >= amostra.count(",") else ","
        leitor = csv.DictReader(f, delimiter=sep)
        if "cnpj" not in (leitor.fieldnames or []):
            sys.exit(f"{caminho}: não achei a coluna 'cnpj'. Colunas: {leitor.fieldnames}")
        proibidas = [c for c in leitor.fieldnames if c.lower() in COLUNAS_PROIBIDAS]
        if proibidas:
            print(f"Aviso: ignorando colunas com possível dado pessoal: {proibidas}")
        agora = datetime.now(timezone.utc).isoformat(timespec="seconds")
        lote, vistos, invalidos, cpfs = [], set(), 0, 0
        for linha in leitor:
            cnpj = limpar_cnpj(linha.get("cnpj"))
            if not cnpj or cnpj in vistos:
                continue
            if parece_cpf(cnpj):
                cpfs += 1  # pessoa física: dado pessoal, fica fora da base
                continue
            vistos.add(cnpj)
            ok = cnpj_valido(cnpj)
            if not ok:
                # Dígito verificador errado: não dá para consultar na Receita e pode ser
                # CPF digitado errado. Fica fora da base e vai para uma lista de correção.
                invalidos += 1
                if relatorio is not None:
                    relatorio.writerow([cnpj, linha.get("codigo", ""), origem])
                continue
            crm = {k: v for k, v in linha.items()
                   if k and k != "cnpj" and k.lower() not in COLUNAS_PROIBIDAS and sem_email(v) not in (None, "")}
            lote.append((cnpj, origem, int(ok), json.dumps(crm, ensure_ascii=False),
                         "pendente" if ok else "invalido", agora))
            if len(lote) >= 2000:
                banco.upsert_importacao(lote)
                lote = []
        if lote:
            banco.upsert_importacao(lote)
    # Quem já tinha sido consultado mantém o status antigo; só os novos entram como "pendente".
    if rel_f:
        rel_f.close()
    print(f"Importados {len(vistos) - invalidos} CNPJs de {caminho}. Ficaram de fora: "
          f"{invalidos} com dígito inválido e {cpfs} CPFs de pessoa física.")


def comparar(crm: dict, rf: dict) -> list[str]:
    diverg = []
    for campo in CAMPOS_COMPARA:
        f = normalizar_razao if campo == "razao_social" else normalizar
        a, b = f(crm.get(campo, "")), f(rf.get(campo, ""))
        if campo == "situacao" and a.split(" ")[0] not in SITUACOES_RF:
            continue
        if a and b and a != b:
            diverg.append(campo)
    return diverg


def consultar(banco: Banco, limite: int, intervalo: float, dias: int) -> None:
    corte = (datetime.now(timezone.utc) - timedelta(days=dias)).isoformat(timespec="seconds")
    # Prioridade: nunca consultados, depois erros, depois os mais antigos.
    linhas = banco.q(
        "SELECT cnpj, crm_dados FROM empresas WHERE cnpj_valido=1 AND "
        "(consultado_em IS NULL OR consultado_em < ? OR status='erro') "
        "ORDER BY CASE WHEN consultado_em IS NULL THEN 0 WHEN status='erro' THEN 1 ELSE 2 END, "
        "consultado_em LIMIT ?", (corte, limite)).fetchall()
    total = len(linhas)
    print(f"{total} CNPJs para consultar agora (intervalo de {intervalo}s entre chamadas).")
    cont = {"ok": 0, "divergente": 0, "nao_encontrado": 0, "erro": 0}
    for i, (cnpj, crm_json) in enumerate(linhas, 1):
        inicio = time.monotonic()
        status, rf, msg = consultar_com_retentativa(cnpj)
        diverg = []
        if status == "ok":
            diverg = comparar(json.loads(crm_json or "{}"), rf)
            if diverg:
                status = "divergente"
        quando = datetime.now(timezone.utc).isoformat(timespec="seconds")
        banco.salvar_consulta(cnpj, rf, status, ",".join(diverg), msg, quando)
        cont[status] += 1
        if i % 50 == 0 or i == total:
            print(f"  {i}/{total}  {cont}", flush=True)
        # Respeita o intervalo mínimo entre chamadas (educação com a API pública).
        resto = intervalo - (time.monotonic() - inicio)
        if resto > 0 and i < total:
            time.sleep(resto)


def exportar(banco: Banco, caminho: str) -> None:
    linhas = banco.q("SELECT cnpj, origem, status, divergencias, consultado_em, crm_dados, rf_dados "
                     "FROM empresas ORDER BY cnpj").fetchall()
    with open(caminho, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["cnpj", "origem", "status", "divergencias", "consultado_em"] + CAMPOS_RF)
        for cnpj, origem, status, div, quando, _crm, rf in linhas:
            d = json.loads(rf) if rf else {}
            w.writerow([cnpj, origem, status, div or "", quando or ""] + [d.get(c, "") for c in CAMPOS_RF])
    print(f"Exportadas {len(linhas)} linhas para {caminho}.")


def resumo(banco: Banco) -> None:
    for status, n in banco.q("SELECT status, COUNT(*) FROM empresas GROUP BY status ORDER BY 2 DESC"):
        print(f"  {status:<15} {n}")


def main(argv=None):
    p = argparse.ArgumentParser(description="Consulta de CNPJs na Receita Federal via BrasilAPI")
    p.add_argument("--sqlite", default="cnpj.db", help="arquivo SQLite (quando não há DATABASE_URL)")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("importar"); a.add_argument("csv"); a.add_argument("--origem", default="crm")
    a.add_argument("--invalidos", help="CSV onde anotar os CNPJs inválidos (para corrigir no CRM)")
    c = sub.add_parser("consultar")
    c.add_argument("--limite", type=int, default=500, help="máximo de CNPJs nesta rodada")
    c.add_argument("--intervalo", type=float, default=1.5, help="segundos entre chamadas")
    c.add_argument("--dias", type=int, default=30, help="reconsulta o que tiver mais de N dias")
    e = sub.add_parser("exportar"); e.add_argument("csv")
    sub.add_parser("resumo")
    args = p.parse_args(argv)

    url = os.environ.get("DATABASE_URL", "").strip()
    if os.environ.get("GITHUB_ACTIONS") and not url:
        # No robô do GitHub, sem banco online o resultado se perderia: falha de propósito.
        sys.exit("ERRO: o secret DATABASE_URL está vazio ou não existe no repositório.")
    print("Banco:", "Postgres online" if url else f"SQLite local ({args.sqlite})")
    banco = Banco(url or None, args.sqlite)
    if args.cmd == "consultar":
        total = banco.q("SELECT COUNT(*) FROM empresas").fetchone()[0]
        print(f"A tabela empresas tem {total} CNPJs.")
        if total == 0:
            sys.exit("ERRO: a tabela empresas está vazia. Importe o CSV antes de consultar.")
    if args.cmd == "importar":
        importar(banco, args.csv, args.origem, args.invalidos)
    elif args.cmd == "consultar":
        consultar(banco, args.limite, args.intervalo, args.dias)
    elif args.cmd == "exportar":
        exportar(banco, args.csv)
    resumo(banco)


if __name__ == "__main__":
    main()
