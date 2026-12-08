import { Leitura } from './Leitura';

/** Regras de anúncio: fazem parte dos Termos de uso (item 3). Mudou uma regra? Confira se os Termos continuam batendo. */
export const REGRAS = `O anúncio entra no ar assim que você publica. A moderação confere as denúncias e pode pausar ou remover o que quebrar estas regras. Elas fazem parte dos Termos de uso.

## O que pode ser anunciado
- Moedas, cédulas, selos, medalhas e itens de coleção ligados a eles (álbuns, cartelas, catálogos, lupas).
- Peças avulsas ou em lote. No lote, informe a quantidade: o site mostra o preço por peça.
- Réplicas, desde que marcadas como "Réplica" no anúncio e visíveis como réplica na foto.

## O que é proibido
- Peça falsificada ou reprodução apresentada como original.
- Peça roubada, sob disputa ou de origem duvidosa, inclusive bens arqueológicos ou de valor histórico protegidos por lei.
- Qualquer item fora do tema do site.
- Telefone, e-mail, endereço, link ou nome de perfil de rede social no título, na descrição ou na foto.
- Pedido de pagamento adiantado para outra pessoa ou link de pagamento.
- Ofensas, discriminação ou dados pessoais de outras pessoas.

## Fotos
- De 1 a 5 fotos por anúncio. Mostre a frente e o verso da peça (podem estar na mesma foto).
- Fotos da sua própria peça. Imagem de catálogo, de outro anúncio ou da internet é recusada.
- Luz natural, fundo liso e a peça inteira no quadro. Evite o flash: ele cria reflexo e esconde o desgaste.
- Fotos de detalhe ajudam: borda, data, marca de casa da moeda, defeitos.
- A mesma foto não pode estar em dois anúncios seus abertos ao mesmo tempo.

## Descrição
- Diga o que a peça é: tipo, país, valor de face, ano e material. A conservação (FDC, SOB, MBC, BC ou R) é opcional, mas ajuda o comprador.
- Conte os defeitos que conhecer: riscos, limpeza, manchas, dobras, furos.
- Tudo o que você escreve aparece como informado pelo vendedor. O Balcão não atesta que a peça seja autêntica.
- Peça certificada: escreva na descrição a certificadora e o número do certificado, para o comprador conferir.

## Preço e envio
- Preço em reais, a partir de R$ 1,00, ou "A combinar".
- O Balcão não calcula frete nem parcela: pagamento e envio são combinados com o comprador.
- Dica de envio: proteja a peça em coldre ou cartela sem PVC, use embalagem rígida contra dobra e combine o rastreio.

## Depois de publicar
- O anúncio entra no ar na hora. Se receber denúncia, pode ficar pausado até a moderação decidir. Você acompanha em Meus anúncios.
- Se for recusado, o motivo aparece no anúncio. Corrija e publique de novo.
- Vendeu? Marque como vendido, apontando quem comprou, para a venda contar no seu perfil.
- Discordou de uma decisão? Conteste em até 30 dias na página Contestações.`;

export const COMO_FUNCIONA = `O Balcão é um site gratuito onde colecionadores anunciam e procuram moedas, cédulas, selos e medalhas. Ele aproxima quem vende de quem compra. A negociação é entre vocês.

## Para comprar
- Procure pela busca ou pelos filtros de tipo, país, período, material, conservação, estado do vendedor e preço. Não precisa de conta para olhar.
- Gostou de uma peça? Entre na sua conta e toque em "Ver contato" para falar com o vendedor. Cada pessoa pode ver até 20 contatos por dia.
- Combine preço, pagamento e envio direto com o vendedor, por telefone ou e-mail.
- Depois da compra, confirme no site. Aí você pode avaliar o vendedor.
- Vídeo passo a passo (3 minutos), do cadastro à busca pelo WhatsApp: balcao-numismatico.pages.dev/video/como-comprar.mp4

## Para vender
- Crie a sua conta com e-mail e senha. Ela serve para comprar e para vender.
- Em Anunciar, envie as fotos, confira os dados da peça e coloque a descrição e o preço. Veja o vídeo: balcao-numismatico.pages.dev/video/como-anunciar.mp4
- Também dá para anunciar pelo WhatsApp. Vídeo passo a passo (3 minutos), do cadastro ao anúncio no ar: balcao-numismatico.pages.dev/video/como-vender.mp4
- O anúncio entra no ar assim que você publica. A moderação acompanha as denúncias e pode pausar ou retirar um anúncio.
- Escolha como os compradores falam com você: um telefone ou um e-mail de contato. Ele só aparece para quem pedir, com registro.

## O que o Balcão não faz
- Não recebe pagamento nem guarda dinheiro.
- Não faz entrega nem calcula frete.
- Não garante a autenticidade nem a conservação de nenhuma peça.
- Não garante que a negociação dê certo.
- Não mostra propaganda. Hoje não cobra nada; os planos previstos para quem usa mais estão na página Planos.

## Para negociar com segurança
- Peça mais fotos e, se puder, veja a peça pessoalmente.
- Desconfie de preço muito abaixo do normal, de pressa e de pedido de pagamento para outra pessoa.
- Prefira formas de pagamento que deixem registro e envio com rastreio.
- Confira o perfil do vendedor: há quanto tempo está no site, quantas vendas confirmadas e as avaliações.
- Achou algo estranho? Use "Denunciar" no anúncio ou no perfil. Também dá para bloquear uma conta.

## Seus dados
O Balcão guarda só o necessário: e-mail, nome de exibição e UF, além do contato que você escolher mostrar. Você exporta, corrige ou exclui tudo na página Privacidade. Os detalhes estão na Política de privacidade.`;

export function Regras() {
  return (
    <Leitura
      titulo="Regras de anúncio"
      conteudo={REGRAS}
      veja={[
        { href: '/termos', rotulo: 'Termos de uso' },
        { href: '/como-funciona', rotulo: 'Como funciona' },
      ]}
    />
  );
}

export function ComoFunciona() {
  return (
    <Leitura
      titulo="Como funciona"
      conteudo={COMO_FUNCIONA}
      veja={[
        { href: '/regras', rotulo: 'Regras de anúncio' },
        { href: '/termos', rotulo: 'Termos de uso' },
        { href: '/politica-de-privacidade', rotulo: 'Política de privacidade' },
      ]}
    />
  );
}
