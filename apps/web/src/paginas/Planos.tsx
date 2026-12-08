import { useState, type FormEvent } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Caixa } from '../ui/Caixa';
import { Icone, type NomeIcone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, dataBr, traduzirErro, useCarga, useEnvio, type Falha } from '../conta/comum';

/**
 * Planos (0490, 07/12/2026): página de vendas dos planos FUTUROS e lista de espera. Nada é cobrado hoje.
 * Decisões do Rafael: grátis até 10 anúncios no ar, um plano só para vendedor (público mais velho: nada complicado),
 * Radar na hora separado a R$ 4,90, Mercado Pago, cobrança só depois do gatilho (500 contas ou espaço grátis perto do fim),
 * sem "membro fundador". Preço do vendedor: R$ 19,90 (skill pricing: preço baixo demais atrai quem nunca pagaria).
 * Toda afirmação aqui precisa ser verdade no site ou compromisso do Rafael (docs/monetizacao.md).
 */
interface ListaEspera {
  vendedor: boolean;
  radar: boolean;
  desde: string | null;
}

interface Plano {
  id: 'gratis' | 'vendedor' | 'radar';
  nome: string;
  preco: string;
  periodo: string | null;
  apoio: string;
  para: string;
  icone: NomeIcone;
  itens: string[];
}

const PLANOS: Plano[] = [
  {
    id: 'gratis',
    nome: 'Grátis',
    preco: 'R$ 0',
    periodo: null,
    apoio: 'Depois que a cobrança começar.',
    para: 'Para quem coleciona e vende de vez em quando.',
    icone: 'moedas',
    itens: ['Até 10 peças anunciadas ao mesmo tempo', 'Anúncio pelo site e pelo WhatsApp', 'Procurar peças e falar com vendedores', 'Meu álbum e Radar com resumo uma vez por dia'],
  },
  {
    id: 'vendedor',
    nome: 'Plano Vendedor',
    preco: 'R$ 19,90',
    periodo: 'por mês',
    apoio: 'Menos de uma moeda de R$ 1 por dia.',
    para: 'Para quem vende sempre: revendedor, loja ou coleção grande.',
    icone: 'maos',
    itens: ['Até 100 peças anunciadas ao mesmo tempo', 'Suas peças passam na frente na página do Facebook e na vitrine de domingo', 'IA por foto para preencher até 30 anúncios por dia', 'Tudo o que o plano grátis tem'],
  },
  {
    id: 'radar',
    nome: 'Radar na hora',
    preco: 'R$ 4,90',
    periodo: 'por mês',
    apoio: 'Para quem compra.',
    para: 'Para quem procura uma peça e quer chegar primeiro.',
    icone: 'radar',
    itens: ['Aviso no WhatsApp assim que a peça procurada é anunciada', 'Pechinchas do Garimpo 24 horas antes de todo mundo', 'Termômetro de preços com o histórico completo'],
  },
];

const PERGUNTAS: { p: string; r: string }[] = [
  {
    p: 'Quando a cobrança começa?',
    r: 'Quando o Balcão passar de 500 pessoas cadastradas ou quando o espaço gratuito das fotos chegar perto do fim, o que vier primeiro. Avisamos 30 dias antes. Até lá, tudo continua grátis.',
  },
  {
    p: 'Tenho mais de 10 anúncios. Eles vão sumir?',
    r: 'Não. Nada é apagado. Quando a cobrança começar, você escolhe as 10 peças que ficam no ar e as outras ficam pausadas. Elas voltam quando você quiser, no plano grátis (trocando por outras) ou no Plano Vendedor.',
  },
  {
    p: 'Entrar na lista de espera me obriga a pagar?',
    r: 'Não. A lista só serve para avisar você quando os planos abrirem e para sabermos quantas pessoas têm interesse. Você sai dela quando quiser, nesta mesma página.',
  },
  {
    p: 'Como vou pagar?',
    r: 'Por Pix ou cartão, pelo Mercado Pago. O plano renova sozinho todo mês e você cancela quando quiser, sem multa.',
  },
  {
    p: 'Posso desistir depois de pagar?',
    r: 'Sim. Até 7 dias depois do pagamento, devolvemos o valor inteiro, como manda o Código de Defesa do Consumidor. Depois disso, o plano vale até o fim do mês já pago e não renova mais.',
  },
  {
    p: 'O Balcão vai passar a receber o pagamento das peças?',
    r: 'Não. O plano é só pelo uso do site. A compra e a venda das peças continuam combinadas direto entre você e a outra pessoa, como hoje.',
  },
];

function CartaoPlano({ plano }: { plano: Plano }) {
  const destaque = plano.id === 'vendedor';
  return (
    <li className={`plano${destaque ? ' plano--destaque' : ''}`} aria-labelledby={`plano-${plano.id}`}>
      <div className="plano__cabeca">
        <span className="plano__icone" aria-hidden="true">
          <Icone nome={plano.icone} tamanho={28} />
        </span>
        <h3 id={`plano-${plano.id}`} className="plano__nome">
          {plano.nome}
        </h3>
      </div>
      <p className="plano__para">{plano.para}</p>
      <p className="plano__preco">
        <span className="plano__valor">{plano.preco}</span>
        {plano.periodo && <span className="plano__periodo"> {plano.periodo}</span>}
      </p>
      <p className="plano__apoio">{plano.apoio}</p>
      <ul className="plano__itens">
        {plano.itens.map((i) => (
          <li key={i}>
            <Icone nome="certo" tamanho={20} />
            <span>{i}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** Lista de espera: só com conta (o interesse fica ligado à conta, sai na exclusão e entra na exportação). */
function ListaDeEspera() {
  const { estado, definir } = useCarga<ListaEspera>('GET /planos/lista');
  const [vendedor, setVendedor] = useState<boolean | null>(null);
  const [radar, setRadar] = useState<boolean | null>(null);
  const [aviso, setAviso] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  if (estado.fase === 'carregando') {
    return (
      <p className="planos-lista__nota" role="status">
        Conferindo se você já está na lista…
      </p>
    );
  }
  if (estado.fase === 'visitante') {
    return (
      <div className="planos-lista__visitante">
        <p>Entre na sua conta para entrar na lista. Ainda não tem conta? Criar é grátis e leva um minuto.</p>
        <div className="acoes-linha">
          <Link href="/entrar?voltar=%2Fplanos%23lista" className="botao botao--primario">
            Entrar e ir para a lista
          </Link>
          <Link href="/cadastro" className="botao botao--secundario">
            Criar conta grátis
          </Link>
        </div>
      </div>
    );
  }
  if (estado.fase === 'erro') {
    return (
      <Aviso tom="erro" viva>
        Não deu para abrir a lista agora. Recarregue a página em alguns minutos.
      </Aviso>
    );
  }
  const salvo = estado.dados;
  const v = vendedor ?? salvo.vendedor;
  const r = radar ?? salvo.radar;
  const naLista = salvo.vendedor || salvo.radar;
  const mudou = v !== salvo.vendedor || r !== salvo.radar;

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAviso('');
    setFalha(null);
    const resp = await executar((api) => api.chamar<ListaEspera>('PUT /planos/lista', { corpo: { vendedor: v, radar: r } }));
    if (!resp) return;
    if (!resp.ok) return setFalha(traduzirErro(resp.erro));
    definir(resp.dados);
    setVendedor(null);
    setRadar(null);
    setAviso(resp.dados.vendedor || resp.dados.radar ? 'Pronto, você está na lista. Avisamos quando os planos abrirem.' : 'Você saiu da lista de espera.');
  }

  return (
    <form className="planos-lista__form" onSubmit={(e) => void salvar(e)} noValidate>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <fieldset className="planos-lista__escolhas">
        <legend>Quero ser avisado sobre:</legend>
        <Caixa checked={v} onChange={(e) => setVendedor(e.target.checked)} name="lista_vendedor">
          Plano Vendedor (R$ 19,90 por mês)
        </Caixa>
        <Caixa checked={r} onChange={(e) => setRadar(e.target.checked)} name="lista_radar">
          Radar na hora (R$ 4,90 por mês)
        </Caixa>
      </fieldset>
      {naLista && salvo.desde && <p className="planos-lista__nota">Você está na lista desde {dataBr(salvo.desde)}. Para sair, desmarque as duas opções e salve.</p>}
      <Botao
        type="submit"
        carregando={enviando}
        textoCarregando="Salvando…"
        motivoDesabilitado={!mudou ? (naLista ? 'Nada mudou desde a última vez que você salvou.' : 'Marque ao menos uma das opções acima.') : undefined}
      >
        <Icone nome="sino" tamanho={20} />
        {naLista ? 'Salvar minha escolha' : 'Quero ser avisado'}
      </Botao>
      <p className="planos-lista__nota">Entrar na lista não obriga a pagar nada.</p>
    </form>
  );
}

export default function Planos() {
  return (
    <div className="planos">
      <section className="planos-topo" aria-labelledby="planos-titulo">
        <h1 id="planos-titulo" className="planos-topo__titulo">
          Anunciar até 10 peças continua grátis
        </h1>
        <p className="planos-topo__sub">
          O Balcão está crescendo e cada foto ocupa espaço no servidor. Para manter o site no ar, vão existir dois planos pagos para quem usa mais. Hoje nada muda: tudo segue grátis, e avisamos 30 dias antes de
          qualquer cobrança.
        </p>
        <div className="planos-topo__acao">
          <a href="#lista" className="botao botao--primario">
            <Icone nome="sino" tamanho={20} />
            Quero ser avisado
          </a>
          <p className="planos-topo__redutor">Entrar na lista não obriga a pagar nada.</p>
        </div>
      </section>

      <section className="planos-grade" aria-labelledby="planos-grade-titulo">
        <h2 id="planos-grade-titulo" className="so-leitor">
          Os planos
        </h2>
        <ul className="planos-grade__lista">
          {PLANOS.map((p) => (
            <CartaoPlano key={p.id} plano={p} />
          ))}
        </ul>
        <p className="planos-grade__nota">Preços previstos para quando a cobrança começar. Pagamento por Pix ou cartão, pelo Mercado Pago, renovado todo mês. Cancele quando quiser.</p>
      </section>

      <section className="planos-porque" aria-labelledby="planos-porque-titulo">
        <h2 id="planos-porque-titulo">Por que vai existir um plano pago</h2>
        <div className="planos-porque__texto">
          <p>
            Cada foto de anúncio ocupa cerca de <strong>120 KB</strong> no servidor. O espaço gratuito que o Balcão usa hoje guarda perto de <strong>8 mil fotos</strong>, cerca de 3 mil anúncios com
            2 ou 3 fotos cada.
          </p>
          <p>Passando disso, o servidor, o espaço das fotos e o robô do WhatsApp passam a custar todo mês. Quem anuncia pouco não paga; quem vende muito ajuda a manter o site no ar.</p>
        </div>
      </section>

      <section className="planos-perguntas" aria-labelledby="planos-perguntas-titulo">
        <h2 id="planos-perguntas-titulo">Perguntas frequentes</h2>
        <div className="planos-perguntas__lista">
          {PERGUNTAS.map((x) => (
            <details key={x.p} className="pergunta">
              <summary>
                <span>{x.p}</span>
                <Icone nome="baixo" tamanho={20} />
              </summary>
              <p>{x.r}</p>
            </details>
          ))}
        </div>
      </section>

      <section id="lista" className="planos-lista" aria-labelledby="planos-lista-titulo" tabIndex={-1}>
        <h2 id="planos-lista-titulo">Seja avisado quando os planos abrirem</h2>
        <p className="planos-lista__sub">Marque o que interessa. Avisamos você antes de qualquer cobrança e você decide se quer assinar.</p>
        <ListaDeEspera />
      </section>
    </div>
  );
}
