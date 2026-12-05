import { useEffect, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import type { ContaPropria, ContatoProprio } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Caixa } from '../ui/Caixa';
import { Campo } from '../ui/Campo';
import { GrupoOpcoes, Opcao } from '../ui/Opcoes';
import { CampoEmail } from './campos';
import { Link } from '../ui/Link';
import { AvisoFalha, EMAIL_OK, traduzirErro, useCarga, useEnvio, useFocoApos, useFocoNoErro, type Falha } from './comum';
import { ModalReautenticar } from './Reautenticar';

type Proprio = z.infer<typeof ContatoProprio>;
type Tipo = Proprio['tipo'];

/** Versão do consentimento de contato: o da Política de privacidade que o descreve (item 4). Nova Política = trocar aqui também. */
export const CONSENTIMENTO_CONTATO = '2026-12-05';

const ROTULO: Record<Tipo, string> = { telefone: 'Telefone (WhatsApp)', email: 'E-mail' };

/** Aceita DDD + número (10 ou 11 dígitos, com ou sem parênteses e traço), 55 na frente ou outro país começando com "+". Devolve +DDI... ou null. */
export function telefoneInternacional(digitado: string): string | null {
  const t = digitado.trim();
  const dig = t.replace(/\D/g, '');
  if (t.startsWith('+')) return /^[1-9]\d{9,14}$/.test(dig) ? `+${dig}` : null;
  const semZero = dig.replace(/^0+/, '');
  if (/^[1-9]\d(9\d{8}|[2-8]\d{7})$/.test(semZero)) return `+55${semZero}`;
  if (/^55[1-9]\d(9\d{8}|[2-8]\d{7})$/.test(semZero)) return `+${semZero}`;
  return null;
}

interface PropsForm {
  atual: Proprio | null;
  aoSalvar: (c: Proprio) => void;
  aoCancelar: () => void;
}

function FormContato({ atual, aoSalvar, aoCancelar }: PropsForm) {
  const [tipo, setTipo] = useState<Tipo>(atual?.tipo ?? 'telefone');
  const [telefone, setTelefone] = useState('');
  const [email, setEmail] = useState('');   // nunca pré-preenche com o e-mail de login (evita expô-lo por descuido)
  const [aceite, setAceite] = useState(false);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [confirmar, setConfirmar] = useState(false);
  const { enviando, executar } = useEnvio();
  const { ref, focar } = useFocoNoErro();
  // o botão que abriu o formulário some: o foco vai para a escolha do tipo de contato
  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>('input:checked') ?? ref.current?.querySelector<HTMLElement>('input'))?.focus();
  }, [ref]);

  function corpo(): { tipo: 'telefone'; telefone: string; consentimento_versao: string } | { tipo: 'email'; email: string; consentimento_versao: string } | null {
    if (tipo === 'telefone') {
      const t = telefoneInternacional(telefone);
      return t ? { tipo, telefone: t, consentimento_versao: CONSENTIMENTO_CONTATO } : null;
    }
    const e = email.trim();
    return EMAIL_OK.test(e) && e.length <= 254 ? { tipo, email: e, consentimento_versao: CONSENTIMENTO_CONTATO } : null;
  }

  function pedir(e: FormEvent) {
    e.preventDefault();
    setFalha(null);
    const n: Record<string, string> = {};
    if (!corpo()) {
      if (tipo === 'telefone') n.telefone = 'Digite o telefone com DDD: 10 ou 11 números. De outro país, comece com + e o código do país.';
      else n.email = 'Digite um e-mail completo, como nome@exemplo.com.br.';
    }
    if (!aceite) n.aceite = 'Marque a autorização para o contato aparecer a quem pedir.';
    setErros(n);
    if (Object.keys(n).length) return focar();
    setConfirmar(true);
  }

  async function salvar() {
    setConfirmar(false);
    const b = corpo();
    if (!b) return;
    const r = await executar((api) => api.chamar<Proprio>('PUT /conta/contato', { corpo: b }));
    if (!r) return;
    if (r.ok) return aoSalvar(r.dados);
    const f = traduzirErro(r.erro);
    if (f?.tipo === 'campos' || (r.erro.tipo === 'api' && r.erro.codigo === 'VALIDACAO')) {
      setErros(tipo === 'telefone' ? { telefone: 'Não conseguimos usar este telefone. Confira o DDD e os números.' } : { email: 'Não conseguimos usar este e-mail. Confira e tente de novo.' });
      setFalha(null);
      return focar();
    }
    setFalha(f);
    focar();
  }

  return (
    <>
      <form ref={ref} onSubmit={pedir} noValidate className="formulario">
        <AvisoFalha falha={falha} />
        <GrupoOpcoes legenda="Como quer ser procurado?" colunas={2}>
          {(['telefone', 'email'] as const).map((t) => (
            <Opcao key={t} nome="tipo_contato" valor={t} marcado={tipo === t} aoMarcar={(v) => { setTipo(v as Tipo); setErros({}); }}>
              {ROTULO[t]}
            </Opcao>
          ))}
        </GrupoOpcoes>
        {tipo === 'telefone' ? (
          <Campo
            rotulo="Telefone"
            name="telefone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={telefone}
            onChange={(e) => setTelefone(e.target.value)}
            erro={erros.telefone}
            ajuda="Com DDD. Quem pedir o contato vê o número e um botão para abrir a conversa no WhatsApp."
          />
        ) : (
          <CampoEmail
            rotulo="E-mail de contato"
            valor={email}
            aoMudar={setEmail}
            erro={erros.email}
            ajuda="Prefira um e-mail diferente do que você usa para entrar no Balcão. Quem pedir o contato vê este endereço."
          />
        )}
        <Caixa name="aceite_contato" checked={aceite} onChange={(e) => setAceite(e.target.checked)} erro={erros.aceite}>
          Autorizo mostrar este contato a quem pedir em um anúncio meu. Posso remover quando quiser.
        </Caixa>
        <div className="acoes-linha">
          <Botao type="submit" carregando={enviando} textoCarregando="Salvando…">
            Salvar contato
          </Botao>
          <Botao variante="secundario" onClick={aoCancelar}>
            Cancelar
          </Botao>
        </div>
      </form>
      {confirmar && (
        <ModalReautenticar
          titulo="Salvar o contato?"
          texto="Confirme a sua senha para salvar o contato que os compradores vão ver."
          botao="Salvar contato"
          aoConcluir={salvar}
          aoFechar={() => setConfirmar(false)}
        />
      )}
    </>
  );
}

/** Cartão "Contato para compradores" (decisão C1): telefone OU e-mail, mostrado só a quem pedir, com registro. */
export function ContatoVenda({ conta, aoMudar }: { conta: z.infer<typeof ContaPropria>; aoMudar: (c: Proprio | null) => void }) {
  const [editando, setEditando] = useState(false);
  const [remover, setRemover] = useState(false);
  const [aviso, setAviso] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const { ref: acoes, focar } = useFocoApos();
  const c = conta.contato;

  async function apagar() {
    setRemover(false);
    setFalha(null);
    const r = await executar((api) => api.chamar('DELETE /conta/contato'));
    if (!r) return;
    if (r.ok) {
      setAviso('Contato removido. Quem pedir contato nos seus anúncios vai ver "Sem contato disponível".');
      focar();
      return aoMudar(null);
    }
    setFalha(traduzirErro(r.erro));
  }

  if (editando) {
    return (
      <FormContato
        atual={c}
        aoSalvar={(n) => {
          aoMudar(n);
          setEditando(false);
          setAviso('Contato salvo. Ele aparece só para quem pedir contato em um anúncio seu.');
          focar();
        }}
        aoCancelar={() => {
          setEditando(false);
          focar();
        }}
      />
    );
  }

  return (
    <>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      {c ? (
        <dl className="dados">
          <div className="dado">
            <dt>{ROTULO[c.tipo]}</dt>
            <dd>
              <span className="quebra">{c.mascarado}</span>
            </dd>
          </div>
        </dl>
      ) : (
        <Aviso tom="aviso">Sem contato, quem se interessar pelas suas peças não consegue falar com você.</Aviso>
      )}
      <p>Só aparece completo para quem pedir contato em um anúncio seu. O Balcão registra quem viu e limita a 20 contatos por pessoa por dia.</p>
      <div className="acoes-linha" ref={acoes}>
        <Botao
          variante={c ? 'secundario' : 'primario'}
          onClick={() => {
            setAviso('');
            setEditando(true);
          }}
        >
          {c ? 'Trocar contato' : 'Cadastrar contato'}
        </Botao>
        {c && (
          <Botao variante="perigo" carregando={enviando} textoCarregando="Removendo…" onClick={() => setRemover(true)}>
            Remover contato
          </Botao>
        )}
      </div>
      {remover && (
        <ModalReautenticar
          titulo="Remover o contato?"
          texto="Seus anúncios continuam no ar, mas ninguém vai conseguir ver um contato seu. Confirme a sua senha."
          botao="Remover contato"
          perigo
          aoConcluir={apagar}
          aoFechar={() => setRemover(false)}
        />
      )}
    </>
  );
}

/** No envio do anúncio: avisa (sem bloquear) quando a conta ainda não tem contato. Falha ao carregar não mostra nada. */
export function AvisoSemContato() {
  const { estado } = useCarga<z.infer<typeof ContaPropria>>('GET /conta');
  if (estado.fase !== 'ok' || estado.dados.contato) return null;
  return (
    <Aviso tom="aviso">
      Você ainda não cadastrou um telefone ou e-mail de contato. Sem ele, quem se interessar não consegue falar com você.{' '}
      <Link href="/conta#contato">Cadastrar contato</Link>
    </Aviso>
  );
}
