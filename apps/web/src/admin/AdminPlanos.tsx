import { Aviso } from '../ui/Faixas';
import { Link } from '../ui/Link';
import { CartelaCarregando, ErroCarga, dataHoraBr, useCarga } from '../conta/comum';

/** 0490: uso medido de hora em hora (o mesmo que vai no aviso do WhatsApp) e a lista de espera dos planos. Só contagens. */
interface Dados {
  lista: { total: number; vendedor: number; radar: number };
  uso: { recurso: 'arquivos' | 'banco' | 'robo' | 'ia' | 'contas'; percentual: number | null; faixa: 0 | 50 | 70 | 90; medido_em: string | null; avisado_em: string | null }[];
  aviso_whatsapp: boolean;
}

const ROTULO: Record<Dados['uso'][number]['recurso'], string> = {
  arquivos: 'Fotos (1 GB grátis)',
  banco: 'Banco (500 MB grátis)',
  robo: 'Robô: mensagens em 24 h',
  ia: 'IA por foto hoje',
  contas: 'Contas (meta de 500)',
};

const pct = (n: number): string => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

export function AdminPlanos() {
  const { estado, recarregar } = useCarga<Dados>('GET /admin/planos');
  if (estado.fase === 'carregando') return <CartelaCarregando texto="Medindo o uso…" />;
  if (estado.fase !== 'ok') return estado.fase === 'erro' ? <ErroCarga falha={estado.falha} aoTentar={recarregar} /> : null;
  const d = estado.dados;
  const medido = d.uso.find((u) => u.medido_em)?.medido_em ?? null;
  return (
    <>
      {!d.aviso_whatsapp && (
        <Aviso tom="aviso">
          Os avisos de uso vão para o WhatsApp ligado a esta conta de administração, e ela ainda não tem um. Ligue o seu número em <Link href="/conta">Minha conta</Link>, na parte WhatsApp.
        </Aviso>
      )}
      <ul className="adm-planos__uso" aria-label="Uso medido">
        {d.uso.map((u) => (
          <li key={u.recurso} className="adm-planos__linha">
            <span>{ROTULO[u.recurso]}</span>
            <meter className="adm-meter" min={0} max={100} low={49.99} high={89.99} optimum={0} value={Math.min(100, u.percentual ?? 0)} aria-label={`${ROTULO[u.recurso]}: ${u.percentual === null ? 'sem dado' : pct(u.percentual)}`} />
            <span className="adm-planos__pct">{u.percentual === null ? 'sem dado' : pct(u.percentual)}</span>
          </li>
        ))}
      </ul>
      <p className="adm-nota">
        {medido ? `Medido em ${dataHoraBr(medido)}, de hora em hora.` : 'Ainda sem medição: a primeira sai no próximo minuto do agendador.'} O WhatsApp avisa quando fotos, banco ou contas passam de 50%, 70% e 90%, e quando a IA ou o robô
        passam de 90% do teto do dia. No máximo uma mensagem a cada 20 horas.
      </p>
      <h3 className="radar__subtitulo">Lista de espera dos planos</h3>
      <p className="adm-planos__lista">
        <span>
          <strong>{d.lista.total}</strong> {d.lista.total === 1 ? 'pessoa' : 'pessoas'}
        </span>
        <span>
          <strong>{d.lista.vendedor}</strong> no Plano Vendedor
        </span>
        <span>
          <strong>{d.lista.radar}</strong> no Radar na hora
        </span>
      </p>
      <p className="adm-nota">
        A página pública é <Link href="/planos">Planos</Link>. Ninguém é cobrado: a lista só mostra o interesse.
      </p>
    </>
  );
}
