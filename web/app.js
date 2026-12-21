{
const API='https://brasilapi.com.br/api/cnpj/v1/';

// ---------- base online (Supabase) ----------
// Só vai no navegador a chave PÚBLICA (publishable/anon). Quem protege os dados é o RLS do banco:
// sem login, o banco não devolve nenhuma linha. Nunca use aqui a chave secret/service_role.
const SB_URL='https://phynwasvovspetnrhcec.supabase.co';
// A chave publishable fica fixa em config.js (é pública por natureza). Se alguém colocar ali
// uma chave secreta por engano, chaveSegura() recusa e o painel não a usa.
const SB_KEY=String((window.PAINEL_CONFIG||{}).supabasePublishableKey||'').trim();
const SB_KEY_ERR=chaveSegura(SB_KEY);
const sb={key:SB_KEY_ERR?'':SB_KEY,s:null};
try{localStorage.removeItem('sb-key')}catch(e){}
try{sb.s=JSON.parse(sessionStorage.getItem('sb-sess')||'null')}catch(e){sb.s=null}
const isOnline=()=>!!(sb.s&&sb.key);
function chaveSegura(k){
  k=String(k||'').trim();
  if(/^sb_secret_/i.test(k))return 'Essa é a chave SECRETA. Ela nunca pode ir para o navegador: use a chave publishable.';
  if(/^eyJ/.test(k)){try{const p=JSON.parse(atob(k.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));if(p.role!=='anon')return 'Essa chave não é a pública (anon). Use a chave publishable.'}catch(e){return 'Chave em formato desconhecido.'}return ''}
  return /^sb_publishable_[A-Za-z0-9_-]+$/.test(k)?'':'O painel está sem a chave publishable do Supabase (arquivo config.js).';
}
function guardarSessao(d){
  sb.s={a:d.access_token,r:d.refresh_token,exp:Date.now()+(d.expires_in||3600)*1000-60000,email:d.user&&d.user.email||''};
  sessionStorage.setItem('sb-sess',JSON.stringify(sb.s));
}
async function sbAuth(grant,body){
  const res=await fetch(`${SB_URL}/auth/v1/token?grant_type=${grant}`,{method:'POST',headers:{apikey:sb.key,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const d=await res.json().catch(()=>({}));
  if(!res.ok){
    // Mostra o motivo exato que o Supabase devolveu (ajuda a descobrir o que está errado).
    const why=String(d.msg||d.message||d.error_description||d.error||d.hint||'').slice(0,160);
    const base=res.status===400?'E-mail ou senha incorretos, ou usuário não confirmado.':res.status===401?'O Supabase não aceitou a chave publishable.':`O Supabase respondeu com erro ${res.status}.`;
    throw new Error(base+(why?` Resposta do Supabase: "${why}"`:''));
  }
  guardarSessao(d);
}
function sair(msg){
  const a=sb.s&&sb.s.a;sb.s=null;sessionStorage.removeItem('sb-sess');remote.cache={};
  if(a)fetch(`${SB_URL}/auth/v1/logout`,{method:'POST',headers:{apikey:sb.key,Authorization:'Bearer '+a}}).catch(()=>{});
  if(msg)toast(msg,6000);render();
}
async function sbGet(path,{count=false}={}){
  if(!isOnline())throw new Error('offline');
  if(Date.now()>sb.s.exp){try{await sbAuth('refresh_token',{refresh_token:sb.s.r})}catch(e){sair('Sua sessão expirou. Entre de novo.');throw e}}
  const h={apikey:sb.key,Authorization:'Bearer '+sb.s.a,Accept:'application/json'};if(count)h.Prefer='count=exact';
  const ctl=new AbortController(),to=setTimeout(()=>ctl.abort(),20000);
  try{
    const res=await fetch(`${SB_URL}/rest/v1/${path}`,{headers:h,signal:ctl.signal});
    if(res.status===401){sair('Sua sessão expirou. Entre de novo.');throw new Error('401')}
    if(!res.ok)throw new Error(`A base online respondeu com erro ${res.status}.`);
    const rows=await res.json(),cr=res.headers.get('content-range')||'';
    return {rows:Array.isArray(rows)?rows:[],total:+(cr.split('/')[1])||0};
  }finally{clearTimeout(to)}
}
// Monta a consulta da lista conforme visão, filtro, origem e busca (o filtro roda no banco).
function sbQuery(){
  const p=new URLSearchParams();
  if(filter!=='all'){if(filter.startsWith('m:'))p.set('motivo','eq.'+filter.slice(2));else p.set('st','eq.'+filter)}
  if(view==='cred'&&origem)p.set('origem','ilike.*'+origem.replace(/[^A-Za-z0-9 ]/g,'')+'*');
  const raw=$('q').value,qd=raw.replace(/\D/g,''),qt=norm(raw).replace(/[^A-Z0-9 &\-]/g,' ').trim();
  if(qd.length>=3&&/^[\d.\/\-\s]+$/.test(raw.trim()))p.set('cnpj','like.*'+qd+'*');
  else if(qt)p.set('razao_social','ilike.*'+qt.replace(/\s+/g,'*')+'*');
  return p;
}
const remote={rows:[],total:0,counts:{},mcounts:{},cache:{},busy:0};
async function loadRemote(){
  const tab=view==='crm'?'painel_crm':'painel_cred',p=sbQuery();
  p.set('order','cnpj');p.set('offset',page*per);p.set('limit',per);
  const key=view+'|'+p.toString();
  if(remote.key===key)return false;
  remote.key=key;const my=++remote.busy;
  try{
    if(!remote.cache[view]){
      const r=await sbGet(view==='crm'?'painel_crm_resumo?select=st,n':'painel_cred_resumo?select=motivo,st,n');
      const c={},m={};r.rows.forEach(x=>{c[x.st]=(c[x.st]||0)+x.n;if(x.motivo)m[x.motivo]=(m[x.motivo]||0)+x.n});
      remote.cache[view]={c,m};
    }
    const r=await sbGet(tab+'?select=*&'+p.toString(),{count:true});
    if(my!==remote.busy)return false;
    remote.rows=r.rows.map(x=>({...x,_st:x.st}));remote.total=r.total;
    return true;
  }catch(e){remote.key='';if(e.message!=='401'&&e.message!=='offline')toast(e.name==='AbortError'?'A base online demorou demais. Tente de novo.':e instanceof TypeError?'Não consegui falar com a base online. Confira a internet e se alguma extensão do navegador está bloqueando o acesso.':e.message,7000);return false}
}
// Converte o que o robô gravou (rf_dados) para os campos do painel.
function fromStored(d){
  if(!d)return null;
  let idade='';const m=String(d.abertura||'').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if(m){const t=new Date(),a=t.getFullYear()-m[3]-((t.getMonth()+1<+m[2]||(t.getMonth()+1==+m[2]&&t.getDate()<+m[1]))?1:0);idade=String(a)}
  return {razao_social:d.razao_social||'',nome_fantasia:d.nome_fantasia||'',situacao:d.situacao||'',data_situacao:d.data_situacao||'',
    abertura:d.abertura||'',cnae:d.cnae||'',cnae_desc:d.cnae_desc||'',natureza:d.natureza||'',classif:classifDe(d.cod_natureza),
    porte:d.porte||'',capital:has(d.capital_social)?brl(d.capital_social):'',matriz:d.matriz||'',simples:d.simples||'',
    municipio:d.municipio||'',uf:d.uf||'',idade};
}
const quando=iso=>{const d=new Date(iso);return isNaN(d)?'':d.toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})};

// ---------- utilidades ----------
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const has=v=>String(v??'').trim()!=='';
const clean=c=>String(c||'').toUpperCase().replace(/[^0-9A-Z]/g,'');
const fmt=c=>c.length===14?`${c.slice(0,2)}.${c.slice(2,5)}.${c.slice(5,8)}/${c.slice(8,12)}-${c.slice(12)}`:c;
const norm=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
const normC=s=>norm(s).replace(/[^A-Z0-9]/g,'');
const brl=v=>{const n=Number(String(v).replace(',','.'));return has(v)&&isFinite(n)?n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):String(v??'')};

// Dígitos verificadores (CNPJ numérico e alfanumérico de 2026)
function validCnpj(c){
  c=clean(c);
  if(c.length!==14||!/^[0-9A-Z]{12}\d{2}$/.test(c)||/^(\d)\1{13}$/.test(c))return false;
  const n=ch=>ch.charCodeAt(0)-48;
  const dv=(s,w)=>{let t=0;for(let i=0;i<s.length;i++)t+=n(s[i])*w[i];const r=t%11;return r<2?0:11-r};
  const w1=[5,4,3,2,9,8,7,6,5,4,3,2];
  return dv(c.slice(0,12),w1)===n(c[12])&&dv(c.slice(0,13),[6,...w1])===n(c[13]);
}
function validCpf(c){
  c=String(c).replace(/\D/g,'').padStart(11,'0');
  if(c.length!==11||/^(\d)\1{10}$/.test(c))return false;
  for(const n of[9,10]){let t=0;for(let i=0;i<n;i++)t+=+c[i]*(n+1-i);if((t*10)%11%10!==+c[n])return false}
  return true;
}

const UF={ACRE:'AC',ALAGOAS:'AL',AMAPA:'AP',AMAZONAS:'AM',BAHIA:'BA',CEARA:'CE','DISTRITO FEDERAL':'DF','ESPIRITO SANTO':'ES',GOIAS:'GO',MARANHAO:'MA','MATO GROSSO':'MT','MATO GROSSO DO SUL':'MS','MINAS GERAIS':'MG',PARA:'PA',PARAIBA:'PB',PARANA:'PR',PERNAMBUCO:'PE',PIAUI:'PI','RIO DE JANEIRO':'RJ','RIO GRANDE DO NORTE':'RN','RIO GRANDE DO SUL':'RS',RONDONIA:'RO',RORAIMA:'RR','SANTA CATARINA':'SC','SAO PAULO':'SP',SERGIPE:'SE',TOCANTINS:'TO'};
const toUf=v=>{const n=norm(v);return n.length===2?n:(UF[n]||String(v??'').trim())};
const SIT=new Set(['ATIVA','BAIXADA','INAPTA','SUSPENSA','NULA']);
const porteC=v=>{const n=norm(v);return /MEI|MICRO|^ME$/.test(n)?'ME':/PEQUEN|EPP/.test(n)?'EPP':/MEDI|GRANDE|DEMAIS/.test(n)?'DEMAIS':n};

// ---------- campos ----------
// s: rf = vem da Receita (compara), crm = só no CRM/Neoway; v: visões onde aparece; ok: regra de formato
const F=[
 {sec:'neo',k:'cnae_desc',l:'CNAE',s:'rf',w:2,req:1},
 {sec:'neo',k:'segmento',l:'Segmento',s:'crm'},
 {sec:'neo',k:'natureza',l:'Natureza jurídica',s:'rf',req:1,eq:v=>normC(String(v).replace(/^[\d\s\-–]+/,''))},
 {sec:'neo',k:'situacao',l:'Situação cadastral',s:'rf',req:1,ok:v=>SIT.has(norm(v))},
 {sec:'neo',k:'capital',l:'Capital social',s:'rf'},
 {sec:'neo',k:'classif',l:'Classificação da natureza',s:'rf'},
 {sec:'neo',k:'empregados',l:'Qtd. de empregados',s:'crm',v:'crm'},
 {sec:'neo',k:'empregados_grupo',l:'Qtd. de empregados grupo',s:'crm',v:'crm'},
 {sec:'neo',k:'saude',l:'Saúde tributária',s:'crm',v:'crm'},
 {sec:'neo',k:'idade',l:'Idade da empresa',s:'rf',eq:v=>parseInt(v)||0},
 {sec:'neo',k:'faturamento',l:'Faturamento individual',s:'crm',v:'crm'},
 {sec:'neo',k:'matriz',l:'Matriz',s:'rf'},
 {sec:'rf',k:'razao_social',l:'Razão social',s:'rf',w:2,req:1},
 {sec:'rf',k:'nome_fantasia',l:'Nome fantasia',s:'rf',v:'crm'},
 {sec:'rf',k:'cnae',l:'Código CNAE',s:'rf'},
 {sec:'rf',k:'porte',l:'Porte',s:'rf',req:1,eq:porteC},
 {sec:'rf',k:'abertura',l:'Data de abertura',s:'rf'},
 {sec:'rf',k:'data_situacao',l:'Data da situação',s:'rf',v:'crm'},
 {sec:'rf',k:'simples',l:'Optante do Simples',s:'rf',v:'crm'},
 {sec:'rf',k:'endereco',l:'Endereço',s:'rf',w:2},
 {sec:'rf',k:'cep',l:'CEP',s:'rf'},
 {sec:'rf',k:'municipio',l:'Município',s:'rf',req:1},
 {sec:'rf',k:'uf',l:'UF',s:'rf',req:1,ok:v=>/^[A-Z]{2}$/.test(v)},
 {sec:'cr',k:'detalhe',l:'Regra / motivo detalhado',s:'cr',v:'cred',w:2},
 {sec:'cr',k:'origem',l:'Origem',s:'cr',v:'cred'},
 {sec:'cr',k:'status_credito',l:'Status no crédito',s:'cr',v:'cred'},
 {sec:'cr',k:'data_parecer',l:'Data do parecer',s:'cr',v:'cred'},
 {sec:'cr',k:'restritivo',l:'Restritivo',s:'cr',v:'cred'},
 {sec:'cr',k:'qtd_restricao',l:'Qtd. de restrições',s:'cr',v:'cred'},
 {sec:'cr',k:'valor_restricao',l:'Valor das restrições',s:'cr',v:'cred',show:brl},
 {sec:'cr',k:'qtd_veiculos',l:'Qtd. de veículos',s:'cr',v:'cred'}
];
const SEC={cr:'Análise de crédito',neo:'Informações Neoway',rf:'Cadastro na Receita Federal'};
const RF=F.filter(f=>f.s==='rf');
const eqv=(f,v)=>(f.eq||normC)(v);
const badField=(r,f)=>(f.req&&!has(r[f.k]))||(f.ok&&has(r[f.k])&&!f.ok(String(r[f.k]).trim()));

const MOT={cred:{t:'Crédito',c:'var(--bad)'},icp:{t:'Fora do ICP',c:'var(--div)'},ambos:{t:'Crédito e ICP',c:'var(--warn)'}};

const V={
 crm:{
  key:'crm',title:'Consulta de CNPJs',hash:'consulta',
  st:{ok:{t:'Validado',c:'var(--ok)'},pend:{t:'Não verificado',c:'var(--pend)'},inc:{t:'Incompleto',c:'var(--warn)'},div:{t:'Divergente',c:'var(--div)'},nf:{t:'Não encontrado',c:'var(--bad)'},bad:{t:'CNPJ inválido',c:'var(--bad)'}},
  status(r){if(r._st)return r._st;if(!validCnpj(r.cnpj))return 'bad';if(F.some(f=>f.s==='rf'&&badField(r,f)))return 'inc';if(r._div)return 'div';return r._checked?'ok':'pend'},
  cols:[['CNPJ','180px',r=>`<td class="cn">${esc(fmt(r.cnpj))}</td>`],['Razão social','',r=>tdText(r.razao_social,'Sem razão social')],
        ['Segmento','17%',r=>tdText(r.segmento),1],['Município / UF','19%',r=>tdText([r.municipio,r.uf].filter(Boolean).join(' / ')),1],['Situação','11%',r=>tdText(r.situacao),1],['Validação','140px',r=>tdTag(V.crm,r)]],
  note:'Exemplo: CNPJs públicos com dados parciais. Importe crm-empresas.csv para ver a sua base.',
  sample:[
   ['00000000000191','BANCO DO BRASIL SA','BRASILIA','DF'],['33000167000101','PETROLEO BRASILEIRO S A PETROBRAS','RIO DE JANEIRO','RJ'],
   ['00360305000104','CAIXA ECONOMICA FEDERAL','BRASILIA','DF'],['33592510000154','VALE S.A.','',''],
   ['60701190000104','ITAU UNIBANCO S.A.','SAO PAULO','SP'],['60746948000112','BANCO BRADESCO S.A.','OSASCO','SP'],
   ['47960950000121','MAGAZINE LUIZA S/A','FRANCA','SP'],['71673990000177','NATURA COSMETICOS S/A','',''],
   ['07689002000189','EMBRAER S.A.','SAO JOSE DOS CAMPOS','SP'],['07526557000100','AMBEV S.A.','',''],
   ['34028316000103','EMPRESA BRASILEIRA DE CORREIOS E TELEGRAFOS','BRASILIA','DF'],['33657248000189','BANCO NACIONAL DE DESENVOLVIMENTO ECONOMICO E SOCIAL','',''],
   ['11222333000100','CADASTRO COM DIGITO ERRADO LTDA','CURITIBA','PR'],['12ABC34501DE35','EXEMPLO DE CNPJ ALFANUMERICO','','']
  ].map(([cnpj,razao_social,municipio,uf])=>({cnpj,razao_social,municipio,uf}))
 },
 cred:{
  key:'cred',title:'Base de Crédito',hash:'credito',
  st:{ok:{t:'Enriquecido',c:'var(--ok)'},pend:{t:'A enriquecer',c:'var(--pend)'},nf:{t:'Não encontrado',c:'var(--bad)'},bad:{t:'CNPJ inválido',c:'var(--bad)'}},
  status(r){if(r._st)return r._st;if(!validCnpj(r.cnpj))return 'bad';return r._checked?'ok':'pend'},
  cols:[['CNPJ','170px',r=>`<td class="cn">${esc(fmt(r.cnpj))}</td>`],['Razão social','',r=>tdText(r.razao_social,'Sem razão social')],
        ['Motivo','128px',r=>{const m=MOT[r.motivo];return `<td>${m?`<span class="mot" style="color:${m.c}">${m.t}</span>`:'<span class="note">—</span>'}</td>`}],
        ['Regra / motivo','22%',r=>tdText(r.detalhe),1],['Segmento','15%',r=>tdText(r.segmento),1],['Origem','92px',r=>tdText(r.origem),1],['UF','52px',r=>tdText(r.uf)],['Enriquecimento','136px',r=>tdTag(V.cred,r)]],
  note:'Exemplo fictício: empresas e CNPJs inventados. Importe credito-desqualificados.csv para ver a sua base.',
  sample:[
   ['EXEMPL01000170','ALFA DISTRIBUIDORA DE ALIMENTOS LTDA','cred','SP','TEMPO DE FUNDACAO MENOR QUE 12 MESES','B2B','ATACADO',1],
   ['EXEMPL02000114','BETA SERVICOS DE LIMPEZA LTDA','icp','MG','FORA DE PERFIL','CRM','SERVICOS ADMINISTRATIVOS',1],
   ['EXEMPL03000169','GAMA METALURGICA S.A.','ambos','RS','EMPRESA COM RESTRITIVOS FINANCEIROS','GTF + CRM','SIDERURGICA-METALURGIA',1],
   ['EXEMPL04000103','DELTA TRANSPORTES LTDA','cred','PR','EMPRESA COM RESTRITIVOS FINANCEIROS','B2B','TRANSPORTE',0],
   ['EXEMPL05000158','EPSILON CONSULTORIA ME','icp','RJ','MEI','CRM','SERVICOS PROFISSIONAIS E TECNICOS',1],
   ['EXEMPL06000100','ZETA COMERCIO DE PECAS LTDA','cred','SC','TEMPO DE FUNDACAO MENOR QUE 12 MESES','GTF','VAREJO',0],
   ['EXEMPL07000147','ETA AGRONEGOCIOS LTDA','icp','GO','FORA DE PERFIL','CRM','AGRONEGOCIO',0],
   ['EXEMPL08000191','TETA TECNOLOGIA LTDA','ambos','SP','EMPRESA COM RESTRITIVOS FINANCEIROS','B2B + CRM','TECNOLOGIA',1],
   ['EXEMPL09000136','IOTA CONSTRUCOES LTDA','cred','BA','SOCIOS COM RESTRITIVOS','B2B','INDUSTRIA DA CONSTRUCAO',0],
   ['EXEMPL10000160','KAPA CONFECCOES LTDA','icp','CE','FORA DE PERFIL','CRM','VAREJO',0],
   ['EXEMPL10000199','LAMBDA CADASTRO COM DIGITO ERRADO','cred','PE','TEMPO DE FUNDACAO MENOR QUE 12 MESES','B2B','',0]
  ].map(([cnpj,razao_social,motivo,uf,detalhe,origem,segmento,ok])=>({cnpj,razao_social,motivo,uf,detalhe,origem,segmento,status_credito:motivo==='icp'?'':'RECUSADO',...(ok?{_checked:'exemplo'}:{})}))
 }
};

const tdText=(v,empty)=>has(v)?`<td title="${esc(v)}">${esc(v)}</td>`:`<td><span class="note">${empty||'—'}</span></td>`;
const tdTag=(cfg,r)=>{const s=cfg.st[cfg.status(r)];return `<td><span class="tag" style="color:${s.c}"><i class="dot" style="background:${s.c}"></i>${s.t}</span></td>`};

// ---------- armazenamento local (IndexedDB aguenta bases grandes) ----------
const store={
  db:null,
  open(){return new Promise(res=>{try{const r=indexedDB.open('painel-cnpj',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>res(this.db=r.result);r.onerror=()=>res(null)}catch(e){res(null)}})},
  get(k){return new Promise(res=>{if(!this.db)return res(null);try{const q=this.db.transaction('kv').objectStore('kv').get(k);q.onsuccess=()=>res(q.result);q.onerror=()=>res(null)}catch(e){res(null)}})},
  set(k,v){if(!this.db)return;try{this.db.transaction('kv','readwrite').objectStore('kv').put(v,k)}catch(e){}}
};
const fresh=v=>V[v].sample.map(r=>({...r}));
const data={crm:fresh('crm'),cred:fresh('cred')};
function save(){if(!isOnline())store.set(V[view].key,data[view])}

let view=location.hash==='#credito'?'cred':'crm',filter='all',origem='',page=0,per=8,cur=null,apiData=null;
const cfg=()=>V[view],base=()=>data[view];

const toast=(m,ms=4200)=>{const t=$('toast');t.textContent=m;t.style.display='block';clearTimeout(toast.h);toast.h=setTimeout(()=>t.style.display='none',ms)};

// ---------- lista ----------
function rows(){
  if(isOnline())return remote.rows;
  const q=norm($('q').value),qc=clean($('q').value),c=cfg();
  return base().filter(r=>{
    if(view==='cred'&&origem&&!String(r.origem||'').includes(origem))return false;
    if(filter!=='all'){if(filter.startsWith('m:')){if(r.motivo!==filter.slice(2))return false}else if(c.status(r)!==filter)return false}
    if(!q)return true;
    return (qc&&r.cnpj.includes(qc))||norm(r.razao_social).includes(q)||norm(r.nome_fantasia).includes(q);
  });
}
const bar=(parts,total)=>`<div class="bar" aria-hidden="true">${parts.map(([n,c,t])=>n?`<i style="width:${n/total*100}%;background:${c}" title="${esc(t)}: ${n}"></i>`:'').join('')}</div>`;
const legend=parts=>`<div class="legend">${parts.map(([n,c,t])=>`<span><i class="dot" style="background:${c}"></i>${esc(t)} ${n.toLocaleString('pt-BR')}</span>`).join('')}</div>`;
const N=n=>n.toLocaleString('pt-BR');

function render(){
  // Sem login, a página mostra só o cabeçalho: nenhum dado, contagem, filtro ou botão de dados.
  const locked=!isOnline();document.body.classList.toggle('locked',locked);
  if(locked){
    document.title='Consultas';$('h1').textContent='Consultas';
    $('sub').textContent='Acesso restrito. Entre com seu e-mail e senha para ver a base.';
    $('bl').textContent='Entrar';$('bl').title='Entrar com e-mail e senha';
    for(const id of ['tb','th','cg','chips','sum','pi','nt'])$(id).innerHTML='';
    if($('dl').open)$('dl').close();
    return;
  }
  const on=isOnline(),c=cfg(),b=on?[]:base(),counts={};
  for(const k in c.st)counts[k]=0;
  if(on){const rc=remote.cache[view];if(rc)for(const k in rc.c)counts[k]=rc.c[k]}
  else b.forEach(r=>counts[c.status(r)]++);
  const tot=on?Object.values(counts).reduce((a,n)=>a+n,0):b.length;
  $('bl').innerHTML=on?`<span class="on"><i class="dot"></i>Base online · Sair</span>`:'Entrar na base online';
  $('bl').title=on?`Conectado como ${sb.s.email}. Clique para sair.`:'Entrar com e-mail e senha para ver a base online';
  $('bi').hidden=on;$('br').hidden=on;
  document.title=c.title;$('h1').textContent=c.title;
  for(const k in V)$('v-'+k).setAttribute('aria-selected',k===view);
  const stParts=Object.entries(c.st).map(([k,s])=>[counts[k],s.c,s.t]);
  const chips=[['all','Todos',tot]];
  $('og').hidden=view!=='cred';
  if(view==='crm'){
    $('sub').textContent=`${N(tot)} CNPJs na base · ${N(counts.ok)} validados com a Receita Federal`;
    chips.push(...Object.entries(c.st).filter(([k])=>counts[k]||!['inc','nf'].includes(k)).map(([k,s])=>[k,s.t,counts[k]]));
    $('sum').innerHTML=bar(stParts,tot||1)+legend(stParts.filter(x=>x[0]||!['Incompleto','Não encontrado'].includes(x[2])));
  }else{
    const mc={};for(const k in MOT)mc[k]=on?(remote.cache[view]?.m[k]||0):b.filter(r=>r.motivo===k).length;
    const mParts=Object.entries(MOT).map(([k,m])=>[mc[k],m.c,m.t]);
    const origins=on?['B2B','CRM','GTF']:[...new Set(b.flatMap(r=>String(r.origem||'').split(' + ')).filter(Boolean))].sort();
    $('og').innerHTML=`<option value="">Todas as origens</option>`+origins.map(o=>`<option${o===origem?' selected':''}>${esc(o)}</option>`).join('');
    $('sub').textContent=`${N(tot)} leads desqualificados · ${N(counts.ok)} enriquecidos para Marketing e IC`;
    chips.push(...Object.entries(MOT).map(([k,m])=>['m:'+k,m.t,mc[k]]),...Object.entries(c.st).filter(([k])=>counts[k]||k!=='nf').map(([k,s])=>[k,s.t,counts[k]]));
    $('sum').innerHTML=`<div class="grp"><b>Motivo</b>${bar(mParts,tot||1)}${legend(mParts)}</div><div class="grp"><b>Enriquecimento</b>${bar(stParts,tot||1)}${legend(stParts.filter(x=>x[0]||x[2]!=='Não encontrado'))}</div>`;
  }
  $('chips').innerHTML=chips.map(([k,t,n])=>`<button type="button" data-f="${k}" aria-pressed="${filter===k}">${esc(t)}<b>${N(n)}</b></button>`).join('');
  $('cg').innerHTML=c.cols.map(([,w,,hm])=>`<col${hm?' class="hm"':''}${w?` style="width:${w}"`:''}>`).join('');
  $('th').innerHTML=c.cols.map(([t,,,hm])=>`<th${hm?' class="hm"':''}>${t}</th>`).join('');
  const isSample=!on&&b.length===c.sample.length&&b[0]?.cnpj===c.sample[0].cnpj;
  $('nt').textContent=on?'Base online (Supabase), atualizada todo dia pelo robô.':isSample?c.note:'Base importada, guardada só neste navegador.';

  per=Math.max(3,Math.floor(($('tw').clientHeight-40)/47));
  if(on){
    loadRemote().then(ch=>{if(ch)render()});
  }
  const list=on?remote.rows:rows(),total=on?remote.total:list.length,pages=Math.max(1,Math.ceil(total/per));
  if(!on)page=Math.min(page,pages-1);
  const slice=on?list:list.slice(page*per,page*per+per);
  $('tb').innerHTML=slice.length?slice.map(r=>`<tr tabindex="0" data-c="${esc(r.cnpj)}">${c.cols.map(([,,f,hm])=>{const td=f(r);return hm?td.replace('<td','<td class="hm"'):td}).join('')}</tr>`).join('')
    :`<tr class="empty"><td colspan="${c.cols.length}">Nenhum CNPJ encontrado nesta base${clean($('q').value).length===14?'. '+(validCnpj($('q').value)?'O número é válido: importe-o para consultar.':'O número digitado não é um CNPJ válido.'):'.'}</td></tr>`;
  $('pi').textContent=slice.length?`${N(page*per+1)}–${N(page*per+slice.length)} de ${N(total)}`:'0 de 0';
  $('pp').disabled=page===0;$('pn').disabled=page>=pages-1;
}

function setView(v){
  if(!V[v])return;
  if(v!==view){view=v;filter='all';origem='';page=0;$('q').value=''}
  if(location.hash!=='#'+V[v].hash)history.replaceState(null,'','#'+V[v].hash);
  render();
}

// ---------- janela de detalhes ----------
function classifDe(cod){
  const c=String(cod||'').replace(/\D/g,'');if(!c)return '';
  if(c==='2011'||c==='2038')return c==='2038'?'MISTA':'PUBLICO';
  return c[0]==='1'?'PUBLICO':c[0]==='5'?'INTERNACIONAL':'PRIVADO';
}
function fromApi(d){
  const date=v=>{if(!v)return '';const m=String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);return m?`${m[3]}/${m[2]}/${m[1]}`:String(v)};
  const cep=String(d.cep||'').replace(/\D/g,'');
  let idade='';const m=String(d.data_inicio_atividade||'').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(m){const t=new Date(),a=t.getFullYear()-m[1]-((t.getMonth()+1<+m[2]||(t.getMonth()+1==+m[2]&&t.getDate()<+m[3]))?1:0);idade=String(a)}
  const cnae=String(d.cnae_fiscal||'').padStart(7,'0');
  return {
    cnae_desc:d.cnae_fiscal_descricao||'',natureza:d.natureza_juridica?String(d.natureza_juridica):'',
    situacao:d.descricao_situacao_cadastral||'',capital:d.capital_social==null?'':brl(d.capital_social),
    classif:classifDe(d.codigo_natureza_juridica),idade,matriz:d.identificador_matriz_filial==null?'':(+d.identificador_matriz_filial===1?'Sim':'Não'),
    razao_social:d.razao_social||'',nome_fantasia:d.nome_fantasia||'',
    cnae:d.cnae_fiscal?`${cnae.slice(0,4)}-${cnae[4]}/${cnae.slice(5)}`:'',porte:d.porte||d.descricao_porte||'',
    abertura:date(d.data_inicio_atividade),data_situacao:date(d.data_situacao_cadastral),
    simples:d.opcao_pelo_simples==null?'':(d.opcao_pelo_simples?'Sim':'Não'),
    endereco:[[d.descricao_tipo_de_logradouro,d.logradouro].filter(Boolean).join(' '),d.numero,d.complemento,d.bairro].filter(has).join(', '),
    cep:cep.length===8?cep.replace(/(\d{5})(\d{3})/,'$1-$2'):cep,municipio:d.municipio||'',uf:d.uf||''
  };
}

async function open(cnpj){
  if(isOnline()){
    const r0=remote.rows.find(r=>r.cnpj===cnpj);if(!r0)return;
    try{
      const d=(await sbGet('painel_detalhe?select=*&cnpj=eq.'+encodeURIComponent(cnpj))).rows[0]||{};
      const pj=v=>{try{return typeof v==='string'?JSON.parse(v):(v||{})}catch(e){return {}}};
      const crm=pj(d.crm_dados),cr=view==='cred'?pj(d.cred_dados):{};
      cur={...crm,...Object.fromEntries(Object.entries(cr).filter(([,v])=>v!=null&&v!=='')),cnpj,_st:r0._st,_checked:d.consultado_em?quando(d.consultado_em):''};
      if(view==='cred')cur.motivo=cr.motivo||r0.motivo;
      apiData=fromStored(pj(d.rf_dados));if(apiData&&!Object.values(apiData).some(has))apiData=null;
      cur._fromRobo=!!apiData;
    }catch(e){if(e.message!=='401')toast(e.message,6000);return}
    drawDetail();$('dl').showModal();return;
  }
  cur=base().find(r=>r.cnpj===cnpj);if(!cur)return;
  apiData=null;drawDetail();$('dl').showModal();
}

function drawDetail(){
  const r=cur,c=cfg(),s=c.st[c.status(r)],ok=validCnpj(r.cnpj),cred=view==='cred';
  const fields=F.filter(f=>!f.v||f.v===view);
  const missing=fields.filter(f=>f.s==='rf'&&badField(r,f)).length,m=MOT[r.motivo];
  $('dt').textContent=r.razao_social||'Sem razão social';
  const crmMeta=[r.codigo&&`Código ${r.codigo}`,r.tipo_crm,r.situacao_crm].filter(Boolean).map(t=>`<span>${esc(t)}</span>`).join('');
  $('dm').innerHTML=`<span class="num" style="color:var(--cobink);font-weight:600">${esc(fmt(r.cnpj))}</span><span class="tag" style="color:${s.c}"><i class="dot" style="background:${s.c}"></i>${s.t}</span>${m?`<span class="mot" style="color:${m.c}">${m.t}</span>`:''}${cred?'':crmMeta}${missing?`<span>${missing} campo(s) sem dado ou fora do padrão</span>`:''}${r._checked&&r._checked!=='exemplo'?`<span>Última consulta: ${esc(r._checked)}</span>`:''}`;
  let diffs=0,news=0,html='',sec='';
  const order=cred?['cr','neo','rf']:['neo','rf'];
  for(const sc of order)for(const f of fields.filter(x=>x.sec===sc)){
    if(f.sec!==sec){html+=(sec?'</div>':'')+`<h3 class="sec">${SEC[f.sec]}</h3><div class="grid">`;sec=f.sec}
    const v=String(r[f.k]??'').trim(),shown=f.show?f.show(v):v;
    let cls='',api='',tg='';
    if(apiData&&f.s==='rf'){
      const a=String(apiData[f.k]??'').trim();
      if(a&&!v){cls='d-new';news++;api=`<div class="api" title="${esc(a)}">Receita: <b>${esc(a)}</b></div>`;tg='<em style="color:var(--ok)">novo</em>'}
      else if(a&&eqv(f,a)!==eqv(f,v)){cls='d-diff';diffs++;api=`<div class="api" title="${esc(a)}">Receita: <b>${esc(a)}</b></div>`;tg='<em style="color:var(--div)">diverge</em>'}
      else if(a)api='<div class="api" style="color:var(--ok)">Confere com a Receita</div>';
    }else if(f.s==='crm'&&!cred)tg='<em style="color:var(--mute)">CRM</em>';
    const fora=v&&f.ok&&!f.ok(v);
    if(fora&&!tg)tg='<em style="color:var(--warn)">fora do padrão</em>';
    html+=`<div class="f ${cls} ${f.w===2?'w2':''}"><label>${esc(f.l)}${tg}</label><div class="v ${v?(fora?'bad':''):'miss'}" title="${esc(shown)}">${v?esc(shown):'Sem dado'}</div>${api}</div>`;
  }
  $('dg').innerHTML=html+(sec?'</div>':'');
  $('bc').className=missing||!r._checked?'pri':'';
  $('bc').textContent=r._checked&&!missing?'Consultar novamente':'Consultar';
  $('bc').disabled=!ok;
  $('ba').textContent=cred?'Enriquecer cadastro':'Aplicar dados da Receita';
  if(!ok){$('dmsg').textContent='O dígito verificador não confere. Corrija o CNPJ na origem antes de consultar a Receita.';$('ba').hidden=true;return}
  if(isOnline()){
    $('ba').hidden=true;
    $('dmsg').textContent=apiData?(cur._fromRobo?`Dados da Receita gravados pelo robô em ${cur._checked}: ${news} campo(s) novo(s) e ${diffs} divergente(s).`:`Consulta ao vivo: ${news} campo(s) novo(s) e ${diffs} divergente(s). A base online é atualizada pelo robô.`):'O robô ainda não consultou este CNPJ. Use Consultar para ver os dados da Receita agora.';
    return;
  }
  if(apiData){
    $('dmsg').textContent=diffs||news?`Receita Federal: ${news} campo(s) novo(s) e ${diffs} divergente(s). Revise e ${cred?'enriqueça':'aplique'} para atualizar a base.`:'Todos os dados da base conferem com a Receita Federal.';
    $('ba').hidden=!(diffs||news);
  }else{
    $('dmsg').textContent=cred?'Use Consultar para enriquecer este lead com os dados da Receita Federal.':missing?'Há campos sem dado ou fora do padrão. Use Consultar para buscar os dados na Receita Federal.':'Use Consultar para validar estes dados com a Receita Federal.';
    $('ba').hidden=true;
  }
}

// Depois do Consultar logado, o servidor grava o resultado na base. Aqui só atualizamos a tela.
function marcarGravado(j){
  if(!j||!j.gravado){if(j&&j.motivo&&j.motivo!=='fora_da_base')toast('Consulta feita, mas não foi salva na base ('+j.motivo+').',6000);return}
  const st={ok:'ok',divergente:view==='cred'?'ok':'div',nao_encontrado:'nf'}[j.status]||'pend';
  cur._st=st;cur._checked=quando(j.consultado_em);
  const r=remote.rows.find(x=>x.cnpj===cur.cnpj);if(r){r._st=st;r.st=st;r.consultado_em=j.consultado_em}
  remote.cache={};remote.key='';
  toast(j.status==='nao_encontrado'?'Resultado salvo na base: não encontrado na Receita.':'Consulta salva na base'+(j.divergencias?` · diverge em: ${j.divergencias.replace(/_/g,' ')}`:' · confere com a Receita')+'.',6000);
}
async function consult(){
  const btn=$('bc'),c=clean(cur.cnpj);
  btn.disabled=true;btn.innerHTML='<span class="spin"></span>Consultando';
  const ctl=new AbortController(),to=setTimeout(()=>ctl.abort(),15000);
  try{
    // Logado: consulta pelo próprio site (/api/cnpj), que extensões e firewalls não bloqueiam.
    // Sem login: vai direto na BrasilAPI.
    let res;
    if(isOnline()){
      if(Date.now()>sb.s.exp){try{await sbAuth('refresh_token',{refresh_token:sb.s.r})}catch(e){sair('Sua sessão expirou. Entre de novo.');throw new Error('Sua sessão expirou. Entre de novo.')}}
      res=await fetch('/api/cnpj?c='+encodeURIComponent(c),{signal:ctl.signal,headers:{Accept:'application/json',Authorization:'Bearer '+sb.s.a}});
      if(res.status===401){sair('Sua sessão expirou. Entre de novo.');throw new Error('Sua sessão expirou. Entre de novo.')}
      if(!res.ok&&res.status!==404&&res.status!==429){let m='';try{m=(await res.json()).erro}catch(e){}throw new Error(m||`A consulta falhou (erro ${res.status}). Tente de novo em instantes.`)}
    }else res=await fetch(API+encodeURIComponent(c),{signal:ctl.signal,headers:{Accept:'application/json'}});
    if(res.status===404){if(isOnline()){try{marcarGravado(await res.json())}catch(e){}}throw new Error('CNPJ não encontrado na Receita Federal.')}
    if(res.status===429)throw new Error('Muitas consultas seguidas. Aguarde um minuto e tente de novo.');
    if(!res.ok)throw new Error(`A BrasilAPI respondeu com erro ${res.status}. Tente de novo em instantes.`);
    let d=await res.json(),j=null;
    if(isOnline()){j=d;d=j&&j.dados}
    if(!d||typeof d!=='object'||!d.cnpj)throw new Error('Resposta inesperada da BrasilAPI.');
    apiData=fromApi(d);cur._fromRobo=false;
    if(isOnline()){marcarGravado(j);return}
    cur._checked=new Date().toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});
    cur._div=RF.some(f=>{const a=String(apiData[f.k]??'').trim(),v=String(cur[f.k]??'').trim();return a&&v&&eqv(f,a)!==eqv(f,v)});
    save();
  }catch(e){
    toast(e.name==='AbortError'?'A consulta demorou demais (15 s). Tente de novo.':e instanceof TypeError?(location.protocol==='file:'||/^https?:$/.test(location.protocol)&&!/claude/.test(location.hostname)?(isOnline()?'Não consegui completar a consulta. Confira a internet e tente de novo.':'O navegador bloqueou o acesso à BrasilAPI (extensão ou firewall da empresa). Entre na base online: logado, a consulta passa pelo próprio site.'):'Não foi possível acessar a BrasilAPI daqui. Abra o arquivo cnpj-consulta.html no seu navegador para consultar ao vivo.'):e.message,9000);console.warn('BrasilAPI:',e);
  }finally{clearTimeout(to);drawDetail();render()}
}

function apply(){
  if(!apiData)return;
  RF.forEach(f=>{const a=String(apiData[f.k]??'').trim();if(a)cur[f.k]=a});
  cur._div=false;save();apiData=null;drawDetail();render();
  toast(view==='cred'?'Lead enriquecido com os dados da Receita Federal.':'Cadastro atualizado com os dados da Receita Federal.');
}

// ---------- importação ----------
function parseCsv(txt){
  txt=txt.replace(/^\uFEFF/,'');
  const first=txt.slice(0,txt.indexOf('\n')>-1?txt.indexOf('\n'):txt.length);
  const sep=(first.match(/;/g)||[]).length>=(first.match(/,/g)||[]).length?';':',';
  const out=[];let row=[],f='',q=false;
  for(let i=0;i<txt.length;i++){
    const ch=txt[i];
    if(q){if(ch==='"'){if(txt[i+1]==='"'){f+='"';i++}else q=false}else f+=ch}
    else if(ch==='"')q=true;
    else if(ch===sep){row.push(f);f=''}
    else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&txt[i+1]==='\n')i++;row.push(f);f='';if(row.some(x=>x.trim()))out.push(row);row=[]}
    else f+=ch;
  }
  row.push(f);if(row.some(x=>x.trim()))out.push(row);
  return out;
}
const AL={cnpj:['cnpj','documento','cnpj/cpf','cnpj_cpf'],razao_social:['razao_social','razao social','nome','cliente'],nome_fantasia:['nome_fantasia','nome fantasia'],
 cnae_desc:['cnae_desc','cnae'],segmento:['segmento'],natureza:['natureza','natureza juridica'],porte:['porte','porte da empresa'],situacao:['situacao','situacao cadastral'],
 abertura:['abertura','data abertura'],municipio:['municipio','cidade'],uf:['uf','estado'],codigo:['codigo'],tipo_crm:['tipo_crm','cliente tipo'],situacao_crm:['situacao_crm','situacao cliente'],
 faturamento:['faturamento','faturamento estimado','faturamento individual'],empregados:['empregados','quantidade de empregados'],saude:['saude','saude tributaria'],idade:['idade','idade empresa'],
 matriz:['matriz'],capital:['capital','capital social'],motivo:['motivo'],detalhe:['detalhe','regradecisora'],origem:['origem'],status_credito:['status_credito','status'],
 data_parecer:['data_parecer','dataparecer'],restritivo:['restritivo'],qtd_restricao:['qtd_restricao','qtd restricao','qdt restritivo'],valor_restricao:['valor_restricao','valor restricao','valor restritivo'],qtd_veiculos:['qtd_veiculos','qtd veiculos','qtd. total de veiculos']};
const motivoDe=s=>{if(MOT[s])return s;const t=norm(s);const c=/CRED|RECUSAD|REPROVAD/.test(t),i=/ICP|PERFIL|MEI|DESQUALIF/.test(t);return c&&i?'ambos':i?'icp':c?'cred':''};

function importText(txt){
  const rowsIn=parseCsv(txt);
  if(rowsIn.length<2)return toast('Arquivo vazio ou sem cabeçalho.');
  const head=rowsIn[0].map(h=>norm(h).toLowerCase());
  const map={};
  for(const k in AL){const i=head.findIndex(h=>AL[k].includes(h));if(i>=0&&!(k==='cnae_desc'&&map.cnae_desc!=null))map[k]=i}
  if(map.cnpj==null)return toast('Não encontrei a coluna de CNPJ (cnpj, Documento ou CNPJ/CPF).');
  const seen=new Set(),out=[];let pf=0,skipped=0;
  for(const p of rowsIn.slice(1)){
    let c=clean(p[map.cnpj]);
    if(/^\d{1,14}$/.test(c)){if(c.length<=11&&!validCnpj(c.padStart(14,'0'))&&validCpf(c)){pf++;continue}c=c.padStart(14,'0')}
    if(!c||seen.has(c))continue;
    const r={cnpj:c};
    for(const k in map)if(k!=='cnpj'){const v=String(p[map[k]]??'').trim();if(v&&v!=='-'&&norm(v)!=='NULL')r[k]=v}
    if(r.uf)r.uf=toUf(r.uf);
    if(r.restritivo)r.restritivo=norm(r.restritivo).startsWith('S')?'Sim':'Não';
    if(r.matriz==='1'||r.matriz==='0')r.matriz=r.matriz==='1'?'Sim':'Não';
    if(view==='cred'){
      if(map.motivo==null&&r.status_credito&&!norm(r.status_credito).startsWith('RECUSADO')){skipped++;continue}
      r.motivo=motivoDe(r.motivo||r.status_credito||r.detalhe||'');
    }
    seen.add(c);out.push(r);
  }
  if(!out.length)return toast('Nenhum CNPJ reconhecido no arquivo.');
  data[view]=out;page=0;filter='all';origem='';save();render();
  toast(`${N(out.length)} CNPJs importados em ${cfg().title}.${pf?` ${N(pf)} CPFs ignorados (pessoa física).`:''}${skipped?` ${N(skipped)} propostas não recusadas ignoradas.`:''} ${N(out.filter(r=>!validCnpj(r.cnpj)).length)} com dígito inválido.`,8000);
}

async function copyCsv(){
  const fields=F.filter(f=>!f.v||f.v===view);
  const cols=[['cnpj','cnpj'],...(view==='cred'?[['motivo','motivo']]:[['codigo','codigo'],['tipo_crm','tipo_crm'],['situacao_crm','situacao_crm']]),...fields.map(f=>[f.k,f.k]),['_status','status_validacao']];
  const q=v=>{v=String(v??'');if(/^[=+\-@]/.test(v))v="'"+v;return /[;"\n]/.test(v)?`"${v.replace(/"/g,'""')}"`:v};
  let list=rows();
  if(isOnline()){const p=sbQuery();p.set('order','cnpj');p.set('limit','5000');try{list=(await sbGet((view==='crm'?'painel_crm':'painel_cred')+'?select=*&'+p)).rows.map(x=>({...x,_st:x.st}))}catch(e){return toast(e.message)}}
  const lines=[cols.map(c=>c[1]).join(';'),...list.map(r=>cols.map(([k])=>q(k==='_status'?cfg().st[cfg().status(r)].t:k==='motivo'?(MOT[r.motivo]?.t||''):r[k])).join(';'))];
  try{await navigator.clipboard.writeText(lines.join('\n'));toast(`${N(lines.length-1)} linhas copiadas${isOnline()&&lines.length>5000?' (limite de 5.000)':''} em CSV (separador ;). Cole no Excel ou no CRM.`)}
  catch(e){toast('O navegador não permitiu copiar. Tente de novo pelo arquivo local.')}
}

// ---------- extrair planilha só com CNPJs já consultados na Receita ----------
// Baixa um CSV (abre no Excel) com os dados atualizados da Receita de cada CNPJ que o robô
// (ou o Consultar) já checou: status Validado/Divergente. Pendentes, não encontrados e
// inválidos ficam de fora. Só dados da empresa: nada de sócios, e-mail ou telefone.
const EXP_RF=['razao_social','nome_fantasia','situacao','data_situacao','cnae','cnae_desc','natureza','classif','porte','capital','abertura','idade','matriz','simples','municipio','uf'].map(k=>F.find(f=>f.k===k));
const EXP_CRM=[['razao_social','Razão social no CRM'],['situacao','Situação no CRM'],['municipio','Município no CRM'],['uf','UF no CRM']];
const csvCel=v=>{v=String(v??'').replace(/\r?\n/g,' ');if(/^[=+\-@\t\r]/.test(v))v="'"+v;return /[;"]/.test(v)?`"${v.replace(/"/g,'""')}"`:v};
async function sbTodos(path,campo){
  // O Supabase entrega no máximo 1.000 linhas por vez: buscamos em páginas.
  const out=[];for(let i=0;;i+=1000){const r=(await sbGet(`${path}&order=${campo}&limit=1000&offset=${i}`)).rows;out.push(...r);if(r.length<1000)return out}
}
async function exportarAtualizados(){
  const btn=$('bdl'),cred=view==='cred';let lista=[];
  btn.disabled=true;const txt=btn.textContent;btn.textContent='Preparando...';
  try{
    if(isOnline()){
      const pj=v=>{try{return typeof v==='string'?JSON.parse(v):(v||{})}catch(e){return {}}};
      let det=await sbTodos('painel_detalhe?select=cnpj,status,divergencias,consultado_em,crm_dados,rf_dados'+(cred?',cred_dados&cred_dados=not.is.null':'')+'&status=in.(ok,divergente)','cnpj');
      if(!cred){const crm=new Set((await sbTodos('painel_crm?select=cnpj&st=in.(ok,div)','cnpj')).map(r=>r.cnpj));det=det.filter(d=>crm.has(d.cnpj))}
      lista=det.map(d=>{const c=pj(d.crm_dados),cr=pj(d.cred_dados);return {cnpj:d.cnpj,codigo:c.codigo,motivo:cr.motivo,detalhe:cr.detalhe,
        st:d.status==='divergente'?'Divergente':'Validado',div:d.divergencias||'',quando:d.consultado_em?quando(d.consultado_em):'',crm:c,rf:fromStored(pj(d.rf_dados))||{}}});
    }else{
      lista=base().filter(r=>r._checked&&r._checked!=='exemplo'&&['ok','div'].includes(cfg().status(r))).map(r=>({cnpj:r.cnpj,codigo:r.codigo,motivo:r.motivo,detalhe:r.detalhe,
        st:cfg().status(r)==='div'?'Divergente':'Validado',div:'',quando:r._checked,crm:{},rf:r}));
    }
    if(!lista.length)return toast(isOnline()?'Ainda não há CNPJs consultados nesta visão. O robô consulta 1.800 por noite.':'Nenhum CNPJ desta base foi consultado ainda. Entre na base online para baixar o que o robô já atualizou.',7000);
    const cols=[['CNPJ',r=>fmt(clean(r.cnpj))],...(cred?[['Motivo',r=>MOT[r.motivo]?.t||''],['Regra / motivo',r=>r.detalhe]]:[['Código CRM',r=>r.codigo]]),
      ['Status',r=>r.st],['Campos divergentes',r=>r.div],['Consultado em',r=>r.quando],
      ...EXP_RF.map(f=>[f.l+' (Receita)',r=>r.rf[f.k]]),...(cred||!isOnline()?[]:EXP_CRM.map(([k,l])=>[l,r=>r.crm[k]]))];
    const linhas=[cols.map(c=>csvCel(c[0])).join(';'),...lista.map(r=>cols.map(c=>csvCel(c[1](r))).join(';'))];
    const blob=new Blob(['\ufeff'+linhas.join('\r\n')],{type:'text/csv;charset=utf-8'});
    const a=document.createElement('a'),hoje=new Date().toISOString().slice(0,10);
    a.href=URL.createObjectURL(blob);a.download=`cnpjs-atualizados-${cred?'credito':'crm'}-${hoje}.csv`;
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    toast(`${N(lista.length)} CNPJs consultados baixados em ${a.download}.`,6000);
  }catch(e){if(e.message!=='401')toast(e.message,6000)}
  finally{btn.disabled=false;btn.textContent=txt}
}

// ---------- eventos ----------
document.querySelector('.seg').addEventListener('click',e=>{const b=e.target.closest('button[data-v]');if(b)setView(b.dataset.v)});
addEventListener('hashchange',()=>setView(location.hash==='#credito'?'cred':'crm'));
$('q').addEventListener('input',()=>{page=0;clearTimeout(render.t);render.t=setTimeout(render,isOnline()?350:0)});
$('q').addEventListener('keydown',e=>{if(e.key==='Enter'){const l=rows();if(l.length===1)open(l[0].cnpj)}});
$('bl').addEventListener('click',()=>{if(isOnline())return sair('Você saiu da base online. O painel voltou para a base local.');$('lr').textContent='';$('ll').showModal();$('le').focus()});
$('lc').addEventListener('click',()=>$('ll').close());
$('lf').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!sb.key){$('lr').textContent=SB_KEY_ERR||'O painel está sem a chave publishable do Supabase.';return}
  $('ls').disabled=true;$('lr').textContent='';
  try{await sbAuth('password',{email:$('le').value.trim(),password:$('lp').value});
    $('lp').value='';$('ll').close();page=0;filter='all';remote.key='';remote.cache={};render();toast('Conectado à base online.')}
  catch(e){$('lr').textContent=e instanceof TypeError?'Não consegui falar com o Supabase. Verifique sua internet ou se alguma extensão do navegador está bloqueando o site.':e.message}
  finally{$('ls').disabled=false}
});
$('og').addEventListener('change',e=>{origem=e.target.value;page=0;render()});
$('chips').addEventListener('click',e=>{const b=e.target.closest('button');if(b){filter=b.dataset.f;page=0;render()}});
$('tb').addEventListener('click',e=>{const tr=e.target.closest('tr[data-c]');if(tr)open(tr.dataset.c)});
$('tb').addEventListener('keydown',e=>{const tr=e.target.closest('tr[data-c]');if(tr&&(e.key==='Enter'||e.key===' ')){e.preventDefault();open(tr.dataset.c)}});
$('pp').addEventListener('click',()=>{page--;render()});
$('pn').addEventListener('click',()=>{page++;render()});
$('og').addEventListener('change',()=>{remote.key=''});
$('bc').addEventListener('click',consult);
$('ba').addEventListener('click',apply);
$('bx').addEventListener('click',()=>$('dl').close());
$('dl').addEventListener('click',e=>{if(e.target===$('dl'))$('dl').close()});
$('bi').addEventListener('click',()=>$('fi').click());
$('fi').addEventListener('change',async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;toast('Lendo o arquivo…',60000);setTimeout(async()=>importText(await f.text()),30)});
$('be').addEventListener('click',copyCsv);
$('bdl').addEventListener('click',exportarAtualizados);
$('br').addEventListener('click',()=>{data[view]=fresh(view);page=0;filter='all';origem='';save();render();toast('Base de exemplo restaurada.')});
const ro=new ResizeObserver(()=>render());ro.observe($('tw'));
addEventListener('claude:export',e=>e.detail.setRows('#tb',rows().map(r=>({CNPJ:fmt(r.cnpj),'Razão social':r.razao_social||'',...(view==='cred'?{Motivo:MOT[r.motivo]?.t||'',Regra:r.detalhe||'',Origem:r.origem||''}:{}),Segmento:r.segmento||'','Município':r.municipio||'',UF:r.uf||'',Status:cfg().st[cfg().status(r)].t}))));
if(location.hash!=='#'+V[view].hash&&location.hash)history.replaceState(null,'','#'+V[view].hash);
render();
store.open().then(async()=>{for(const k of['crm','cred']){const s=await store.get(k);if(Array.isArray(s)&&s.length)data[k]=s}render()});
}
