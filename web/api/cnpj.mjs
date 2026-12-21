// Consulta de CNPJ pelo próprio site (/api/cnpj?c=00000000000191).
// Por que existe: extensões do navegador e firewalls de empresa costumam bloquear
// brasilapi.com.br. Pelo próprio domínio do painel, a consulta passa.
// Segurança:
//  - Só responde a quem está logado no painel (token de sessão do Supabase válido),
//    para o site não virar um "proxy aberto" que qualquer um usaria.
//  - Aceita só um CNPJ de 14 caracteres válido (dígitos verificadores conferidos).
//  - Devolve só dados da EMPRESA: sócios (qsa), e-mails e telefones são descartados.
//  - Tempo limite e tamanho máximo de resposta, para não travar nem gastar à toa.

const SB_URL = 'https://phynwasvovspetnrhcec.supabase.co';
// Chave publishable: é pública por natureza (a mesma que está em config.js).
const SB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_ZLT_8u4e2-CHBUu99wXX7w_CLSCUz2z';
const API = 'https://brasilapi.com.br/api/cnpj/v1/';
const MAX_BYTES = 512 * 1024;

// Campos da BrasilAPI que o painel usa. Qualquer outro campo é descartado.
const CAMPOS = [
  'cnpj', 'razao_social', 'nome_fantasia', 'descricao_situacao_cadastral', 'data_situacao_cadastral',
  'descricao_motivo_situacao_cadastral', 'data_inicio_atividade', 'cnae_fiscal', 'cnae_fiscal_descricao',
  'natureza_juridica', 'codigo_natureza_juridica', 'porte', 'descricao_porte', 'capital_social',
  'identificador_matriz_filial', 'opcao_pelo_simples', 'opcao_pelo_mei', 'descricao_tipo_de_logradouro',
  'logradouro', 'numero', 'complemento', 'bairro', 'cep', 'municipio', 'uf',
];
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' },
});

function cnpjValido(c) {
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false;
  const v = [...c].map(ch => ch.charCodeAt(0) - 48); // regra oficial, vale também p/ CNPJ alfanumérico
  const dv = n => { let s = 0, p = 2; for (let i = n - 1; i >= 0; i--) { s += v[i] * p; p = p === 9 ? 2 : p + 1; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return dv(12) === v[12] && dv(13) === v[13];
}

async function logado(auth) {
  const m = /^Bearer\s+([A-Za-z0-9._-]{20,4096})$/.exec(auth || '');
  if (!m) return false;
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${m[1]}` }, signal: ctl.signal });
    return r.ok;
  } catch { return false; } finally { clearTimeout(to); }
}

export default {
  async fetch(request) {
    if (request.method !== 'GET') return json(405, { erro: 'Método não permitido.' });
    if (!(await logado(request.headers.get('authorization')))) return json(401, { erro: 'Entre na base online para consultar.' });

    const c = String(new URL(request.url).searchParams.get('c') || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (!cnpjValido(c)) return json(400, { erro: 'CNPJ inválido.' });

    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
    try {
      const r = await fetch(API + c, { headers: { Accept: 'application/json', 'User-Agent': 'painel-consulta-cnpj/1.0' }, signal: ctl.signal });
      if (r.status === 404) return json(404, { erro: 'CNPJ não encontrado na Receita Federal.' });
      if (r.status === 429) return json(429, { erro: 'Muitas consultas seguidas. Aguarde um minuto.' });
      if (!r.ok) return json(502, { erro: `A BrasilAPI respondeu com erro ${r.status}.` });
      const txt = await r.text();
      if (txt.length > MAX_BYTES) return json(502, { erro: 'Resposta grande demais da BrasilAPI.' });
      const d = JSON.parse(txt);
      if (!d || typeof d !== 'object' || !d.cnpj) return json(502, { erro: 'Resposta inesperada da BrasilAPI.' });
      const out = {};
      for (const k of CAMPOS) {
        let v = d[k];
        if (v == null || typeof v === 'object') continue;
        if (typeof v === 'string' && EMAIL.test(v)) v = '';
        out[k] = v;
      }
      return json(200, out);
    } catch (e) {
      return json(504, { erro: e.name === 'AbortError' ? 'A BrasilAPI demorou demais.' : 'Não consegui falar com a BrasilAPI.' });
    } finally { clearTimeout(to); }
  },
};
