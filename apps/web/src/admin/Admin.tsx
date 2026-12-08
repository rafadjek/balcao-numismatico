import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import type { SaudeAdmin } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { AreaTexto } from '../ui/AreaTexto';
import { Selecao } from '../ui/Selecao';
import { Icone, type NomeIcone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { SeloCanal, type EstadoCanal } from '../ui/SeloCanal';
import { AvisoFalha, CartelaCarregando, CartelaConta, ErroCarga, PedeEntrar, dataBr, dataHoraBr, traduzirErro, useCarga, useEnvio, useSessao, type Falha } from '../conta/comum';
import { ModalReautenticar } from '../conta/Reautenticar';
import { AdminWhatsapp } from './AdminWhatsapp';
import { AdminCatalogo, AdminFacebook } from './AdminFacebook';
import { AdminPlanos } from './AdminPlanos';

type Saude = z.infer<typeof SaudeAdmin>;
type NomeCanal = Saude['canais'][number]['nome'];
type EstadoContrato = Saude['canais'][number]['estado'];

const NOME_CANAL: Record<NomeCanal, string> = { whatsapp: 'WhatsApp', ia: 'Identificação por foto (IA)', facebook: 'Facebook', email: 'E-mail' };
const ESTADO: Record<EstadoContrato, EstadoCanal> = { ligado: 'ok', degradado: 'degradado', desligado: 'desligado', aguardando_credencial: 'aguardando', sem_dado: 'semdado' };
const EXPLICA: Record<EstadoContrato, string> = {
  ligado: 'Funcionando.',
  degradado: 'Ligado, mas com falhas. O site segue funcionando sem este canal.',
  desligado: 'Desligado por um administrador. O site segue funcionando sem este canal.',
  aguardando_credencial: 'Falta cadastrar a credencial no servidor. O site segue funcionando sem este canal.',
  sem_dado: 'Ainda não há medição deste canal. Isso não quer dizer que esteja tudo bem.',
};
/** Códigos que o banco grava; código desconhecido aparece como está (só letras, números e _, conferido no contrato). */
const ERRO_CANAL: Record<string, string> = {
  SEM_CHECAGEM: 'Ligado, esperando a primeira checagem',
  CHECAGEM_FALHOU: 'A checagem falhou',
  TEMPO_ESGOTADO: 'O serviço demorou demais para responder',
  TRAVA_VENCIDA: 'Um envio travou e foi abandonado',
  FALHA_ENVIO: 'O envio de uma mensagem falhou',
  AGUARDANDO_CREDENCIAL: 'nenhum', // o selo já diz "Aguardando credencial"
};
const textoErroCanal = (c: string | null): string => (c === null ? 'nenhum' : (ERRO_CANAL[c] ?? `código ${c}`));

/* ---------- Acesso ---------- */
function NaoEncontrada() {
  return (
    <div className="simples">
      <h1>Página não encontrada</h1>
      <p>Esta página não existe ou não está disponível.</p>
      <Link href="/" className="botao botao--primario">
        Voltar para o início
      </Link>
    </div>
  );
}

/* ---------- Canais ---------- */
interface Alvo {
  nome: NomeCanal;
  ligar: boolean;
}

function Canais({
  canais,
  aoAlterar,
  aoConflito,
}: {
  canais: Saude['canais'];
  aoAlterar: (nome: NomeCanal, estado: EstadoContrato, versao: number, aviso: string) => void;
  aoConflito: (mensagem: string) => void;
}) {
  const [alvo, setAlvo] = useState<Alvo | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  async function aplicar() {
    if (!alvo) return;
    const { nome, ligar } = alvo;
    const versao = canais.find((c) => c.nome === nome)?.versao ?? 1;
    setAlvo(null);
    setFalha(null);
    // Versão lida em GET /admin/saude (contrato v6); depois do PATCH, a tela guarda a que o servidor devolveu.
    const r = await executar((api) => api.chamar<{ nome: NomeCanal; estado: EstadoContrato; versao: number }>('PATCH /admin/canais/:nome', { params: { nome }, corpo: { ligado: ligar, versao } }));
    if (!r) return;
    if (r.ok) {
      return aoAlterar(nome, r.dados.estado, r.dados.versao, `${NOME_CANAL[nome]}: ${ligar ? 'ligado' : 'desligado'}. A mudança ficou no registro de auditoria.`);
    }
    if (r.erro.tipo === 'api' && r.erro.codigo === 'VERSAO_ALTERADA') {
      return aoConflito(`O canal ${NOME_CANAL[nome]} mudou depois que você abriu o painel. Atualizamos a lista: confira antes de tentar de novo.`);
    }
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <AvisoFalha falha={falha} contagem />
      <ul className="adm-canais">
        {canais.map((c) => {
          const ligado = c.estado === 'ligado' || c.estado === 'degradado';
          const espera = c.estado === 'aguardando_credencial';
          return (
            <li key={c.nome} className="adm-canal">
              <SeloCanal canal={NOME_CANAL[c.nome]} estado={ESTADO[c.estado]} />
              <p className="adm-canal__texto">{EXPLICA[c.estado]}</p>
              <dl className="adm-canal__dados">
                <div>
                  <dt>Última checagem</dt>
                  <dd>{c.ultima_checagem ? dataHoraBr(c.ultima_checagem) : 'sem registro'}</dd>
                </div>
                <div>
                  <dt>Último erro</dt>
                  <dd>{textoErroCanal(c.erro_codigo)}</dd>
                </div>
              </dl>
              <Botao
                variante={ligado ? 'perigo' : 'secundario'}
                motivoDesabilitado={espera ? 'Cadastre a credencial antes de ligar.' : undefined}
                onClick={() => setAlvo({ nome: c.nome, ligar: !ligado })}
              >
                {ligado ? 'Desligar' : 'Ligar'}
                <span className="so-leitor"> {NOME_CANAL[c.nome]}</span>
              </Botao>
            </li>
          );
        })}
      </ul>
      {enviando && (
        <p className="estado-preparo" role="status">
          <Icone nome="relogio" tamanho={20} />
          <span>Aplicando a mudança…</span>
        </p>
      )}
      {alvo && (
        <ModalReautenticar
          titulo={alvo.ligar ? `Ligar ${NOME_CANAL[alvo.nome]}?` : `Desligar ${NOME_CANAL[alvo.nome]}?`}
          texto={
            alvo.ligar
              ? 'O canal volta a receber e enviar mensagens. A mudança fica no registro de auditoria. Digite a sua senha para confirmar.'
              : 'O canal para de receber e enviar mensagens para todos, e o site segue funcionando sem ele. A mudança fica no registro de auditoria. Digite a sua senha para confirmar.'
          }
          botao={alvo.ligar ? `Ligar ${NOME_CANAL[alvo.nome]}` : `Desligar ${NOME_CANAL[alvo.nome]}`}
          perigo={!alvo.ligar}
          aoConcluir={aplicar}
          aoFechar={() => setAlvo(null)}
        />
      )}
    </>
  );
}

/* ---------- Cotas ---------- */
type NivelCota = 'semdado' | 'ok' | 'aviso' | 'bloqueio';
export function nivelDaCota(pct: number | null): NivelCota {
  if (pct === null) return 'semdado';
  if (pct >= 95) return 'bloqueio';
  if (pct >= 80) return 'aviso';
  return 'ok';
}
const TEXTO_COTA: Record<NivelCota, { icone: NomeIcone; texto: string }> = {
  semdado: { icone: 'info', texto: 'Sem dado. Ainda não há medição; não conta como “ok”.' },
  ok: { icone: 'certo', texto: 'Dentro do limite.' },
  aviso: { icone: 'alerta', texto: 'Perto do limite (aviso a partir de 80%). Vale limpar ou conferir o uso.' },
  bloqueio: { icone: 'errado', texto: 'Limite atingido (95%). Novos envios de fotos estão bloqueados até liberar espaço.' },
};

function Cota({ rotulo, pct }: { rotulo: string; pct: number | null }) {
  const nivel = nivelDaCota(pct);
  const { icone, texto } = TEXTO_COTA[nivel];
  const numero = pct === null ? 'Sem dado' : `${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% usado`;
  return (
    <div className={`adm-cota adm-cota--${nivel}`}>
      <div className="adm-cota__linha">
        <h3>{rotulo}</h3>
        <p className="adm-cota__numero">{numero}</p>
      </div>
      <meter className="adm-meter" min={0} max={100} low={79.99} high={94.99} optimum={0} value={pct ?? 0} aria-label={`${rotulo}: ${pct === null ? 'sem dado' : `${pct}% usado`}`} />
      <p className="adm-cota__estado">
        <Icone nome={icone} tamanho={20} />
        <span>{texto}</span>
      </p>
    </div>
  );
}

/** Chamadas à IA por foto hoje contra o teto global do dia (zera à meia-noite de Brasília). */
function CotaIa({ ia }: { ia: Saude['ia'] }) {
  if (!ia) return <Cota rotulo="IA por foto" pct={null} />;
  const pct = ia.teto_dia > 0 ? Math.min(100, (ia.chamadas_hoje / ia.teto_dia) * 100) : 100;
  const nivel: NivelCota = ia.chamadas_hoje >= ia.teto_dia ? 'bloqueio' : nivelDaCota(pct);
  const texto =
    nivel === 'bloqueio'
      ? 'Teto do dia atingido. A IA responde “indisponível” e volta à meia-noite.'
      : nivel === 'aviso'
        ? 'Perto do teto do dia. Ao chegar nele, a IA para até a meia-noite.'
        : 'Dentro do teto do dia.';
  const icone: NomeIcone = nivel === 'bloqueio' ? 'errado' : nivel === 'aviso' ? 'alerta' : 'certo';
  const numero = `${ia.chamadas_hoje.toLocaleString('pt-BR')} de ${ia.teto_dia.toLocaleString('pt-BR')} hoje`;
  return (
    <div className={`adm-cota adm-cota--${nivel}`}>
      <div className="adm-cota__linha">
        <h3>IA por foto</h3>
        <p className="adm-cota__numero">{numero}</p>
      </div>
      <meter className="adm-meter" min={0} max={100} low={79.99} high={94.99} optimum={0} value={pct} aria-label={`IA por foto: ${numero}`} />
      <p className="adm-cota__estado">
        <Icone nome={icone} tamanho={20} />
        <span>{texto}</span>
      </p>
    </div>
  );
}

/* ---------- Backup ---------- */
/** Último backup completo. "falhou" = nenhum completo concluído nas últimas 26 h (o servidor decide; sem execução = sem dado). */
function Backup({ b }: { b: Saude['ultimo_backup'] }) {
  const nivel: NivelCota = b.estado === 'ok' ? 'ok' : b.estado === 'falhou' ? 'bloqueio' : 'semdado';
  const texto =
    b.estado === 'ok'
      ? 'Cópia completa concluída nas últimas 26 horas.'
      : b.estado === 'falhou'
        ? b.em
          ? 'Nenhuma cópia completa nas últimas 26 horas. Confira o registro da tarefa diária no GitHub.'
          : 'Nenhuma cópia completa concluída até agora. Confira o registro da tarefa diária no GitHub.'
        : 'Sem dado. Nenhum backup registrado ainda; não conta como “ok”.';
  return (
    <div className={`adm-cota adm-cota--${nivel}`}>
      <div className="adm-cota__linha">
        <h3>Cópia completa</h3>
        <p className="adm-cota__numero">{b.em ? `${b.estado === 'falhou' ? 'última: ' : ''}${dataHoraBr(b.em)}` : 'Sem dado'}</p>
      </div>
      <p className="adm-cota__estado">
        <Icone nome={TEXTO_COTA[nivel].icone} tamanho={20} />
        <span>{texto}</span>
      </p>
    </div>
  );
}

type Prazo = Saude['prazos'][number];
const NOME_PRAZO: Record<Prazo['nome'], string> = { oauth_drive: 'Acesso ao Google Drive', disparo: 'Chave do disparo diário' };
const NIVEL_PRAZO: Record<Prazo['alerta'], NivelCota> = { ok: 'ok', '30': 'aviso', '14': 'bloqueio', '7': 'bloqueio', '1': 'bloqueio', vencido: 'bloqueio', sem_dado: 'semdado' };
const TEXTO_PRAZO: Record<Prazo['alerta'], string> = {
  ok: 'Dentro do prazo.',
  '30': 'Faltam menos de 30 dias. Agende a renovação.',
  '14': 'Faltam menos de 14 dias. Renove agora: a tarefa de prazos já falha de propósito para avisar por e-mail.',
  '7': 'Faltam menos de 7 dias. Renove agora.',
  '1': 'Vence em menos de 1 dia. Renove hoje, ou o backup para.',
  vencido: 'Vencida. O backup automático não roda até a renovação.',
  sem_dado: 'Sem data de vencimento cadastrada. Sem ela o lançamento fica bloqueado.',
};

function Prazos({ prazos }: { prazos: Saude['prazos'] }) {
  return (
    <>
      {prazos.map((p) => {
        const nivel = NIVEL_PRAZO[p.alerta];
        return (
          <div key={p.nome} className={`adm-cota adm-cota--${nivel}`}>
            <div className="adm-cota__linha">
              <h3>{NOME_PRAZO[p.nome]}</h3>
              <p className="adm-cota__numero">{p.vence_em ? `vence em ${dataBr(p.vence_em)}` : 'Sem data'}</p>
            </div>
            <p className="adm-cota__estado">
              <Icone nome={TEXTO_COTA[nivel].icone} tamanho={20} />
              <span>{TEXTO_PRAZO[p.alerta]}</span>
            </p>
          </div>
        );
      })}
    </>
  );
}

/* ---------- Papéis ---------- */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Papel = 'moderador' | 'admin';
const NOME_PAPEL: Record<Papel, string> = { moderador: 'moderador', admin: 'administrador' };

function Papeis() {
  const [conta, setConta] = useState('');
  const [papel, setPapel] = useState<Papel>('moderador');
  const [erro, setErro] = useState('');
  const [motivo, setMotivo] = useState('');
  const [erroMotivo, setErroMotivo] = useState('');
  const [achado, setAchado] = useState<{ conta: string; papel: Papel; concedido: boolean } | null>(null);
  const [pede, setPede] = useState<'conceder' | 'retirar' | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState('');
  const { enviando, executar } = useEnvio();

  async function consultar(e: FormEvent) {
    e.preventDefault();
    setAviso('');
    setFalha(null);
    setAchado(null);
    const id = conta.trim();
    if (!UUID.test(id)) return setErro('Cole o identificador da conta, no formato 00000000-0000-0000-0000-000000000000.');
    setErro('');
    const r = await executar((api) => api.chamar<{ concedido: boolean }>('GET /admin/papeis/:contaId/:papel', { params: { contaId: id, papel } }));
    if (!r) return;
    if (r.ok) return setAchado({ conta: id, papel, concedido: r.dados.concedido });
    if (r.erro.tipo === 'api' && r.erro.status === 404) return setErro('Não achamos esta conta. Confira o identificador.');
    setFalha(traduzirErro(r.erro));
  }

  function pedirConceder() {
    if (motivo.trim().length < 5) return setErroMotivo('Explique o motivo em pelo menos 5 letras. Ele fica no registro de auditoria.');
    setErroMotivo('');
    setPede('conceder');
  }

  async function aplicar() {
    if (!achado || !pede) return;
    const acao = pede;
    setPede(null);
    setFalha(null);
    const params = { contaId: achado.conta, papel: achado.papel };
    const r = await executar((api) =>
      acao === 'conceder' ? api.chamar('PUT /admin/papeis/:contaId/:papel', { params, corpo: { motivo: motivo.trim() } }) : api.chamar('DELETE /admin/papeis/:contaId/:papel', { params }),
    );
    if (!r) return;
    if (r.ok) {
      setAviso(
        acao === 'conceder' ? `Papel de ${NOME_PAPEL[achado.papel]} concedido. Ficou no registro de auditoria.` : `Papel de ${NOME_PAPEL[achado.papel]} retirado. Ficou no registro de auditoria.`,
      );
      setAchado({ ...achado, concedido: acao === 'conceder' });
      return setMotivo('');
    }
    if (r.erro.tipo === 'api' && r.erro.codigo === 'ULTIMO_ADMIN') {
      return setFalha({ tipo: 'geral', codigo: r.erro.codigo, mensagem: 'Não dá para retirar o último administrador. Conceda o papel a outra pessoa antes.', campos: {} });
    }
    setFalha(traduzirErro(r.erro));
  }

  return (
    <>
      <p>Consulte uma conta pelo identificador e conceda ou retire o papel. Toda mudança pede a sua senha e fica no registro de auditoria.</p>
      <form onSubmit={consultar} noValidate className="formulario adm-papeis__form">
        <Campo rotulo="Identificador da conta" name="conta_id" autoComplete="off" spellCheck={false} value={conta} onChange={(e) => setConta(e.target.value)} erro={erro} />
        <Selecao rotulo="Papel" name="papel" value={papel} onChange={(e) => setPapel(e.target.value as Papel)}>
          <option value="moderador">Moderador</option>
          <option value="admin">Administrador</option>
        </Selecao>
        <div className="acoes-linha">
          <Botao type="submit" variante="secundario" carregando={enviando} textoCarregando="Consultando…">
            Consultar
          </Botao>
        </div>
      </form>
      <AvisoFalha falha={falha} contagem />
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      {achado && (
        <div className="adm-papeis__achado">
          <p className="adm-cota__estado">
            <Icone nome={achado.concedido ? 'certo' : 'info'} tamanho={20} />
            <span>{achado.concedido ? `Esta conta é ${NOME_PAPEL[achado.papel]}.` : `Esta conta não é ${NOME_PAPEL[achado.papel]}.`}</span>
          </p>
          {achado.concedido ? (
            <div className="acoes-linha">
              <Botao variante="perigo" onClick={() => setPede('retirar')}>
                Retirar o papel de {NOME_PAPEL[achado.papel]}
              </Botao>
            </div>
          ) : (
            <>
              <AreaTexto
                rotulo="Motivo"
                ajuda="De 5 a 500 letras. Fica no registro de auditoria."
                rows={2}
                maxLength={500}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                erro={erroMotivo}
              />
              <div className="acoes-linha">
                <Botao variante="primario" onClick={pedirConceder}>
                  Conceder o papel de {NOME_PAPEL[achado.papel]}
                </Botao>
              </div>
            </>
          )}
        </div>
      )}
      {pede && achado && (
        <ModalReautenticar
          titulo={pede === 'conceder' ? `Conceder o papel de ${NOME_PAPEL[achado.papel]}?` : `Retirar o papel de ${NOME_PAPEL[achado.papel]}?`}
          texto={
            pede === 'conceder'
              ? 'A conta passa a ter acesso às telas deste papel. Digite a sua senha para confirmar.'
              : 'A conta perde o acesso às telas deste papel agora. Digite a sua senha para confirmar.'
          }
          botao={pede === 'conceder' ? 'Conceder o papel' : 'Retirar o papel'}
          perigo={pede === 'retirar'}
          aoConcluir={aplicar}
          aoFechar={() => setPede(null)}
        />
      )}
    </>
  );
}

/* ---------- Painel ---------- */
function Painel() {
  const { estado, recarregar, definir } = useCarga<Saude>('GET /admin/saude');
  const [aviso, setAviso] = useState('');
  const [conflito, setConflito] = useState('');

  if (estado.fase === 'carregando') return <CartelaCarregando texto="Carregando o painel de saúde…" />;
  if (estado.fase === 'visitante') return <PedeEntrar texto="Entre com a sua conta de administração para continuar." />;
  if (estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Administração</h1>
        <ErroCarga falha={estado.falha} aoTentar={recarregar} />
      </div>
    );
  }
  const s = estado.dados;
  return (
    <div className="pagina-conta">
      <div className="adm-topo">
        <h1>Administração</h1>
        <div className="acoes-linha">
          <button
            type="button"
            className="botao botao--secundario botao--compacto"
            onClick={() => {
              setAviso('');
              setConflito('');
              recarregar();
            }}
          >
            Atualizar painel
          </button>
          <Link href="/admin/pessoas" className="botao botao--secundario botao--compacto">
            Pessoas cadastradas
          </Link>
          <Link href="/moderacao" className="botao botao--secundario botao--compacto">
            Ir para a moderação
          </Link>
        </div>
      </div>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      {conflito && (
        <Aviso tom="aviso" viva>
          {conflito}
        </Aviso>
      )}
      {s.operacao.restaurado && (
        <Aviso tom="erro">Banco restaurado de um backup. As tarefas automáticas e os novos backups estão parados até a conferência da restauração e a liberação pelo responsável técnico.</Aviso>
      )}
      {s.operacao.cadastro_fechado && (
        <Aviso tom="aviso">
          Novos cadastros fechados: há exclusão de conta esperando o diário de supressões há mais de 72 horas. Reabre sozinho quando o diário for enviado e conferido. Quem tenta se cadastrar vê a
          mensagem de serviço fora do ar.
        </Aviso>
      )}
      <CartelaConta icone="desligar" titulo="Canais" nivel={2} id="canais">
        {s.canais.length === 0 ? (
          <p>Nenhum canal cadastrado ainda.</p>
        ) : (
          <Canais
            canais={s.canais}
            aoConflito={(m) => {
              setConflito(m);
              recarregar();
            }}
            aoAlterar={(nome, est, versao, msg) => {
              definir({ ...s, canais: s.canais.map((c) => (c.nome === nome ? { ...c, estado: est, versao } : c)) });
              setAviso(msg);
            }}
          />
        )}
      </CartelaConta>
      <CartelaConta icone="conversa" titulo="WhatsApp do robô" nivel={2} id="whatsapp">
        <AdminWhatsapp />
      </CartelaConta>
      <CartelaConta icone="pessoas" titulo="Página do Facebook" nivel={2} id="facebook">
        <AdminFacebook />
      </CartelaConta>
      <CartelaConta icone="moedas" titulo="Catálogo do dia" nivel={2} id="catalogo">
        <AdminCatalogo />
      </CartelaConta>
      <div className="grade-conta">
        <CartelaConta icone="pasta" titulo="Uso do plano gratuito" nivel={2} id="uso">
          <Cota rotulo="Banco de dados" pct={s.uso.banco_percentual} />
          <Cota rotulo="Arquivos e fotos" pct={s.uso.arquivos_percentual} />
          <CotaIa ia={s.ia} />
          <p className="adm-nota">
            A 80% o painel avisa; a 95% os novos envios de fotos são bloqueados. Não há upgrade automático nem cobrança. O teto da IA protege a cota gratuita do Google e zera à meia-noite.
          </p>
        </CartelaConta>
        <CartelaConta icone="baixar" titulo="Backup" nivel={2} id="backup">
          <Backup b={s.ultimo_backup} />
          <Prazos prazos={s.prazos} />
          <p className="adm-nota">Credenciais: aviso aos 30, 14, 7 e 1 dia do vencimento. Renove, teste o disparo, troque a data e só então revogue a antiga.</p>
        </CartelaConta>
      </div>
      <CartelaConta icone="termometro" titulo="Planos e avisos de uso" nivel={2} id="planos">
        <AdminPlanos />
      </CartelaConta>
      <CartelaConta icone="chave" titulo="Papéis" nivel={2} id="papeis">
        <Papeis />
      </CartelaConta>
    </div>
  );
}

export default function Admin() {
  const { estado, recarregar } = useSessao();
  if (estado.fase === 'carregando')
    return (
      <p className="carregando__texto" role="status">
        Carregando…
      </p>
    );
  if (estado.fase === 'erro') return <ErroCarga falha={estado.falha} aoTentar={recarregar} />;
  if (estado.sessao.visitante) return <PedeEntrar texto="Entre com a sua conta de administração para continuar." />;
  if (!estado.sessao.papeis.includes('admin')) return <NaoEncontrada />;
  return <Painel />;
}
