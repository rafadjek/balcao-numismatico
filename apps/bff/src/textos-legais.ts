/**
 * Textos legais em RASCUNHO (L2B1c). Nenhum texto jurídico definitivo: tudo aqui está "a validar juridicamente" e não
 * produz efeito jurídico até a revisão. A versão vigente vem do banco (texto_legal); o BFF só serve o conteúdo da versão
 * que conhece. Versão desconhecida = 503 (falha fechada), nunca um texto de outra versão.
 */
export interface TextoRascunho {
  titulo: string;
  conteudo: string;
}

const AVISO =
  'RASCUNHO A VALIDAR JURIDICAMENTE. Este texto é provisório, não foi revisado por profissional de direito e não produz efeito jurídico definitivo. ' +
  'Ele existe só para o cadastro registrar qual versão foi aceita.';

export const TEXTOS_RASCUNHO: Readonly<Record<string, Readonly<Record<string, TextoRascunho>>>> = {
  termos: {
    'rascunho-1': {
      titulo: 'Termos de Uso (rascunho, a validar juridicamente)',
      conteudo:
        `${AVISO}\n\nPontos que o texto definitivo deverá tratar, ainda sem redação final:\n` +
        '- o que é o Balcão e quem pode usar (declaração de maioridade; idade mínima a validar);\n' +
        '- o que pode e o que não pode ser anunciado;\n' +
        '- como funcionam o contato entre pessoas e a moderação;\n' +
        '- suspensão, contestação e exclusão da conta;\n' +
        '- limites de responsabilidade e foro (a definir pelo jurídico).'
    }
  },
  privacidade: {
    'rascunho-1': {
      titulo: 'Política de Privacidade (rascunho, a validar juridicamente)',
      conteudo:
        `${AVISO}\n\nPontos que o texto definitivo deverá tratar, ainda sem redação final:\n` +
        '- quais dados são guardados (e-mail, nome, UF, telefone ou e-mail de contato opcional) e para quê;\n' +
        '- consentimentos e como revogá-los;\n' +
        '- exportação dos dados e exclusão da conta, com prazos;\n' +
        '- o que permanece depois da exclusão e por quanto tempo (registros de moderação, cópias de segurança);\n' +
        '- contato do responsável pelos dados (a definir).'
    }
  }
};
