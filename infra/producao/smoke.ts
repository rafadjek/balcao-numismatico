/**
 * L9: teste de fumaça na PRODUÇÃO, com uma conta de vendedor de teste (e-mail "+vendedor" da conta Google dedicada) e o admin.
 *
 *   node infra/producao/smoke.ts <pasta-com-2-fotos-jpeg>
 *
 * Fluxo: saúde do admin (tick do agendador), vendedor cria anúncio com 2 fotos reais (processador real), envia (publica na hora; com o freio, admin aprova),
 * busca e detalhe públicos, página HTML do anúncio, foto pública, 404 real; no fim o vendedor RETIRA o anúncio (produção limpa).
 * Segredos em D:\Backups\balcao\producao (fora do Git). Nada sensível é impresso.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR = 'D:/Backups/balcao/producao';
const ORIGEM = 'https://balcao-numismatico.pages.dev';
const ler = <T>(arq: string): T => JSON.parse(fs.readFileSync(path.join(DIR, arq), 'utf8')) as T;
const { ref } = ler<{ ref: string }>('projeto.json');
const URL_BASE = `https://${ref}.supabase.co`;
const SEC = ler<{ secret: string }>('chaves.json').secret;
const adminCred = ler<{ email: string; senha: string }>('admin.json');
const pastaFotos = process.argv[2] ?? '';
const fotos = fs.readdirSync(pastaFotos).filter((n) => /\.jpe?g$/i.test(n)).slice(0, 2).map((n) => fs.readFileSync(path.join(pastaFotos, n)));
if (fotos.length < 2) throw new Error('preciso de 2 JPEG na pasta');

type R = { status: number; j: any; texto: string; cab: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Pessoa { cookie: string; csrf: string; id: string }
async function http(metodo: string, caminho: string, o: { corpo?: unknown; p?: Pessoa; cookie?: string; bruto?: Buffer } = {}): Promise<R> {
  const h = new Headers({ origin: ORIGEM });
  if (o.p) { h.set('cookie', o.p.cookie); h.set('x-csrf', o.p.csrf); }
  if (o.cookie) h.set('cookie', o.cookie);
  let body: BodyInit | undefined;
  if (o.bruto) { body = o.bruto; h.set('content-type', 'image/jpeg'); } else if (o.corpo !== undefined) { body = JSON.stringify(o.corpo); h.set('content-type', 'application/json'); }
  const r = await fetch(caminho.startsWith('http') ? caminho : `${ORIGEM}${caminho}`, { method: metodo, headers: h, body, redirect: 'manual' });
  const texto = await r.text();
  let j = {};
  try { j = JSON.parse(texto) as object; } catch { /* html */ }
  return { status: r.status, j, texto, cab: r.headers };
}
let falhas = 0;
function conferir(nome: string, ok: boolean, obs = ''): void {
  if (!ok) falhas++;
  console.log(`${ok ? 'OK    ' : 'FALHOU'} ${nome}${obs ? ` (${obs})` : ''}`);
}
const exigir = (r: R, s: number, o: string): R => { if (r.status !== s) throw new Error(`${o}: HTTP ${r.status} ${r.texto.slice(0, 300)}`); return r; };
const cookieDe = (r: R) => /__Host-[^=]+=[^;]+/.exec(r.cab.get('set-cookie') ?? '')?.[0] ?? '';
const pausa = (ms = 1200) => new Promise((ok) => setTimeout(ok, ms));

async function entrar(email: string, senha: string): Promise<Pessoa> {
  const e = exigir(await http('POST', '/api/auth/login', { corpo: { email, senha } }), 200, 'login');
  return { cookie: cookieDe(e), csrf: e.j.csrf as string, id: e.j.conta?.id as string };
}

/** Conta de vendedor de teste: cadastro real; o link vem por geração administrativa (o convite também chega na caixa dedicada). */
async function vendedor(): Promise<Pessoa> {
  const arq = path.join(DIR, 'vendedor-teste.json');
  const [u, d] = adminCred.email.split('@');
  const email = `${u}+vendedor@${d}`;
  const senha = fs.existsSync(arq) ? (JSON.parse(fs.readFileSync(arq, 'utf8')) as { senha: string }).senha : `${crypto.randomBytes(12).toString('base64url')}b7`;
  fs.writeFileSync(arq, JSON.stringify({ email, senha }, null, 2));
  const tentativa = await http('POST', '/api/auth/login', { corpo: { email, senha } });
  if (tentativa.status === 200) return { cookie: cookieDe(tentativa), csrf: tentativa.j.csrf as string, id: tentativa.j.conta?.id as string };
  const ACEITES = { termos: 'rascunho-1', privacidade: 'rascunho-1' };
  exigir(await http('POST', '/api/auth/cadastro', { corpo: { email, nome: 'Vendedor Teste', uf: 'SP', aceites: ACEITES, maioridade: true } }), 202, 'cadastro');
  conferir('cadastro pelo site real (convite enviado pelo Gmail)', true);
  await pausa(2000);
  const g = await fetch(`${URL_BASE}/auth/v1/admin/generate_link`, { method: 'POST', headers: { apikey: SEC, authorization: `Bearer ${SEC}`, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'invite', email }) });
  const gj = (await g.json()) as { hashed_token?: string; properties?: { hashed_token?: string } };
  const th = gj.hashed_token ?? gj.properties?.hashed_token;
  if (!th) throw new Error(`generate_link ${g.status}`);
  const conf = exigir(await http('POST', '/api/auth/confirmar', { corpo: { token_hash: th, tipo: 'convite' } }), 200, 'confirmar');
  exigir(await http('POST', '/api/auth/concluir', { cookie: cookieDe(conf), corpo: { nome: 'Vendedor Teste', uf: 'SP', senha, aceites: ACEITES, maioridade: true } }), 201, 'concluir');
  conferir('confirmar link e concluir cadastro', true);
  return entrar(email, senha);
}

try {
  // O admin pode ter trocado a senha pelo site: sem login dele, a fumaça segue só com o vendedor (publicação automática, 0420).
  const loginAdm = await http('POST', '/api/auth/login', { corpo: { email: adminCred.email, senha: adminCred.senha } });
  const adm = loginAdm.status === 200 ? await entrar(adminCred.email, adminCred.senha) : null;
  console.log(adm ? '  admin: login ok' : `  admin: sem login (HTTP ${loginAdm.status}); senha em admin.json desatualizada? Saúde e aprovação manual puladas.`);
  if (adm) {
    const saude = exigir(await http('GET', '/api/admin/saude', { p: adm }), 200, 'saúde');
    console.log(`  saúde: ${JSON.stringify(saude.j).slice(0, 600)}`);
  }

  const dono = await vendedor();
  conferir('login do vendedor', !!dono.id);
  const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de teste (será retirada)', descricao: 'Anúncio de teste da publicação; retirado logo depois.', preco_centavos: 1000, quantidade: 1, replica: false,
    campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: 1998, material: 'Aço inox', conservacao: 'MBC' } };
  const c = exigir(await http('POST', '/api/meus-anuncios', { p: dono, corpo: DADOS }), 201, 'criar anúncio');
  const ids: string[] = [];
  for (const f of fotos) {
    await pausa(1500);
    const t = Date.now();
    let r = await http('POST', '/api/fotos', { p: dono, bruto: f });
    if (r.status === 503) { await pausa(2000); r = await http('POST', '/api/fotos', { p: dono, bruto: f }); }
    conferir(`foto ${ids.length + 1} processada pela função real`, r.status === 201, `HTTP ${r.status}, ${Date.now() - t} ms, ${Math.round(f.length / 1024)} KiB`);
    if (r.status !== 201) throw new Error(`foto: ${r.texto.slice(0, 200)}`);
    ids.push(r.j.id as string);
  }
  const e = exigir(await http('PUT', `/api/meus-anuncios/${c.j.id}`, { p: dono, corpo: { ...DADOS, versao: c.j.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: ids[0], papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: ids[1], papel: 'reverso', ordem: 1, alt: 'reverso' }] } }), 200, 'editar');
  const env = exigir(await http('POST', `/api/meus-anuncios/${c.j.id}/acoes`, { p: dono, corpo: { acao: 'enviar', versao: e.j.versao } }), 200, 'enviar');
  let ap = env;
  if (env.j.estado === 'ativo') {
    conferir('anúncio publicado na hora (0420)', true);
  } else {
    conferir('anúncio enviado para moderação (freio da 0420 ligado)', env.j.estado === 'pendente', String(env.j.estado));
    if (!adm) throw new Error('anúncio ficou pendente e não há login do admin para aprovar');
    const fila = exigir(await http('GET', '/api/moderacao/anuncios', { p: adm }), 200, 'fila');
    conferir('fila da moderação mostra o anúncio', JSON.stringify(fila.j).includes(c.j.id as string));
    const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };
    ap = exigir(await http('POST', `/api/moderacao/anuncios/${c.j.id}/decisao`, { p: adm, corpo: { acao: 'aprovar', versao: env.j.versao, checklist: CHK } }), 200, 'aprovar');
    conferir('admin aprovou', true);
  }
  const codigo = String(c.j.codigo).replace('#', '');
  await pausa(1500);
  const lista = exigir(await http('GET', '/api/anuncios?q=teste'), 200, 'busca');
  conferir('busca pública encontra o anúncio', JSON.stringify(lista.j).includes(codigo));
  const det = exigir(await http('GET', `/api/anuncios/${codigo}`), 200, 'detalhe');
  const url = (det.j.fotos as { url: string }[])[0]?.url ?? '';
  const foto = await fetch(new URL(url, ORIGEM));
  const corpoFoto = Buffer.from(await foto.arrayBuffer());
  conferir('foto pública (WebP do processador)', foto.status === 200 && foto.headers.get('content-type') === 'image/webp', `${foto.status} ${foto.headers.get('content-type')} ${Math.round(corpoFoto.length / 1024)} KiB`);
  const html = await http('GET', `/anuncio/${codigo}`);
  conferir('página HTML do anúncio com metadados', html.status === 200 && /property="og:title"/.test(html.texto), `HTTP ${html.status}`);
  conferir('404 real para anúncio inexistente', (await http('GET', '/anuncio/NUM-99999999')).status === 404);
  // 0480 (opcional, SMOKE_NUMISTA=1): espera o agendador achar a ficha do 1 real 1998 no Numista (até 2,5 min) antes de retirar.
  if (process.env.SMOKE_NUMISTA === '1') {
    let ficha: unknown = null;
    for (let i = 0; i < 30 && !ficha; i++) {
      await pausa(5000);
      const d = await http('GET', `/api/anuncios/${codigo}`);
      if (d.status === 200 && Array.isArray(d.j.ficha_numista)) ficha = { ficha_numista: d.j.ficha_numista, campos: d.j.campos_dominio };
    }
    conferir('ficha do Numista na página do anúncio (0480)', Boolean(ficha), JSON.stringify(ficha));
  }
  // limpeza: retira o anúncio
  const versao = ap === env ? (env.j.versao as number) : ((ap.j.versao as number | undefined) ?? (env.j.versao as number) + 1);
  const ret = await http('POST', `/api/meus-anuncios/${c.j.id}/acoes`, { p: dono, corpo: { acao: 'remover', versao } });
  conferir('anúncio de teste retirado', ret.status === 200, `HTTP ${ret.status}`);
  await pausa(1500);
  conferir('busca não mostra mais o anúncio', !JSON.stringify((await http('GET', '/api/anuncios?q=teste')).j).includes(codigo));
  fs.writeFileSync(path.join(DIR, 'smoke-ultimo.json'), JSON.stringify({ quando: new Date().toISOString(), falhas, anuncio: c.j.id }, null, 2));
} catch (e) {
  falhas++;
  console.log(`FALHOU fluxo interrompido: ${(e as Error).message.replace(SEC, '<secreta>')}`);
}
console.log(falhas ? `\n${falhas} falha(s)` : '\nfumaça: tudo certo');
process.exitCode = falhas ? 1 : 0;
