import { Icone, type NomeIcone } from './Icone';

export type EstadoCanal = 'ok' | 'degradado' | 'fora' | 'desligado' | 'aguardando' | 'semdado';

const CANAIS: Record<EstadoCanal, { icone: NomeIcone; rotulo: string }> = {
  ok: { icone: 'certo', rotulo: 'Ok' },
  degradado: { icone: 'alerta', rotulo: 'Degradado' },
  fora: { icone: 'errado', rotulo: 'Fora do ar' },
  desligado: { icone: 'desligar', rotulo: 'Desligado' },
  aguardando: { icone: 'relogio', rotulo: 'Aguardando credencial' },
  semdado: { icone: 'info', rotulo: 'Sem dado' },
};

interface Props {
  canal: string;
  estado: EstadoCanal;
  /** Texto pronto, por exemplo "Última checagem 01/12/2026 às 14:10". */
  ultimaChecagem?: string;
  /** Último erro, curto. */
  ultimoErro?: string;
}

export function SeloCanal({ canal, estado, ultimaChecagem, ultimoErro }: Props) {
  const { icone, rotulo } = CANAIS[estado];
  return (
    <span className={`selo-canal selo-canal--${estado}`}>
      <Icone nome={icone} tamanho={18} />
      <span className="selo-canal__nome">
        {canal}: {rotulo}
      </span>
      {ultimaChecagem && <span className="selo-canal__detalhe">{ultimaChecagem}</span>}
      {ultimoErro && <span className="selo-canal__detalhe">{ultimoErro}</span>}
    </span>
  );
}
