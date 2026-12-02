import { useEffect, useRef, useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { traduzirErro, useContagem, useEnvio, type Falha } from '../conta/comum';
import { duracao, linkExterno, telefoneLegivel, type Visao } from './util';

interface Props {
  visao: Visao;
  anuncioId: string;
  codigo: string;
  vendedor: string;
}

type Revelado = { tipo: 'telefone'; telefone: string; link_externo: string } | { tipo: 'email'; email: string };
type Fase =
  | { t: 'fechado' }
  | { t: 'confirmar' }
  | { t: 'revelado'; tipo: 'telefone'; telefone: string; link: string | null }
  | { t: 'revelado'; tipo: 'email'; email: string }
  | { t: 'sem' }
  | { t: 'bloqueado' };

function Limite({ tentarEm }: { tentarEm?: string }) {
  const falta = useContagem(tentarEm);
  return (
    <Aviso tom="aviso" viva>
      Você chegou ao limite de 20 contatos por dia. {falta > 0 ? `Volta em ${duracao(falta)}.` : 'Já dá para tentar de novo.'}
    </Aviso>
  );
}

/** "Ver contato": só para quem entrou, com confirmação antes. Telefone, e-mail e link só existem no HTML depois da revelação. */
export function Contato({ visao, anuncioId, codigo, vendedor }: Props) {
  const [fase, setFase] = useState<Fase>({ t: 'fechado' });
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const painel = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const voltarFoco = useRef(false);

  useEffect(() => {
    if (fase.t !== 'fechado') painel.current?.focus();
    else if (voltarFoco.current) {
      voltarFoco.current = false;
      botao.current?.focus();
    }
  }, [fase.t]);

  if (visao.fase === 'carregando') return <div className="botao botao--primario botao--cheio botao--espera" aria-hidden="true" />;
  if (visao.fase === 'visitante') {
    return (
      <>
        <Link href={`/entrar?voltar=${encodeURIComponent(`/anuncio/${codigo.slice(1)}`)}`} className="botao botao--primario botao--cheio">
          Ver contato
        </Link>
        <p className="acoes__ajuda">Entre para ver o contato.</p>
      </>
    );
  }

  async function revelar() {
    setFalha(null);
    const r = await executar((api) => api.chamar<Revelado>('POST /anuncios/:id/contato', { params: { id: anuncioId } }));
    if (!r) return;
    if (r.ok) {
      const d = r.dados;
      return setFase(d.tipo === 'email' ? { t: 'revelado', tipo: 'email', email: d.email } : { t: 'revelado', tipo: 'telefone', telefone: d.telefone, link: linkExterno(d.link_externo) });
    }
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'SEM_CONTATO') return setFase({ t: 'sem' });
    if (r.erro.tipo === 'api' && r.erro.codigo === 'BLOQUEADO') return setFase({ t: 'bloqueado' });
    setFalha(traduzirErro(r.erro));
  }

  if (fase.t === 'fechado') {
    return (
      <button ref={botao} type="button" className="botao botao--primario botao--cheio" onClick={() => setFase({ t: 'confirmar' })}>
        <Icone nome="telefone" tamanho={22} />
        Ver contato
      </button>
    );
  }

  if (fase.t === 'revelado') {
    return (
      <section className="contato contato--aberto" aria-labelledby="contato-titulo" tabIndex={-1} ref={painel}>
        <h2 id="contato-titulo">Contato de {vendedor}</h2>
        {fase.tipo === 'email' ? (
          <>
            <p className="contato__telefone contato__telefone--email">
              <Icone nome="envelope" tamanho={22} />
              <a href={`mailto:${fase.email}?subject=${encodeURIComponent(`Anúncio ${codigo}`)}`} className="quebra">
                {fase.email}
              </a>
            </p>
            <p className="contato__nota">Escreva para este e-mail citando o código {codigo}, para o vendedor saber de qual peça você fala.</p>
          </>
        ) : (
          <p className="contato__telefone">
            <Icone nome="telefone" tamanho={22} />
            <a href={`tel:${fase.telefone}`} className="codigo">
              {telefoneLegivel(fase.telefone)}
            </a>
          </p>
        )}
        {fase.tipo === 'telefone' && fase.link && (
          <a href={fase.link} className="botao botao--secundario botao--cheio" target="_blank" rel="noopener noreferrer">
            Abrir conversa
            <Icone nome="externo" tamanho={20} />
            <span className="so-leitor"> (abre em outra aba)</span>
          </a>
        )}
        <p className="contato__nota">A conversa e o pagamento acontecem fora do Balcão. O Balcão não garante a negociação: confira a peça antes de pagar.</p>
      </section>
    );
  }

  if (fase.t === 'sem' || fase.t === 'bloqueado') {
    return (
      <div className="contato" tabIndex={-1} ref={painel}>
        <Aviso tom="info" viva>
          {fase.t === 'sem' ? (
            <>
              <strong>Sem contato disponível.</strong> Este vendedor ainda não cadastrou um telefone ou e-mail de contato.
            </>
          ) : (
            'Você não pode ver o contato deste vendedor.'
          )}
        </Aviso>
      </div>
    );
  }

  return (
    <section className="contato" aria-labelledby="contato-pergunta" tabIndex={-1} ref={painel}>
      <h2 id="contato-pergunta">Ver o contato de {vendedor}?</h2>
      <p>O Balcão registra quem viu o contato, de qual anúncio e quando. Cada conta pode ver até 20 contatos por dia.</p>
      {falha?.tipo === 'limite' ? (
        <Limite tentarEm={falha.tentarEm} />
      ) : (
        falha && (
          <Aviso tom="erro" viva>
            {falha.tipo === 'indisponivel' ? 'O serviço está fora do ar agora. Tente de novo em alguns minutos.' : falha.mensagem}
          </Aviso>
        )
      )}
      <div className="acoes-linha">
        <Botao carregando={enviando} textoCarregando="Buscando…" onClick={() => void revelar()}>
          Mostrar o contato
        </Botao>
        <button
          type="button"
          className="botao botao--secundario"
          onClick={() => {
            voltarFoco.current = true;
            setFalha(null);
            setFase({ t: 'fechado' });
          }}
        >
          Agora não
        </button>
      </div>
    </section>
  );
}
