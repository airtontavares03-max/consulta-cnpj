-- =====================================================================
-- Painel de CNPJs lendo direto do Supabase.
-- Rode UMA vez no SQL Editor (pode rodar de novo sem problema).
-- =====================================================================

-- 1) Colunas "prontas" para busca e lista. São calculadas sozinhas a partir do JSON
--    (GENERATED ... STORED): o robô continua gravando igual e elas se atualizam.
ALTER TABLE empresas
  ADD COLUMN IF NOT EXISTS razao_social TEXT GENERATED ALWAYS AS
    (COALESCE(NULLIF(rf_dados::jsonb->>'razao_social',''), crm_dados::jsonb->>'razao_social')) STORED,
  ADD COLUMN IF NOT EXISTS segmento TEXT GENERATED ALWAYS AS (crm_dados::jsonb->>'segmento') STORED,
  ADD COLUMN IF NOT EXISTS municipio TEXT GENERATED ALWAYS AS
    (COALESCE(NULLIF(rf_dados::jsonb->>'municipio',''), crm_dados::jsonb->>'municipio')) STORED,
  ADD COLUMN IF NOT EXISTS uf TEXT GENERATED ALWAYS AS
    (COALESCE(NULLIF(rf_dados::jsonb->>'uf',''), crm_dados::jsonb->>'uf')) STORED,
  ADD COLUMN IF NOT EXISTS situacao TEXT GENERATED ALWAYS AS
    (COALESCE(NULLIF(rf_dados::jsonb->>'situacao',''), crm_dados::jsonb->>'situacao')) STORED;

-- 2) Tabela da Base de Crédito (os campos de crédito ficam separados dos do CRM).
CREATE TABLE IF NOT EXISTS credito (
  cnpj TEXT PRIMARY KEY, razao_social TEXT, motivo TEXT, detalhe TEXT, origem TEXT,
  status_credito TEXT, data_parecer TEXT, cnae_desc TEXT, segmento TEXT, municipio TEXT,
  uf TEXT, restritivo TEXT, qtd_restricao TEXT, valor_restricao TEXT, qtd_veiculos TEXT
);
ALTER TABLE credito ENABLE ROW LEVEL SECURITY;

-- 3) Segurança: só quem fez login (authenticated) pode LER. Ninguém grava pelo painel.
--    O visitante anônimo (anon) não enxerga nada.
DROP POLICY IF EXISTS "leitura para usuarios logados" ON empresas;
CREATE POLICY "leitura para usuarios logados" ON empresas FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "leitura para usuarios logados" ON credito;
CREATE POLICY "leitura para usuarios logados" ON credito FOR SELECT TO authenticated USING (true);
REVOKE ALL ON empresas, credito FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON empresas, credito FROM authenticated;
GRANT SELECT ON empresas, credito TO authenticated;

-- 4) Visões que o painel lê. security_invoker = true faz a visão respeitar o RLS acima
--    (sem isso, uma visão leria tudo com o poder do dono, furando a segurança).
CREATE OR REPLACE VIEW painel_crm WITH (security_invoker = true) AS
SELECT cnpj, razao_social, segmento, municipio, uf, situacao, consultado_em,
       CASE status WHEN 'invalido' THEN 'bad' WHEN 'ok' THEN 'ok' WHEN 'divergente' THEN 'div'
                   WHEN 'nao_encontrado' THEN 'nf' ELSE 'pend' END AS st
FROM empresas WHERE origem LIKE '%crm%';

CREATE OR REPLACE VIEW painel_cred WITH (security_invoker = true) AS
SELECT c.cnpj, COALESCE(e.razao_social, c.razao_social) AS razao_social, c.motivo, c.detalhe,
       c.segmento, c.origem, COALESCE(e.uf, c.uf) AS uf, e.consultado_em,
       CASE e.status WHEN 'invalido' THEN 'bad' WHEN 'ok' THEN 'ok' WHEN 'divergente' THEN 'ok'
                     WHEN 'nao_encontrado' THEN 'nf' ELSE 'pend' END AS st
FROM credito c LEFT JOIN empresas e ON e.cnpj = c.cnpj;

CREATE OR REPLACE VIEW painel_crm_resumo WITH (security_invoker = true) AS
SELECT st, COUNT(*)::int AS n FROM painel_crm GROUP BY st;

CREATE OR REPLACE VIEW painel_cred_resumo WITH (security_invoker = true) AS
SELECT motivo, st, COUNT(*)::int AS n FROM painel_cred GROUP BY motivo, st;

CREATE OR REPLACE VIEW painel_detalhe WITH (security_invoker = true) AS
SELECT e.cnpj, e.status, e.divergencias, e.consultado_em, e.crm_dados, e.rf_dados,
       to_jsonb(c) - 'cnpj' AS cred_dados
FROM empresas e LEFT JOIN credito c ON c.cnpj = e.cnpj;

REVOKE ALL ON painel_crm, painel_cred, painel_crm_resumo, painel_cred_resumo, painel_detalhe FROM anon;
GRANT SELECT ON painel_crm, painel_cred, painel_crm_resumo, painel_cred_resumo, painel_detalhe TO authenticated;
