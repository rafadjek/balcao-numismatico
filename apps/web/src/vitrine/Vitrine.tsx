import { useState } from 'react';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Cartela } from '../ui/Cartela';
import { ListaCarregando } from '../ui/Carregando';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Aviso, FaixaEstado } from '../ui/Faixas';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo } from '../ui/Etiqueta';
import { SeloCanal } from '../ui/SeloCanal';
import moeda from './demo/moeda.svg';
import cedula from './demo/cedula.svg';
import selo from './demo/selo.svg';
import medalha from './demo/medalha.svg';

/** Vitrine de componentes: só desenvolvimento. Todos os dados abaixo são fictícios (etiqueta "Demonstração"). */
export default function Vitrine() {
  const [enviando, setEnviando] = useState(false);

  function simularEnvio() {
    setEnviando(true);
    window.setTimeout(() => setEnviando(false), 1500);
  }

  return (
    <div className="vitrine">
      <h1>Vitrine de componentes</h1>
      <p className="vitrine__nota">Só aparece em desenvolvimento. Todos os dados desta página são de demonstração.</p>

      <section aria-labelledby="v-cartelas">
        <h2 id="v-cartelas">Cartelas de anúncio</h2>
        <ul className="grade-cartelas">
          <Cartela
            href="#demo-1"
            codigo="#NUM-1042"
            titulo="1 Real, 2005, prata 925, ótimo estado de conservação"
            foto={{ src: moeda, alt: 'Anverso, 1 Real 2005, prata' }}
            tipo="moeda"
            precoCentavos={12500}
            uf="SP"
            demonstracao
            favoritavel
            prioridade
          />
          <Cartela
            href="#demo-2"
            codigo="#NUM-1043"
            titulo="Cédula de 2 Reais, série A, flor de estampa"
            foto={{ src: cedula, alt: 'Anverso, cédula de 2 Reais, série A' }}
            tipo="cedula"
            precoCentavos={4590}
            uf="MG"
            demonstracao
            favoritavel
            prioridade
          />
          <Cartela
            href="#demo-3"
            codigo="#NUM-1044"
            titulo="Selo comemorativo dos Correios, 1972, quadra completa sem carimbo"
            foto={{ src: selo, alt: 'Selo comemorativo, 1972, tom de tijolo' }}
            tipo="selo"
            precoCentavos={null}
            uf="RJ"
            demonstracao
          />
          <Cartela
            href="#demo-4"
            codigo="#NUM-1045"
            titulo="Medalha de bronze com fita azul e branca, clube de numismática"
            foto={{ src: medalha, alt: 'Medalha de bronze com fita azul e branca' }}
            tipo="medalha"
            precoCentavos={8000}
            uf="RS"
            replica
            demonstracao
          />
          <Cartela
            href="#demo-5"
            codigo="#NUM-100000042"
            titulo="MoedacomnomemuitolongosemespacoparatestarsevazaocomapalavraÚnica1234567890abcdefghijklmnopqrstuvwxyz"
            foto={{ src: moeda, alt: 'Anverso, moeda de teste' }}
            tipo="outros"
            precoCentavos={1234567}
            uf="SC"
            demonstracao
          />
        </ul>
      </section>

      <section aria-labelledby="v-etiquetas">
        <h2 id="v-etiquetas">Etiquetas</h2>
        <div className="vitrine__amostra">
          <EtiquetaTipo tipo="moeda" />
          <EtiquetaTipo tipo="cedula" />
          <EtiquetaTipo tipo="selo" />
          <EtiquetaTipo tipo="medalha" />
          <EtiquetaTipo tipo="outros" />
          <EtiquetaReplica />
          <EtiquetaPreco centavos={123456} />
          <EtiquetaPreco centavos={null} />
          <span className="codigo">#NUM-1042</span>
          <span className="medida">9,00 g</span>
          <span className="medida">28 mm</span>
        </div>
      </section>

      <section aria-labelledby="v-botoes">
        <h2 id="v-botoes">Botões</h2>
        <div className="vitrine__linha">
          <Botao>Enviar para análise</Botao>
          <Botao variante="secundario">Salvar rascunho</Botao>
          <Botao variante="perigo">Excluir minha conta</Botao>
          <Botao carregando={enviando} onClick={simularEnvio} textoCarregando="Enviando…">
            Testar o envio
          </Botao>
          <Botao motivoDesabilitado="Faltam as fotos. Adicione a frente e o verso.">Enviar para análise</Botao>
        </div>
      </section>

      <section aria-labelledby="v-campos">
        <h2 id="v-campos">Campos</h2>
        <div className="vitrine__campos">
          <Campo rotulo="Título do anúncio" name="titulo" autoComplete="off" placeholder="Ex.: 1 Real, 2005, prata…" />
          <Campo
            rotulo="Peso em gramas"
            name="peso"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            ajuda="Use vírgula para as casas decimais."
            defaultValue="9,00"
          />
          <Campo
            rotulo="Preço"
            name="preco"
            inputMode="numeric"
            autoComplete="off"
            erro="Falta o verso da peça. Adicione a segunda foto."
            defaultValue="abc"
            opcional
          />
        </div>
      </section>

      <section aria-labelledby="v-faixas">
        <h2 id="v-faixas">Faixas de estado do anúncio</h2>
        <div className="vitrine__coluna">
          <FaixaEstado estado="rascunho">. Ainda não foi enviado para análise.</FaixaEstado>
          <FaixaEstado estado="analise"> desde 02/12 às 14:10. Ainda não aparece no site.</FaixaEstado>
          <FaixaEstado estado="ativo">. Qualquer pessoa pode ver este anúncio.</FaixaEstado>
          <FaixaEstado
            estado="recusado"
            acoes={
              <>
                <Botao variante="secundario">Corrigir e reenviar</Botao>
                <Botao variante="secundario">Contestar</Botao>
              </>
            }
          >
            : faltou o verso da peça.
          </FaixaEstado>
          <FaixaEstado estado="pausado" acoes={<Botao variante="secundario">Reativar</Botao>}>
            . Ninguém vê este anúncio.
          </FaixaEstado>
          <FaixaEstado estado="vendida"> em 04/12.</FaixaEstado>
          <FaixaEstado estado="removido">. Este anúncio saiu do ar.</FaixaEstado>
        </div>
      </section>

      <section aria-labelledby="v-avisos">
        <h2 id="v-avisos">Avisos e selos de canal</h2>
        <div className="vitrine__coluna">
          <Aviso tom="erro" acoes={<Botao variante="secundario">Tentar de novo</Botao>}>
            Não deu para carregar. Sua busca continua aqui.
          </Aviso>
          <Aviso tom="aviso">Você chegou ao limite de hoje. Volta amanhã.</Aviso>
          <Aviso tom="info">A identificação por foto está fora do ar. Preencha à mão, leva uns 2 minutos.</Aviso>
          <div className="vitrine__amostra">
            <SeloCanal canal="WhatsApp" estado="ok" ultimaChecagem="Checado em 01/12/2026 às 14:10" />
            <SeloCanal canal="IA por foto" estado="degradado" ultimaChecagem="Checado em 01/12/2026 às 14:05" ultimoErro="Resposta lenta (9 s)" />
            <SeloCanal canal="Facebook" estado="fora" ultimaChecagem="Checado em 01/12/2026 às 13:58" ultimoErro="Token recusado" />
            <SeloCanal canal="Alertas" estado="desligado" />
            <SeloCanal canal="Catálogo" estado="aguardando" />
          </div>
        </div>
      </section>

      <section aria-labelledby="v-carregando">
        <h2 id="v-carregando">Carregando</h2>
        <ListaCarregando quantidade={4} />
      </section>

      <section aria-labelledby="v-vazio">
        <h2 id="v-vazio">Estados vazios</h2>
        <div className="vitrine__coluna">
          <EstadoVazio
            nivel={3}
            titulo="Nenhuma peça com esses filtros."
            acoes={<Botao variante="secundario">Limpar filtros</Botao>}
          />
          <EstadoVazio
            nivel={3}
            titulo="Você ainda não anunciou nada."
            texto="Comece pela frente e pelo verso da peça."
            acoes={<Botao>Anunciar uma peça</Botao>}
          />
        </div>
      </section>
    </div>
  );
}
