import { useEffect, useState } from 'react';
import { ErroCarga, carregarApi, traduzirErro, type Falha } from '../conta/comum';
import { Link } from '../ui/Link';
import { Leitura } from './Leitura';

interface Texto {
  versao: string;
  vigente_desde: string;
  titulo: string;
  conteudo: string;
}
type Estado = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; texto: Texto };

const diaBr = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : d);

const PAGINAS = {
  termos: {
    titulo: 'Termos de uso',
    veja: [
      { href: '/regras', rotulo: 'Regras de anúncio' },
      { href: '/politica-de-privacidade', rotulo: 'Política de privacidade' },
      { href: '/como-funciona', rotulo: 'Como funciona' },
    ],
  },
  privacidade: {
    titulo: 'Política de privacidade',
    veja: [
      { href: '/termos', rotulo: 'Termos de uso' },
      { href: '/como-funciona', rotulo: 'Como funciona' },
    ],
  },
} as const;

/** Termos de uso e Política de privacidade: sempre a versão vigente, vinda do servidor (é a que o cadastro registra). */
export function TextoLegal({ tipo }: { tipo: keyof typeof PAGINAS }) {
  const [estado, setEstado] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const pagina = PAGINAS[tipo];

  useEffect(() => {
    const ctl = new AbortController();
    setEstado({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<Texto>('GET /textos/:tipo', { params: { tipo }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setEstado({ fase: 'ok', texto: r.dados });
        const f = traduzirErro(r.erro);
        if (f) setEstado({ fase: 'erro', falha: f });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setEstado({ fase: 'erro', falha: { tipo: 'rede', mensagem: '', campos: {} } });
      });
    return () => ctl.abort();
  }, [tipo, n]);

  if (estado.fase === 'carregando') {
    return (
      <div className="leitura" role="status">
        <h1>{pagina.titulo}</h1>
        <p className="leitura__legenda">Carregando o texto…</p>
      </div>
    );
  }
  if (estado.fase === 'erro') {
    return (
      <div className="leitura">
        <h1>{pagina.titulo}</h1>
        <ErroCarga falha={estado.falha} aoTentar={() => setN((x) => x + 1)} />
      </div>
    );
  }
  const { texto } = estado;
  return (
    <Leitura
      titulo={pagina.titulo}
      legenda={`Versão em vigor desde ${diaBr(texto.vigente_desde)}.`}
      conteudo={texto.conteudo}
      indice
      veja={[...pagina.veja]}
      antes={
        tipo === 'privacidade' ? (
          <p className="leitura__atalho">
            Para exportar, corrigir ou excluir os seus dados agora, vá para a <Link href="/privacidade">central de privacidade da sua conta</Link>.
          </p>
        ) : undefined
      }
    />
  );
}

export function Termos() {
  return <TextoLegal tipo="termos" />;
}
export function PoliticaPrivacidade() {
  return <TextoLegal tipo="privacidade" />;
}
