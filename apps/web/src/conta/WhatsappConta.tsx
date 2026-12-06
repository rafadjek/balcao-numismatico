import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, dataBr, dataHoraBr, traduzirErro, useCarga, useEnvio, type Falha } from './comum';

interface Situacao {
  vinculado: boolean;
  vinculado_em: string | null;
  alertas: boolean;
  catalogo: boolean;
  canal_ligado: boolean;
  robo_numero: string | null;
}
interface Codigo {
  codigo: string;
  expira_em: string;
  link: string | null;
}

/** "+55 61 99999-0000" a partir dos dígitos do número do robô (público: é o chip do Balcão, nunca o de uma pessoa). */
function numeroBonito(d: string): string {
  const m = /^(\d{2})(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `+${m[1]} ${m[2]} ${m[3]}-${m[4]}` : `+${d}`;
}

/** WhatsApp da conta (M3): liga o número pelo código de 6 dígitos mandado ao robô; desligar apaga os alertas pelo WhatsApp. */
export function WhatsappConta() {
  const { estado, recarregar, definir } = useCarga<Situacao>('GET /conta/whatsapp');
  const [codigo, setCodigo] = useState<Codigo | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState('');
  const [confirmar, setConfirmar] = useState(false);
  const { enviando, executar } = useEnvio();

  if (estado.fase === 'carregando') return <p role="status">Carregando…</p>;
  if (estado.fase !== 'ok')
    return (
      <p>
        Não deu para carregar agora.{' '}
        <button type="button" className="botao-texto" onClick={recarregar}>
          Tentar de novo
        </button>
      </p>
    );
  const s = estado.dados;

  async function gerar() {
    setFalha(null);
    setAviso('');
    const r = await executar((api) => api.chamar<Codigo>('POST /conta/whatsapp/codigo', { corpo: {} }));
    if (!r) return;
    if (r.ok) return setCodigo(r.dados);
    if (r.erro.tipo === 'api' && r.erro.codigo === 'LIMITE_ATINGIDO') return setFalha({ tipo: 'geral', mensagem: 'Espere um minuto para gerar outro código.', campos: {} });
    setFalha(traduzirErro(r.erro));
  }
  async function desligar() {
    setFalha(null);
    const r = await executar((api) => api.chamar('DELETE /conta/whatsapp'));
    setConfirmar(false);
    if (!r) return;
    if (r.ok) {
      definir({ ...s, vinculado: false, vinculado_em: null, alertas: false, catalogo: false });
      setCodigo(null);
      return setAviso('WhatsApp desligado da conta. Os alertas pelo WhatsApp foram apagados; os do sino continuam.');
    }
    setFalha(traduzirErro(r.erro));
  }

  if (!s.canal_ligado && !s.vinculado) {
    return <p>O WhatsApp do Balcão ainda não está funcionando. Quando estiver, você poderá receber alertas e falar com o robô por aqui.</p>;
  }
  return (
    <div className="whats-conta">
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} contagem />
      {s.vinculado ? (
        <>
          <p className="whats-conta__estado">
            <Icone nome="escudoCerto" tamanho={22} />
            <span>
              WhatsApp ligado{s.vinculado_em ? ` desde ${dataBr(s.vinculado_em)}` : ''}.{' '}
              {s.alertas ? 'Alertas pelo WhatsApp: ligados.' : 'Para receber alertas lá, faça uma busca pelo robô e responda SIM.'}
            </span>
          </p>
          <p className="adm-nota">Seu número fica cifrado e nunca aparece no site. Pelo robô você busca peças, vê seus anúncios e marca uma venda.</p>
          <div className="acoes-linha">
            <Link href="/alertas" className="botao botao--secundario">
              Ver alertas
            </Link>
            {confirmar ? (
              <>
                <Botao variante="perigo" carregando={enviando} textoCarregando="Desligando…" onClick={() => void desligar()}>
                  Sim, desligar
                </Botao>
                <Botao variante="secundario" onClick={() => setConfirmar(false)}>
                  Cancelar
                </Botao>
              </>
            ) : (
              <Botao variante="secundario" onClick={() => setConfirmar(true)}>
                Desligar WhatsApp
              </Botao>
            )}
          </div>
        </>
      ) : (
        <>
          <p>Receba alertas de peças novas e use o robô do Balcão no WhatsApp. Seu número fica cifrado e nunca aparece no site.</p>
          {codigo ? (
            <div className="whats-codigo">
              <p className="whats-codigo__rotulo">Seu código (vale até {dataHoraBr(codigo.expira_em)}):</p>
              <p className="whats-codigo__numero" aria-label={`Código ${codigo.codigo.split('').join(' ')}`}>
                {codigo.codigo}
              </p>
              {codigo.link ? (
                <>
                  <a href={codigo.link} className="botao botao--verde" target="_blank" rel="noopener noreferrer">
                    <Icone nome="conversa" tamanho={20} />
                    Abrir o WhatsApp e enviar
                  </a>
                  <p className="adm-nota">
                    Abre a conversa com o Balcão ({numeroBonito(s.robo_numero ?? '')}) com a mensagem <strong>VINCULAR {codigo.codigo}</strong> já escrita. É só enviar.
                  </p>
                </>
              ) : (
                <p className="adm-nota">
                  Mande <strong>VINCULAR {codigo.codigo}</strong> para o WhatsApp do Balcão.
                </p>
              )}
            </div>
          ) : (
            <div className="acoes-linha">
              <Botao carregando={enviando} textoCarregando="Gerando…" onClick={() => void gerar()}>
                <Icone nome="conversa" tamanho={20} />
                Ligar meu WhatsApp
              </Botao>
            </div>
          )}
        </>
      )}
    </div>
  );
}
