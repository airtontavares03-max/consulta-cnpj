-- Rode UMA vez no "SQL Editor" do Supabase (ou de qualquer Postgres).
-- Cria a tabela e liga a segurança por linha (RLS).

CREATE TABLE IF NOT EXISTS empresas (
  cnpj            TEXT PRIMARY KEY,
  origem          TEXT,
  cnpj_valido     INTEGER,
  crm_dados       TEXT,
  rf_dados        TEXT,
  status          TEXT,
  divergencias    TEXT,
  mensagem        TEXT,
  consultado_em   TEXT,
  atualizado_em   TEXT
);
CREATE INDEX IF NOT EXISTS idx_empresas_status ON empresas(status);
CREATE INDEX IF NOT EXISTS idx_empresas_consultado ON empresas(consultado_em);

-- Segurança: com RLS ligado e NENHUMA política, ninguém lê nem grava pela API pública
-- (chave "anon"). Só o robô, que conecta direto ao banco com usuário e senha, grava.
ALTER TABLE empresas ENABLE ROW LEVEL SECURITY;

-- Quando o painel for ler do banco, libere SÓ leitura para usuários logados:
-- CREATE POLICY "leitura para usuarios logados" ON empresas
--   FOR SELECT TO authenticated USING (true);
