// Consulta de CNPJ pelo próprio site (/api/cnpj?c=00000000000191).
// Por que existe: extensões do navegador e firewalls de empresa costumam bloquear
// brasilapi.com.br. Pelo próprio domínio do painel, a consulta passa.
// Segurança:
//  - Só responde a quem está logado no painel (token de sessão do Supabase válido),
//    para o site não virar um "proxy aberto" que qualquer um usaria.
//  - Aceita só um CNPJ de 14 caracteres válido (dígitos verificadores conferidos).
//  - Devolve só dados da EMPRESA: sócios (qsa), e-mails e telefones são descartados.
//  - Tempo limite e tamanho máximo de resposta, para não travar nem gastar à toa.
//  - Grava o resultado no Supabase (mesma lógica do robô) usando a chave SECRETA, que fica
//    só na variável de ambiente SUPABASE_SECRET_KEY da Vercel, nunca no navegador. O navegador
//    não envia dados para gravar: quem busca na Receita e grava é este servidor.

const SB_URL = 'https://phynwasvovspetnrhcec.supabase.co';
// Chave publishable: é pública por natureza (a mesma que está em config.js).
const SB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_ZLT_8u4e2-CHBUu99wXX7w_CLSCUz2z';
const SB_SECRET = process.env.SUPABASE_SECRET_KEY || '';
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

// ---- mesma lógica do robô (consulta_cnpj.py) ----
const CAMPOS_COMPARA = ['razao_social', 'situacao', 'municipio', 'uf'];
const SITUACOES_RF = new Set(['ATIVA', 'INAPTA', 'BAIXADA', 'SUSPENSA', 'NULA']);
const normalizar = t => String(t ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x00-\x7F]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
const normalizarRazao = t => { const p = normalizar(t).split(' '); while (p.length && /^\d+$/.test(p[0])) p.shift(); return p.join(' '); };
const dataBr = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v || ''); };
const simNao = v => v == null ? '' : (v ? 'Sim' : 'Não');
const semEmail = v => (typeof v === 'string' && EMAIL.test(v)) ? '' : v;
function extrairEmpresa(d) { // igual a extrair_empresa() do robô
  const cnae = d.cnae_fiscal ? String(d.cnae_fiscal).padStart(7, '0') : '';
  const mf = d.identificador_matriz_filial;
  const o = {
    razao_social: d.razao_social || '', nome_fantasia: d.nome_fantasia || '',
    situacao: d.descricao_situacao_cadastral || '', data_situacao: dataBr(d.data_situacao_cadastral),
    motivo_situacao: d.descricao_motivo_situacao_cadastral || '', abertura: dataBr(d.data_inicio_atividade),
    cnae: cnae ? `${cnae.slice(0, 4)}-${cnae[4]}/${cnae.slice(5)}` : '', cnae_desc: d.cnae_fiscal_descricao || '',
    natureza: d.natureza_juridica || '', cod_natureza: String(d.codigo_natureza_juridica ?? ''),
    porte: d.porte || d.descricao_porte || '', capital_social: d.capital_social == null ? '' : String(d.capital_social),
    matriz: mf == null ? '' : (+mf === 1 ? 'Sim' : 'Não'), simples: simNao(d.opcao_pelo_simples), mei: simNao(d.opcao_pelo_mei),
    municipio: d.municipio || '', uf: d.uf || '',
  };
  for (const k in o) o[k] = semEmail(o[k]);
  return o;
}
function comparar(crm, rf) {
  const div = [];
  for (const c of CAMPOS_COMPARA) {
    const f = c === 'razao_social' ? normalizarRazao : normalizar;
    const a = f(crm[c]), b = f(rf[c]);
    if (c === 'situacao' && !SITUACOES_RF.has(a.split(' ')[0])) continue;
    if (a && b && a !== b) div.push(c);
  }
  return div;
}
async function sbAdmin(path, opts = {}) {
  const h = { apikey: SB_SECRET, 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (SB_SECRET.startsWith('eyJ')) h.Authorization = `Bearer ${SB_SECRET}`; // chave antiga service_role
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 8000);
  try { return await fetch(`${SB_URL}/rest/v1/${path}`, { ...opts, headers: h, signal: ctl.signal }); } finally { clearTimeout(to); }
}
// Grava o resultado só se o CNPJ já existe na base (não cria linhas novas).
async function gravar(c, d, naoEncontrado) {
  if (!SB_SECRET) return { gravado: false, motivo: 'sem_chave' };
  try {
    const r = await sbAdmin(`empresas?cnpj=eq.${c}&select=crm_dados`);
    if (!r.ok) return { gravado: false, motivo: `erro_${r.status}` };
    const linhas = await r.json();
    if (!linhas.length) return { gravado: false, motivo: 'fora_da_base' };
    let crm = {}; try { crm = JSON.parse(linhas[0].crm_dados || '{}') || {}; } catch {}
    const rf = naoEncontrado ? null : extrairEmpresa(d);
    const div = rf ? comparar(crm, rf) : [];
    const status = naoEncontrado ? 'nao_encontrado' : (div.length ? 'divergente' : 'ok');
    const quando = new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
    const u = await sbAdmin(`empresas?cnpj=eq.${c}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
      rf_dados: rf ? JSON.stringify(rf) : null, status, divergencias: div.join(','),
      mensagem: naoEncontrado ? 'CNPJ não encontrado (consulta manual)' : '', consultado_em: quando, atualizado_em: quando,
    }) });
    if (!u.ok) return { gravado: false, motivo: `erro_${u.status}` };
    return { gravado: true, status, divergencias: div.join(','), consultado_em: quando };
  } catch { return { gravado: false, motivo: 'erro_rede' }; }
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
      if (r.status === 404) return json(404, { erro: 'CNPJ não encontrado na Receita Federal.', ...(await gravar(c, null, true)) });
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
      return json(200, { dados: out, ...(await gravar(c, d, false)) });
    } catch (e) {
      return json(504, { erro: e.name === 'AbortError' ? 'A BrasilAPI demorou demais.' : 'Não consegui falar com a BrasilAPI.' });
    } finally { clearTimeout(to); }
  },
};
