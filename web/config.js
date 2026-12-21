// Configuração do painel.
// A chave "publishable" do Supabase é PÚBLICA por natureza: ela só identifica o projeto.
// Quem protege os dados é o login + RLS no banco (sem login, nenhuma linha volta).
// NUNCA coloque aqui a chave secret (sb_secret_...) nem a service_role: o painel recusa.
window.PAINEL_CONFIG = {
  supabasePublishableKey: 'sb_publishable_ZLT_8u4e2-CHBUu99wXX7w_CLSCUz2z'
};
