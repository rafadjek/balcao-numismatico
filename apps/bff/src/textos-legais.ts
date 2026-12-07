/**
 * Textos legais por versão. A versão vigente vem do banco (texto_legal); o BFF só serve o conteúdo da versão que conhece.
 * Versão desconhecida = 503 (falha fechada), nunca um texto de outra versão.
 *
 * Formato do conteúdo (lido pela tela): blocos separados por linha em branco; "## " abre um título de seção;
 * linhas que começam com "- " formam uma lista. Nada de HTML: a tela mostra tudo como texto.
 *
 * O SHA-256 de cada conteúdo está gravado na migração que registra a versão (teste em tests/verificacao/textos-legais.test.ts).
 * Mudou uma vírgula de uma versão publicada? Isso é uma versão NOVA (nova chave aqui e nova linha no banco), nunca edição.
 */
export interface TextoLegal {
  titulo: string;
  conteudo: string;
}

/** Canal de contato do responsável pelos dados (pedidos da LGPD). */
export const CONTATO_PRIVACIDADE = 'balcaonumismatico@gmail.com';
/** Enquanto o canal não for preenchido, a publicação recusa (infra/producao/montar.ts, etapa site). */
export const CONTATO_PENDENTE = CONTATO_PRIVACIDADE.startsWith('[');

const AVISO_RASCUNHO =
  'RASCUNHO A VALIDAR JURIDICAMENTE. Este texto é provisório, não foi revisado por profissional de direito e não produz efeito jurídico definitivo. ' +
  'Ele existe só para o cadastro registrar qual versão foi aceita.';

const TERMOS_2026_12_05 = `Estes Termos explicam como funciona o Balcão e as regras para usar o site. Ao criar a sua conta, você declara que leu e concorda com eles e com a Política de privacidade.

## 1. O que é o Balcão
O Balcão é um site gratuito onde colecionadores anunciam e procuram moedas, cédulas, selos, medalhas e itens afins. Ele é um projeto independente, mantido por uma pessoa física no Brasil, sem ligação com nenhuma loja.
O Balcão só aproxima quem vende de quem compra. Ele não vende nada, não recebe pagamento, não faz entrega, não guarda dinheiro de ninguém e não participa da negociação.
- O Balcão não garante a autenticidade, a conservação, o peso, as medidas ou a origem de nenhuma peça. Tudo o que aparece num anúncio é informado pelo vendedor.
- O Balcão não garante que a negociação aconteça, nem que o pagamento ou a entrega deem certo.
- O Balcão não cobra nada pelo uso e não mostra propaganda.

## 2. Quem pode usar
- Para criar conta é preciso ter 18 anos ou mais. No cadastro você declara essa idade.
- Cada pessoa tem uma conta só, com e-mail e senha próprios. A mesma conta serve para comprar e para vender.
- Você é responsável pelo que acontece na sua conta. Não compartilhe a senha. Se perceber uso estranho, troque a senha na página Segurança.
- Dados falsos no cadastro, contas repetidas para driblar uma suspensão ou contas criadas por programas automáticos podem ser encerradas.

## 3. Anúncios
- Você só anuncia o que é seu ou o que está autorizado a vender.
- O anúncio precisa ter fotos reais da própria peça (frente e verso), sem imagens tiradas de catálogos ou de outros anúncios.
- Descreva a peça com honestidade: tipo, país, ano, material, conservação e defeitos que conhecer.
- Todo anúncio passa pela moderação antes de aparecer no site. A moderação pode aprovar, pedir ajuste, recusar ou retirar um anúncio, e sempre informa o motivo.
- O preço é em reais. O Balcão não calcula frete nem parcela pagamento: forma de pagamento e envio são combinados entre as partes.
- As regras completas de anúncio, com o que é proibido, estão na página Regras de anúncio e fazem parte destes Termos.

## 4. Proibido no Balcão
- Peças falsificadas ou reproduções apresentadas como originais. Réplica só pode ser anunciada com a marcação "Réplica" no anúncio e na foto.
- Peças roubadas, sob disputa ou de origem duvidosa, inclusive bens arqueológicos ou de valor histórico protegidos por lei.
- Qualquer item fora do tema do site.
- Telefone, e-mail, endereço ou link de contato escritos no título, na descrição ou na foto. O contato é mostrado pelo botão próprio, com registro.
- Pedir pagamento adiantado para terceiros, enviar links de pagamento suspeitos ou tentar levar a pessoa para golpes.
- Ofensas, discriminação, ameaças, assédio ou divulgação de dados de outras pessoas.
- Usar programas para copiar o conteúdo do site em massa, sobrecarregar o serviço ou contornar os limites de uso.

## 5. Contato entre as pessoas
- O vendedor escolhe se quer mostrar um telefone ou um e-mail de contato. Esse contato só aparece para quem entrou na conta e pediu para ver, dentro de um limite por dia, e cada pedido fica registrado.
- Use o contato só para tratar da peça anunciada. Mensagem em massa, propaganda ou insistência depois de um "não" são proibidas.
- A conversa, o pagamento e a entrega acontecem fora do Balcão, por conta e risco das partes. Desconfie de preço muito abaixo do normal, de pressa e de pedido de pagamento a terceiros.
- Depois de uma venda confirmada pelas duas partes, o comprador pode avaliar o vendedor. A avaliação deve ser verdadeira e respeitosa.

## 6. Moderação, denúncias e bloqueios
- Qualquer pessoa com conta pode denunciar um anúncio, um perfil ou uma avaliação, e pode bloquear outra conta.
- A moderação pode retirar conteúdo, avisar, suspender por um prazo ou encerrar a conta de quem descumprir estes Termos. O motivo aparece para a própria pessoa na página Contestações.
- Você pode contestar uma decisão em até 30 dias pela página Contestações. A contestação é revista por outra pessoa da moderação, sempre que houver.
- Em caso de crime, o Balcão pode guardar as informações necessárias e entregá-las às autoridades quando houver ordem judicial ou obrigação legal.

## 7. O seu conteúdo
- Os textos e as fotos continuam sendo seus. Ao publicar, você autoriza o Balcão a guardar, adaptar o tamanho e mostrar esse conteúdo no site enquanto o anúncio estiver no ar, sem pagamento por isso.
- As fotos são convertidas e perdem os dados escondidos do arquivo (como local e aparelho) antes de serem guardadas.
- Você declara que tem o direito de usar as fotos e os textos que publica.

## 8. Limites de responsabilidade
- O Balcão é oferecido de graça e do jeito que está. Ele pode ficar fora do ar, ter erros ou mudar de funcionamento, inclusive por limites dos serviços gratuitos que usa.
- O Balcão não responde pelo que é combinado entre as partes, pela qualidade das peças, por pagamentos, entregas ou prejuízos decorrentes da negociação. Isso não afasta os direitos que a lei garante a você.
- Cada pessoa responde pelo que publica e pelo que faz no site.

## 9. Encerrar a conta
- Você pode pedir a exclusão da conta a qualquer momento na página Privacidade. Os seus anúncios saem do ar na hora, e você tem 7 dias para desistir. Depois disso, a conta é apagada como descrito na Política de privacidade.
- O Balcão pode encerrar uma conta que descumprir estes Termos, avisando o motivo.
- O Balcão pode deixar de funcionar. Nesse caso, avisa no site com pelo menos 30 dias de antecedência, para você exportar os seus dados.

## 10. Mudanças nestes Termos
Quando estes Termos mudarem, a nova versão ganha uma data nova, aparece no site e passa a valer para quem a aceitar. Mudanças importantes serão avisadas no site. Se não concordar, você pode excluir a conta.

## 11. Lei e foro
Estes Termos seguem as leis do Brasil. Conflitos podem ser levados ao foro do seu domicílio, como prevê o Código de Defesa do Consumidor.

## 12. Contato
Dúvidas sobre estes Termos: ${CONTATO_PRIVACIDADE}.`;

/** 06/12/2026: publicação automática (0420). Só o item 3 muda em relação à 2026-12-05. */
const TERMOS_2026_12_06 = `Estes Termos explicam como funciona o Balcão e as regras para usar o site. Ao criar a sua conta, você declara que leu e concorda com eles e com a Política de privacidade.

## 1. O que é o Balcão
O Balcão é um site gratuito onde colecionadores anunciam e procuram moedas, cédulas, selos, medalhas e itens afins. Ele é um projeto independente, mantido por uma pessoa física no Brasil, sem ligação com nenhuma loja.
O Balcão só aproxima quem vende de quem compra. Ele não vende nada, não recebe pagamento, não faz entrega, não guarda dinheiro de ninguém e não participa da negociação.
- O Balcão não garante a autenticidade, a conservação, o peso, as medidas ou a origem de nenhuma peça. Tudo o que aparece num anúncio é informado pelo vendedor.
- O Balcão não garante que a negociação aconteça, nem que o pagamento ou a entrega deem certo.
- O Balcão não cobra nada pelo uso e não mostra propaganda.

## 2. Quem pode usar
- Para criar conta é preciso ter 18 anos ou mais. No cadastro você declara essa idade.
- Cada pessoa tem uma conta só, com e-mail e senha próprios. A mesma conta serve para comprar e para vender.
- Você é responsável pelo que acontece na sua conta. Não compartilhe a senha. Se perceber uso estranho, troque a senha na página Segurança.
- Dados falsos no cadastro, contas repetidas para driblar uma suspensão ou contas criadas por programas automáticos podem ser encerradas.

## 3. Anúncios
- Você só anuncia o que é seu ou o que está autorizado a vender.
- O anúncio precisa ter fotos reais da própria peça (frente e verso), sem imagens tiradas de catálogos ou de outros anúncios.
- Descreva a peça com honestidade: tipo, país, ano, material, conservação e defeitos que conhecer.
- O anúncio aparece no site assim que você o publica. A moderação acompanha o site e as denúncias e pode pausar, pedir ajuste ou retirar um anúncio, e sempre informa o motivo. Em caso de abuso, a publicação pode voltar a passar pela moderação antes de aparecer.
- O preço é em reais. O Balcão não calcula frete nem parcela pagamento: forma de pagamento e envio são combinados entre as partes.
- As regras completas de anúncio, com o que é proibido, estão na página Regras de anúncio e fazem parte destes Termos.

## 4. Proibido no Balcão
- Peças falsificadas ou reproduções apresentadas como originais. Réplica só pode ser anunciada com a marcação "Réplica" no anúncio e na foto.
- Peças roubadas, sob disputa ou de origem duvidosa, inclusive bens arqueológicos ou de valor histórico protegidos por lei.
- Qualquer item fora do tema do site.
- Telefone, e-mail, endereço ou link de contato escritos no título, na descrição ou na foto. O contato é mostrado pelo botão próprio, com registro.
- Pedir pagamento adiantado para terceiros, enviar links de pagamento suspeitos ou tentar levar a pessoa para golpes.
- Ofensas, discriminação, ameaças, assédio ou divulgação de dados de outras pessoas.
- Usar programas para copiar o conteúdo do site em massa, sobrecarregar o serviço ou contornar os limites de uso.

## 5. Contato entre as pessoas
- O vendedor escolhe se quer mostrar um telefone ou um e-mail de contato. Esse contato só aparece para quem entrou na conta e pediu para ver, dentro de um limite por dia, e cada pedido fica registrado.
- Use o contato só para tratar da peça anunciada. Mensagem em massa, propaganda ou insistência depois de um "não" são proibidas.
- A conversa, o pagamento e a entrega acontecem fora do Balcão, por conta e risco das partes. Desconfie de preço muito abaixo do normal, de pressa e de pedido de pagamento a terceiros.
- Depois de uma venda confirmada pelas duas partes, o comprador pode avaliar o vendedor. A avaliação deve ser verdadeira e respeitosa.

## 6. Moderação, denúncias e bloqueios
- Qualquer pessoa com conta pode denunciar um anúncio, um perfil ou uma avaliação, e pode bloquear outra conta.
- A moderação pode retirar conteúdo, avisar, suspender por um prazo ou encerrar a conta de quem descumprir estes Termos. O motivo aparece para a própria pessoa na página Contestações.
- Você pode contestar uma decisão em até 30 dias pela página Contestações. A contestação é revista por outra pessoa da moderação, sempre que houver.
- Em caso de crime, o Balcão pode guardar as informações necessárias e entregá-las às autoridades quando houver ordem judicial ou obrigação legal.

## 7. O seu conteúdo
- Os textos e as fotos continuam sendo seus. Ao publicar, você autoriza o Balcão a guardar, adaptar o tamanho e mostrar esse conteúdo no site enquanto o anúncio estiver no ar, sem pagamento por isso.
- As fotos são convertidas e perdem os dados escondidos do arquivo (como local e aparelho) antes de serem guardadas.
- Você declara que tem o direito de usar as fotos e os textos que publica.

## 8. Limites de responsabilidade
- O Balcão é oferecido de graça e do jeito que está. Ele pode ficar fora do ar, ter erros ou mudar de funcionamento, inclusive por limites dos serviços gratuitos que usa.
- O Balcão não responde pelo que é combinado entre as partes, pela qualidade das peças, por pagamentos, entregas ou prejuízos decorrentes da negociação. Isso não afasta os direitos que a lei garante a você.
- Cada pessoa responde pelo que publica e pelo que faz no site.

## 9. Encerrar a conta
- Você pode pedir a exclusão da conta a qualquer momento na página Privacidade. Os seus anúncios saem do ar na hora, e você tem 7 dias para desistir. Depois disso, a conta é apagada como descrito na Política de privacidade.
- O Balcão pode encerrar uma conta que descumprir estes Termos, avisando o motivo.
- O Balcão pode deixar de funcionar. Nesse caso, avisa no site com pelo menos 30 dias de antecedência, para você exportar os seus dados.

## 10. Mudanças nestes Termos
Quando estes Termos mudarem, a nova versão ganha uma data nova, aparece no site e passa a valer para quem a aceitar. Mudanças importantes serão avisadas no site. Se não concordar, você pode excluir a conta.

## 11. Lei e foro
Estes Termos seguem as leis do Brasil. Conflitos podem ser levados ao foro do seu domicílio, como prevê o Código de Defesa do Consumidor.

## 12. Contato
Dúvidas sobre estes Termos: ${CONTATO_PRIVACIDADE}.`;

const PRIVACIDADE_2026_12_05 = `Esta Política explica quais dados o Balcão guarda, para quê, com quem eles são tratados, por quanto tempo e como você exerce os seus direitos, segundo a Lei Geral de Proteção de Dados (Lei 13.709/2018, a LGPD).

## 1. Quem cuida dos seus dados
O responsável pelos dados (controlador) é o Balcão, projeto independente mantido por uma pessoa física no Brasil.
Canal para qualquer pedido sobre os seus dados: ${CONTATO_PRIVACIDADE}. A resposta sai em até 15 dias.
A maior parte dos pedidos você mesmo faz, na hora, na página Privacidade: exportar, corrigir, revogar e excluir.

## 2. Que dados guardamos
Dados da conta:
- e-mail e senha (a senha fica só com o serviço de login, guardada de forma que ninguém consegue ler);
- nome de exibição, UF e, se você informar, a cidade (a cidade não aparece no perfil público);
- a sua declaração de maioridade e as versões destes textos que você aceitou, com data.
Contato para compradores (só se você ativar):
- um telefone ou um e-mail de contato, guardado cifrado, em lugar separado do resto da conta.
O que você publica e faz no site:
- anúncios, textos e fotos das peças;
- favoritos, interesses em anúncios, negociações, avaliações, denúncias, bloqueios, contestações e avisos;
- o registro de cada vez que alguém pediu para ver o seu contato, e de cada vez que você pediu o contato de alguém.
Dados técnicos:
- o cookie de sessão, que mantém você conectado;
- o endereço IP, usado para limitar abusos (muitos cadastros, muitas tentativas de senha). Na base do Balcão o IP nunca fica por extenso: só embaralhado com uma chave secreta;
- registros de segurança (entradas, trocas de senha e de e-mail), sem o seu e-mail ou telefone por extenso.
O Balcão não pede CPF, endereço, documentos ou dados sensíveis (como saúde, religião ou origem). Não use os campos de texto para isso.

## 3. O que é público
Qualquer visitante vê os anúncios aprovados (textos e fotos) e o perfil do vendedor: nome de exibição, UF, data de entrada no site, número de negociações confirmadas e avaliações. O seu e-mail de cadastro nunca aparece. O contato para compradores só aparece para quem entrou na conta e pediu para ver.

## 4. Para que usamos e com base em quê
- Criar e manter a sua conta, mostrar os seus anúncios e permitir negociações: para cumprir o que estes Termos oferecem a você (execução de contrato).
- Moderação, prevenção de golpes, limites contra abuso e segurança do site: interesse legítimo do Balcão e dos usuários em um ambiente seguro.
- Mostrar o seu contato a quem pedir: o seu consentimento, que você pode revogar na página Privacidade a qualquer momento.
- Guardar registros quando a lei exigir ou para defesa em processo: cumprimento de obrigação legal e exercício de direitos.
O Balcão não vende dados, não mostra propaganda, não usa rastreadores de terceiros e não usa os seus dados para traçar perfil de consumo.

## 5. Cookies
O site usa um único cookie, o de sessão, necessário para você continuar conectado. Ele não serve para propaganda nem para rastreamento e some quando você sai da conta ou quando a sessão vence (7 dias sem uso, ou 30 dias no máximo).

## 6. Com quem os dados são tratados
O Balcão usa serviços de terceiros que tratam os dados só para fazer o site funcionar (operadores), seguindo as instruções do Balcão:
- Supabase: banco de dados, login e guarda das fotos, em servidores em São Paulo.
- Cloudflare: entrega o site e processa cada acesso; a rede dele fica em vários países.
- Google: envio dos e-mails do site (Gmail) e guarda de cópias de segurança cifradas (Google Drive).
- GitHub: executa a rotina diária de cópia de segurança. Os dados são cifrados antes de saírem dessa rotina e nada fica guardado no GitHub.
Como Cloudflare, Google e GitHub podem tratar dados fora do Brasil, há transferência internacional de dados, necessária para o site funcionar.
Além disso, dados podem ser entregues a autoridades quando houver ordem judicial ou obrigação legal.

## 7. Por quanto tempo
- Conta e conteúdo: enquanto a conta existir.
- Anúncio retirado: sai do site na hora; o texto, os dados e as fotos são apagados 90 dias depois (antes, se a conta for excluída). Se houver denúncia ou contestação aberta sobre ele, a limpeza espera o caso terminar.
- Registros de pedido de contato: 6 meses.
- Avisos do site: 90 dias.
- Registros de segurança: 30 dias.
- Registros de limite de uso (com o IP embaralhado): 2 dias.
- Arquivo de exportação dos seus dados: 24 horas.
- Denúncias, contestações, sanções e decisões da moderação: 12 meses depois de encerradas. A última decisão sobre um anúncio ou uma conta que ainda existe fica enquanto ele existir, assim como a de um banimento em vigor. Se a conta for excluída, ficam sem o nome e sem o e-mail, e o texto escrito por você sai.
- Registros de auditoria (quem fez o quê na moderação e na administração): 12 meses.
- Registros do serviço de login (Supabase): guardam o e-mail e o IP de cada entrada, cadastro ou troca de senha por cerca de 1 dia e são apagados automaticamente pelo próprio serviço. O Balcão não consegue apagá-los antes.
- Cópias de segurança: cifradas, uma por dia, apagadas em até 30 dias.

## 8. Exclusão da conta
- Você pede a exclusão na página Privacidade, confirmando a senha. Na hora, os seus anúncios saem do ar e o seu contato deixa de aparecer.
- Durante 7 dias você pode desistir. Depois disso, são apagados: e-mail, nome, contato, fotos, anúncios, favoritos, interesses, bloqueios e avisos. Avaliações e negociações ficam sem o seu nome.
- Fica só o mínimo: os registros de moderação, sem o seu nome e e-mail, e os registros técnicos, até vencerem os prazos do item 7.
- As cópias de segurança que ainda tiverem os seus dados são apagadas em até 30 dias. Se uma cópia precisar ser restaurada nesse período, a exclusão é refeita antes de o site voltar.

## 9. Os seus direitos
Pela LGPD você pode, a qualquer momento:
- saber se tratamos dados seus e receber uma cópia (Exportar meus dados, na página Privacidade);
- corrigir dados (página Conta);
- revogar consentimentos (página Privacidade);
- pedir a exclusão (página Privacidade);
- pedir informação sobre com quem os dados são tratados (item 6) e se opor a um tratamento;
- reclamar à Autoridade Nacional de Proteção de Dados (ANPD), em gov.br/anpd.
O que não estiver nas telas, peça pelo e-mail ${CONTATO_PRIVACIDADE}.

## 10. Segurança
O site usa conexão cifrada (HTTPS), guarda o contato para compradores cifrado, limita tentativas de senha e cadastros, limita quem pode ver cada dado e faz cópia de segurança cifrada todos os dias. Nenhum sistema é totalmente seguro: se acontecer um incidente que possa trazer risco a você, você e a ANPD serão avisados, como manda a lei.

## 11. Menores de idade
O Balcão é só para maiores de 18 anos. Se soubermos de uma conta de menor, ela será encerrada e os dados apagados.

## 12. Mudanças nesta Política
Quando esta Política mudar, a nova versão ganha uma data nova e aparece no site. Mudanças importantes serão avisadas no site, e o que depender do seu consentimento só vale depois que você aceitar.`;

export const TEXTOS: Readonly<Record<string, Readonly<Record<string, TextoLegal>>>> = {
  termos: {
    'rascunho-1': {
      titulo: 'Termos de Uso (rascunho, a validar juridicamente)',
      conteudo:
        `${AVISO_RASCUNHO}\n\nPontos que o texto definitivo deverá tratar, ainda sem redação final:\n` +
        '- o que é o Balcão e quem pode usar (declaração de maioridade; idade mínima a validar);\n' +
        '- o que pode e o que não pode ser anunciado;\n' +
        '- como funcionam o contato entre pessoas e a moderação;\n' +
        '- suspensão, contestação e exclusão da conta;\n' +
        '- limites de responsabilidade e foro (a definir pelo jurídico).'
    },
    '2026-12-05': { titulo: 'Termos de uso', conteudo: TERMOS_2026_12_05 },
    '2026-12-06': { titulo: 'Termos de uso', conteudo: TERMOS_2026_12_06 }
  },
  privacidade: {
    'rascunho-1': {
      titulo: 'Política de Privacidade (rascunho, a validar juridicamente)',
      conteudo:
        `${AVISO_RASCUNHO}\n\nPontos que o texto definitivo deverá tratar, ainda sem redação final:\n` +
        '- quais dados são guardados (e-mail, nome, UF, telefone ou e-mail de contato opcional) e para quê;\n' +
        '- consentimentos e como revogá-los;\n' +
        '- exportação dos dados e exclusão da conta, com prazos;\n' +
        '- o que permanece depois da exclusão e por quanto tempo (registros de moderação, cópias de segurança);\n' +
        '- contato do responsável pelos dados (a definir).'
    },
    '2026-12-05': { titulo: 'Política de privacidade', conteudo: PRIVACIDADE_2026_12_05 }
  }
};
