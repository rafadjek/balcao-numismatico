import { useEffect, useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { AvisoFalha, dataHoraBr, traduzirErro, useCarga, useEnvio, type Falha } from '../conta/comum';
import { ModalReautenticar } from '../conta/Reautenticar';

interface Painel {
  conexao: 'desligado' | 'aguardando_qr' | 'conectado' | 'desconectado' | 'banido';
  atualizado_em: string | null;
  qr: string | null;
  qr_expira_em: string | null;
  chip_confirmado_em: string | null;
  ligado: boolean;
  estado: 'desligado' | 'ok' | 'degradado';
  fila: { pendentes: number; enviados_hora: number; enviados_dia: number; falhas_dia: number; por_hora: number; por_dia: number };
  contatos: number;
  vinculados: number;
}

const CONEXAO: Record<Painel['conexao'], string> = {
  desligado: 'O robô ainda não deu sinal (a máquina do Google Cloud não está ligada ou não chegou a falar com o site).',
  aguardando_qr: 'O robô está esperando a leitura do QR pelo celular do chip.',
  conectado: 'Celular conectado. O robô está recebendo e enviando.',
  desconectado: 'O celular desconectou. O robô tenta voltar sozinho; se não voltar, leia o QR de novo.',
  banido: 'O WhatsApp bloqueou este número. Os envios pararam.',
};

/** QR desenhado aqui (SVG com quadradinhos): nenhum serviço de fora vê o código. */
function Qr({ texto }: { texto: string }) {
  const [svg, setSvg] = useState<{ n: number; d: string } | null>(null);
  useEffect(() => {
    let vivo = true;
    void import('qrcode-generator').then(({ default: qrcode }) => {
      const q = qrcode(0, 'L');
      q.addData(texto);
      q.make();
      const n = q.getModuleCount();
      let d = '';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
      if (vivo) setSvg({ n, d });
    });
    return () => {
      vivo = false;
    };
  }, [texto]);
  if (!svg) return <p role="status">Montando o QR…</p>;
  return (
    <svg className="whats-qr" viewBox={`-4 -4 ${svg.n + 8} ${svg.n + 8}`} role="img" aria-label="QR para conectar o WhatsApp do robô">
      <rect x={-4} y={-4} width={svg.n + 8} height={svg.n + 8} fill="#fff" />
      <path d={svg.d} fill="#000" />
    </svg>
  );
}

/** Painel do WhatsApp (M3): aparelho, QR (senha confirmada), chip exclusivo e a fila de envios com os tetos. */
export function AdminWhatsapp() {
  const { estado, recarregar, definir } = useCarga<Painel>('GET /admin/whatsapp');
  const [pedido, setPedido] = useState<'qr' | 'chip' | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState('');
  const { enviando, executar } = useEnvio();

  if (estado.fase === 'carregando') return <p role="status">Carregando o WhatsApp…</p>;
  if (estado.fase !== 'ok')
    return (
      <p>
        Não deu para carregar o painel do WhatsApp.{' '}
        <button type="button" className="botao-texto" onClick={recarregar}>
          Tentar de novo
        </button>
      </p>
    );
  const p = estado.dados;

  async function aplicar() {
    const qual = pedido;
    setPedido(null);
    setFalha(null);
    setAviso('');
    const r = await executar((api) => (qual === 'qr' ? api.chamar<Painel>('GET /admin/whatsapp/qr') : api.chamar<Painel>('POST /admin/whatsapp/chip', { corpo: { confirmacao: true } })));
    if (!r) return;
    if (!r.ok) return setFalha(traduzirErro(r.erro));
    definir(r.dados);
    if (qual === 'chip') setAviso('Chip exclusivo confirmado. A confirmação ficou no registro de auditoria.');
    else if (!r.dados.qr) setAviso('Ainda não há QR. Ele aparece quando o robô estiver esperando a leitura; tente de novo em alguns segundos.');
  }

  const pronto = p.ligado && p.chip_confirmado_em && p.conexao === 'conectado';
  return (
    <div className="whats-admin">
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <p className="whats-admin__estado" data-ok={pronto || undefined}>
        <Icone nome={pronto ? 'escudoCerto' : 'relogio'} tamanho={22} />
        <span>
          {CONEXAO[p.conexao]}
          {p.atualizado_em && <span className="adm-nota"> Último sinal: {dataHoraBr(p.atualizado_em)}.</span>}
        </span>
      </p>
      <dl className="adm-canal__dados whats-admin__dados">
        <div>
          <dt>Chip exclusivo</dt>
          <dd>{p.chip_confirmado_em ? `confirmado em ${dataHoraBr(p.chip_confirmado_em)}` : 'não confirmado: o robô não envia nada'}</dd>
        </div>
        <div>
          <dt>Enviadas na última hora</dt>
          <dd>
            {p.fila.enviados_hora} de {p.fila.por_hora}
          </dd>
        </div>
        <div>
          <dt>Enviadas em 24 horas</dt>
          <dd>
            {p.fila.enviados_dia} de {p.fila.por_dia}
          </dd>
        </div>
        <div>
          <dt>Na fila</dt>
          <dd>{p.fila.pendentes}</dd>
        </div>
        <div>
          <dt>Falhas em 24 horas</dt>
          <dd>{p.fila.falhas_dia}</dd>
        </div>
        <div>
          <dt>Números que já escreveram</dt>
          <dd>
            {p.contatos} ({p.vinculados} ligados a uma conta)
          </dd>
        </div>
      </dl>
      {p.qr && p.qr_expira_em && (
        <div className="whats-admin__qr">
          <Qr texto={p.qr} />
          <p className="adm-nota">
            No celular do chip: WhatsApp → Configurações → Dispositivos conectados → Conectar dispositivo, e aponte para este QR. Ele troca a cada minuto (este vale até {dataHoraBr(p.qr_expira_em)});
            se vencer, toque em “Mostrar QR” de novo.
          </p>
        </div>
      )}
      <div className="acoes-linha">
        <Botao variante="secundario" carregando={enviando && pedido === null} onClick={() => setPedido('qr')}>
          Mostrar QR
        </Botao>
        {!p.chip_confirmado_em && (
          <Botao variante="secundario" onClick={() => setPedido('chip')}>
            Confirmar chip exclusivo
          </Botao>
        )}
        <button type="button" className="botao botao--secundario" onClick={recarregar}>
          Atualizar
        </button>
      </div>
      <p className="adm-nota">Ligar ou desligar o WhatsApp fica em Canais, acima. Os tetos (por hora e por dia) e o espaço entre mensagens protegem o número contra bloqueio.</p>
      {pedido && (
        <ModalReautenticar
          titulo={pedido === 'qr' ? 'Mostrar o QR do WhatsApp?' : 'Confirmar o chip exclusivo?'}
          texto={
            pedido === 'qr'
              ? 'Quem ler este QR controla o WhatsApp do robô. Mostre só para conectar o celular do chip. Fica no registro de auditoria. Digite a sua senha para continuar.'
              : 'Confirme só se o chip do robô é usado apenas pelo Balcão (nada de conversas pessoais nele). Fica no registro de auditoria. Digite a sua senha para confirmar.'
          }
          botao={pedido === 'qr' ? 'Mostrar QR' : 'Confirmar chip'}
          aoConcluir={aplicar}
          aoFechar={() => setPedido(null)}
        />
      )}
    </div>
  );
}
