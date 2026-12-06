import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { AvisoFalha, dataBr, traduzirErro, useCarga, useEnvio, type Falha } from './comum';
import { FACEBOOK_CONSENTIMENTO_VERSAO } from '@balcao/shared/dominio';

interface Situacao {
  consentido: boolean;
  consentido_em: string | null;
  canal_ligado: boolean;
  publicados: number;
  pagina_url: string | null;
}

/**
 * Divulgação na página do Balcão no Facebook (M4, F11): só com a autorização do vendedor. O post leva a foto principal,
 * o título, o preço, a UF e o link do anúncio; nunca telefone ou e-mail. Tirar a autorização retira os posts.
 */
export function FacebookConta() {
  const { estado, recarregar, definir } = useCarga<Situacao>('GET /conta/facebook');
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aviso, setAviso] = useState('');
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

  async function mudar(consentir: boolean) {
    setFalha(null);
    setAviso('');
    const r = await executar((api) => api.chamar<Situacao>('PUT /conta/facebook', { corpo: consentir ? { consentir, versao: FACEBOOK_CONSENTIMENTO_VERSAO } : { consentir } }));
    if (!r) return;
    if (!r.ok) return setFalha(traduzirErro(r.erro));
    definir(r.dados);
    setAviso(consentir ? 'Pronto. Seus próximos anúncios publicados podem aparecer na página do Balcão no Facebook.' : 'Autorização retirada. Os posts dos seus anúncios saem da página em alguns minutos.');
  }

  const pagina = s.pagina_url ? (
    <a href={s.pagina_url} target="_blank" rel="noopener noreferrer">
      página do Balcão no Facebook
    </a>
  ) : (
    'página do Balcão no Facebook'
  );
  return (
    <div className="fb-conta">
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <p>
        Quer mais gente vendo suas peças? Com a sua autorização, cada anúncio publicado pode ir para a {pagina}, com a foto principal, o título, o preço, o estado (UF) e o
        link do anúncio. <strong>Nunca</strong> o seu telefone ou e-mail: quem se interessar fala com você pelo site.
      </p>
      {s.consentido ? (
        <>
          <p className="whats-conta__estado">
            <Icone nome="escudoCerto" tamanho={22} />
            <span>
              Autorizado{s.consentido_em ? ` desde ${dataBr(s.consentido_em)}` : ''}.{' '}
              {s.publicados > 0 ? `${s.publicados === 1 ? '1 anúncio está' : `${s.publicados} anúncios estão`} na página agora.` : 'Nenhum anúncio seu está na página agora.'}
              {!s.canal_ligado && ' A divulgação ainda não começou: os posts saem quando a página estiver ativa.'}
            </span>
          </p>
          <p className="adm-nota">Vendeu, pausou ou removeu um anúncio? O post sai sozinho em poucos minutos.</p>
          <div className="acoes-linha">
            <Botao variante="secundario" carregando={enviando} textoCarregando="Retirando…" onClick={() => void mudar(false)}>
              Não divulgar mais
            </Botao>
          </div>
        </>
      ) : (
        <div className="acoes-linha">
          <Botao carregando={enviando} textoCarregando="Salvando…" onClick={() => void mudar(true)}>
            Autorizar a divulgação
          </Botao>
        </div>
      )}
    </div>
  );
}
