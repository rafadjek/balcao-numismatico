/**
 * Busca por foto (M2, A60): a pessoa escolhe a foto, ela sobe pelo mesmo caminho do Anunciar (reduzida no aparelho,
 * POST /fotos) e a IA devolve só PALAVRAS de busca. Nunca promete achar a mesma peça. A foto é apagada depois.
 */
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { IA_MSG_INDISPONIVEL } from '@balcao/shared/dominio';
import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { carregarApi, useSessao } from '../conta/comum';
import { enviarComRepeticao, mensagemErroFoto } from '../anunciar/fotos';
import { prepararFoto } from '../anunciar/reduzir';
import { textoUsosRestantes } from '../anunciar/ia';
import { CabecaEstimativa, EsperaIa, ModalConsentimentoIa, NaoSabeIa, useIa } from '../anunciar/ia-ui';

const TIPOS_ACEITOS = 'image/jpeg,image/png,image/webp';

interface Props {
  aoFechar: () => void;
  aoEscolherTermo: (termo: string) => void;
}

export function BuscaPorFoto({ aoFechar, aoEscolherTermo }: Props) {
  const { estado: sessao } = useSessao();
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus(), []);
  const logado = sessao.fase === 'pronta' && !sessao.sessao.visitante && sessao.sessao.escopo === 'completo';

  return (
    <section className="busca-foto" aria-labelledby="busca-foto-t">
      <div className="busca-foto__topo">
        <h2 id="busca-foto-t" ref={titulo} tabIndex={-1}>
          Buscar por foto
        </h2>
        <button type="button" className="botao-texto" onClick={aoFechar}>
          <Icone nome="fechar" tamanho={20} />
          Fechar<span className="so-leitor"> a busca por foto</span>
        </button>
      </div>
      {sessao.fase === 'carregando' && <p className="busca-foto__texto">Conferindo sua conta…</p>}
      {sessao.fase !== 'carregando' && !logado && (
        <>
          <p className="busca-foto__texto">Tire ou escolha a foto de uma peça e a IA sugere palavras para a busca. Para usar, entre na sua conta.</p>
          <div className="busca-foto__acoes">
            <Link href="/entrar" className="botao botao--primario">
              Entrar para buscar por foto
            </Link>
            <Link href="/cadastro" className="botao botao--secundario">
              Criar conta
            </Link>
          </div>
        </>
      )}
      {logado && <Fluxo aoEscolherTermo={aoEscolherTermo} />}
    </section>
  );
}

type Envio = { fase: 'nada' } | { fase: 'preparando' | 'enviando'; previa?: string } | { fase: 'erro'; mensagem: string } | { fase: 'enviada'; previa: string };

function Fluxo({ aoEscolherTermo }: { aoEscolherTermo: (t: string) => void }) {
  const ia = useIa<{ termos: string[] }>('POST /ia/busca');
  const [envio, setEnvio] = useState<Envio>({ fase: 'nada' });
  const camera = useRef<HTMLInputElement>(null);
  const arquivo = useRef<HTMLInputElement>(null);
  const fotoId = useRef<string | null>(null);
  const previa = useRef<string | null>(null);

  // A foto só serve para esta consulta: some do servidor assim que a IA responde (ou quando a pessoa desiste).
  function apagarFoto() {
    const id = fotoId.current;
    fotoId.current = null;
    if (id) void carregarApi().then((api) => api.chamar('DELETE /fotos/:id', { params: { id } }));
  }
  const fase = ia.estado.fase;
  useEffect(() => {
    if (fase === 'pronto' || fase === 'indisponivel' || fase === 'falha' || fase === 'ocioso') apagarFoto();
  }, [fase]);
  useEffect(
    () => () => {
      apagarFoto();
      if (previa.current) URL.revokeObjectURL(previa.current);
    },
    [],
  );

  async function escolher(e: ChangeEvent<HTMLInputElement>) {
    const arq = e.target.files?.[0];
    e.target.value = '';
    if (!arq) return;
    ia.limpar();
    apagarFoto();
    if (previa.current) URL.revokeObjectURL(previa.current);
    previa.current = null;
    setEnvio({ fase: 'preparando' });
    const pronta = await prepararFoto(arq);
    if (!pronta.ok) return setEnvio({ fase: 'erro', mensagem: pronta.mensagem });
    const url = URL.createObjectURL(pronta.blob);
    previa.current = url;
    setEnvio({ fase: 'enviando', previa: url });
    const api = await carregarApi();
    const r = await enviarComRepeticao(() => api.enviarFoto(pronta.blob), (ms) => new Promise((ok) => setTimeout(ok, ms)));
    if (!r.ok) {
      if (r.erro.tipo === 'cancelada') return setEnvio({ fase: 'nada' });
      return setEnvio({ fase: 'erro', mensagem: r.erro.tipo === 'api' ? mensagemErroFoto(r.erro.codigo, r.erro.status, r.erro) : r.erro.mensagem });
    }
    const id = (r.dados as { id: string }).id;
    fotoId.current = id;
    setEnvio({ fase: 'enviada', previa: url });
    ia.identificar(id);
  }

  const est = ia.estado;
  const ocupado = envio.fase === 'preparando' || envio.fase === 'enviando' || est.fase === 'esperando';
  const foto = envio.fase === 'enviando' || envio.fase === 'enviada' ? envio.previa : undefined;

  return (
    <div className="busca-foto__corpo">
      <p className="busca-foto__texto">A IA olha a foto e sugere palavras para procurar. São só palavras de busca: os anúncios que aparecem podem não ser da mesma peça.</p>
      <div className="busca-foto__linha">
        {foto && <img className="busca-foto__previa" src={foto} alt="Prévia da foto escolhida" width={96} height={96} />}
        <div className="busca-foto__acoes">
          <button type="button" className="botao botao--secundario" aria-disabled={ocupado || undefined} onClick={() => !ocupado && camera.current?.click()}>
            <Icone nome="camera" tamanho={20} />
            {foto ? 'Tirar outra' : 'Tirar foto'}
          </button>
          <button type="button" className="botao botao--secundario" aria-disabled={ocupado || undefined} onClick={() => !ocupado && arquivo.current?.click()}>
            <Icone nome="pasta" tamanho={20} />
            Da galeria
          </button>
        </div>
        <input ref={camera} hidden type="file" accept={TIPOS_ACEITOS} capture="environment" data-slot="busca-camera" onChange={(e) => void escolher(e)} />
        <input ref={arquivo} hidden type="file" accept={TIPOS_ACEITOS} data-slot="busca-arquivo" onChange={(e) => void escolher(e)} />
      </div>

      {envio.fase === 'preparando' && <p role="status" className="busca-foto__texto">Reduzindo a foto…</p>}
      {envio.fase === 'enviando' && <p role="status" className="busca-foto__texto">Enviando a foto…</p>}
      {envio.fase === 'erro' && (
        <Aviso tom="erro" viva>
          {envio.mensagem}
        </Aviso>
      )}
      {est.fase === 'esperando' && <EsperaIa lento={est.lento} aoCancelar={ia.cancelar} texto="Procurando palavras para a busca…" />}
      {est.fase === 'indisponivel' && (
        <Aviso tom="info" viva>
          {IA_MSG_INDISPONIVEL.replace('Preencha os campos à mão.', 'Use o campo de busca acima.')}
        </Aviso>
      )}
      {est.fase === 'falha' && (
        <Aviso tom={est.falha.tipo === 'limite' ? 'aviso' : 'erro'} viva>
          {est.falha.mensagem.replace(' Os campos continuam como estavam.', '').replace('preencha à mão', 'use o campo de busca')}
        </Aviso>
      )}
      {est.fase === 'pronto' && (
        <div className="estimativa">
          <CabecaEstimativa rotulo={est.dados.rotulo} />
          <h3 className="busca-foto__h3" id="termos-ia">
            Palavras sugeridas
          </h3>
          <ul className="termos-ia" aria-labelledby="termos-ia">
            {est.dados.termos.map((t) => (
              <li key={t}>
                <button type="button" className="chip termos-ia__termo" onClick={() => aoEscolherTermo(t)}>
                  <Icone nome="busca" tamanho={18} />
                  <span>{t}</span>
                  <span className="so-leitor">: buscar por esta palavra</span>
                </button>
              </li>
            ))}
          </ul>
          <NaoSabeIa itens={est.dados.nao_sabe} />
          <p className="estimativa__usos">{textoUsosRestantes(est.dados.usos_restantes)}</p>
        </div>
      )}
      {est.fase === 'consentir' && <ModalConsentimentoIa denovo={est.denovo} enviando={est.enviando} erro={est.erro} aoAceitar={ia.aceitar} aoRecusar={ia.recusar} />}
    </div>
  );
}
