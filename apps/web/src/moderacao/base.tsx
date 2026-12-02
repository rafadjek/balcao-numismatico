import type { z } from 'zod';
import type { DetalheModeracao, DecisaoRegistrada, SancaoRegistrada } from '@balcao/shared/contratos';
import type { ErroApi, DadosSessao } from '../api/cliente';
import { Aviso } from '../ui/Faixas';
import { AvisoFalha, traduzirErro, type Falha } from '../conta/comum';
import { Link } from '../ui/Link';
import { textoErroDecisao, type TextoErro } from './regras';

export type Detalhe = z.infer<typeof DetalheModeracao>;
export type DetalheAnuncio = Extract<Detalhe, { tipo: 'anuncios' }>;
export type DetalheDenuncia = Extract<Detalhe, { tipo: 'denuncias' }>;
export type DetalheContestacao = Extract<Detalhe, { tipo: 'contestacoes' }>;
export type Decisao = z.infer<typeof DecisaoRegistrada>;
export type Sancao = z.infer<typeof SancaoRegistrada>;
export type Sessao = Extract<DadosSessao, { visitante: false }>;

/**
 * As rotas de decisão de denúncia e contestação pedem `versao`, mas o detalhe delas não devolve versão (lacuna do contrato v2).
 * Até o contrato trazer o campo, a tela envia 1 e deixa o servidor decidir pela trava do caso (JA_DECIDIDO).
 */
export const VERSAO_CASO_PROVISORIA = 1;

export interface Resultado {
  falha: Falha | null;
  texto: TextoErro | null;
}

/** Traduz o erro da API: o código conhecido da moderação vence; o resto usa o tradutor comum (429, 503, rede). */
export function resultadoDe(e: ErroApi): Resultado {
  if (e.tipo === 'api') {
    const texto = textoErroDecisao(e.codigo);
    if (texto) return { falha: { tipo: 'geral', codigo: e.codigo, mensagem: texto.mensagem, campos: {} }, texto };
  }
  return { falha: traduzirErro(e), texto: null };
}

/** Aviso de falha da moderação. Reautenticação leva à tela própria e volta para cá. */
export function AvisoMod({ falha, acoes }: { falha: Falha | null; acoes?: React.ReactNode }) {
  if (!falha) return null;
  if (falha.tipo === 'reauth') {
    return (
      <Aviso
        tom="erro"
        viva
        acoes={
          <Link href="/reautenticar?voltar=/moderacao" className="botao botao--secundario botao--compacto">
            Confirmar a senha
          </Link>
        }
      >
        Para continuar, confirme a sua senha. Nada foi alterado.
      </Aviso>
    );
  }
  return <AvisoFalha falha={falha} acoes={acoes} contagem textoLimite="Muitas ações seguidas. Por segurança, pedimos uma pausa antes da próxima decisão." />;
}

export const DATA_CURTA = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const curto = (id: string) => id.slice(-8);
