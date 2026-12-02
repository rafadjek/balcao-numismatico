/**
 * Regra da limpeza do destino (plano 12, item 6). Função pura: recebe a listagem, os conjuntos já conferidos e o relógio;
 * devolve o que apagar e os alertas. Quem apaga e confere é o executor.
 *   - Dumps, mapas, manifestos e finais saem com 29 dias (folga de 1 dia para os 30), mesmo se os novos dumps falharem;
 *     fica só o manifesto (+ final) de retenção válido mais recente, que não tem dado pessoal.
 *   - Diários saem com 37 dias; o mais recente fica sempre.
 *   - Foto sai só se não aparece em NENHUM manifesto guardado e chegou há mais de 48 h. Para apagar fotos é preciso um manifesto
 *     válido e não vazio das últimas 48 h e todos os guardados legíveis; senão nenhuma foto sai e vem o alerta (escalonamento).
 *   - Lista vazia ou ausente nunca vale como "nenhuma foto ativa". Nome desconhecido nunca é apagado.
 */
import type { ArquivoRemoto } from './destino.ts';
import { lerNome, type Conjunto } from './manifesto.ts';

export const DIAS_DUMP = 29;
export const DIAS_DIARIO = 37;
export const HORAS_FOTO = 48;
const DIA_MS = 86_400_000;

export interface PlanoLimpeza {
  apagar: string[];
  /** Códigos (sem dado): FOTOS_SEM_MANIFESTO_RECENTE, MANIFESTO_CORROMPIDO. Com alerta, nenhuma foto é apagada. */
  alertas: string[];
  fotosMantidas: number;
}

const idadeDias = (dia: string, agora: Date): number => Math.floor((agora.getTime() - Date.parse(`${dia}T00:00:00Z`)) / DIA_MS);

export function planejarLimpeza(arquivos: readonly ArquivoRemoto[], conjuntos: readonly Conjunto[], agora: Date): PlanoLimpeza {
  const apagar = new Set<string>();
  const alertas: string[] = [];

  // Conjunto de retenção válido mais recente: o único que sobrevive aos 29 dias (só manifesto + final).
  const validos = conjuntos.filter((c): c is Extract<Conjunto, { estado: 'valido' }> => c.estado === 'valido')
    .sort((a, b) => Date.parse(b.manifesto.gerado_em) - Date.parse(a.manifesto.gerado_em));
  const ultimo = validos[0];

  for (const a of arquivos) {
    const n = lerNome(a.nome);
    if (!n || n.tipo === 'foto' || n.tipo === 'diario') continue;
    if (idadeDias(n.dia, agora) < DIAS_DUMP) continue;
    const doUltimo = ultimo && ultimo.dia === n.dia && ultimo.exec === n.exec && (n.tipo === 'manifesto' || n.tipo === 'final');
    if (!doUltimo) apagar.add(a.nome);
  }

  // Mais recente primeiro: pelo dia do nome e, no mesmo dia, pela hora de chegada (o sufixo do nome é aleatório)
  const diaDe = (nome: string): string => { const n = lerNome(nome); return n && n.tipo !== 'foto' ? n.dia : ''; };
  const diarios = arquivos.map((a) => ({ a, n: lerNome(a.nome) })).filter((x) => x.n?.tipo === 'diario')
    .sort((x, y) => (diaDe(x.a.nome) !== diaDe(y.a.nome) ? (diaDe(x.a.nome) < diaDe(y.a.nome) ? 1 : -1) : y.a.modificado.getTime() - x.a.modificado.getTime()));
  diarios.forEach(({ a, n }, i) => {
    if (i > 0 && n && n.tipo === 'diario' && idadeDias(n.dia, agora) >= DIAS_DIARIO) apagar.add(a.nome);
  });

  // Fotos: conjuntos que continuam guardados depois desta limpeza
  const guardados = conjuntos.filter((c) => c.estado !== 'incompleto' && !c.nomes.every((nome) => apagar.has(nome))
    && !(c.estado === 'valido' && apagar.has(`manifesto-${c.dia}-${c.exec}.json`)));
  if (guardados.some((c) => c.estado === 'corrompido')) alertas.push('MANIFESTO_CORROMPIDO');
  const recente = validos.find((c) => agora.getTime() - Date.parse(c.manifesto.gerado_em) <= HORAS_FOTO * 3_600_000 && c.manifesto.fotos.length > 0);
  if (!recente) alertas.push('FOTOS_SEM_MANIFESTO_RECENTE');

  let fotosMantidas = 0;
  const listadas = new Set<string>();
  for (const c of guardados) if (c.estado === 'valido') for (const f of c.manifesto.fotos) listadas.add(f.nome);
  for (const a of arquivos) {
    if (lerNome(a.nome)?.tipo !== 'foto') continue;
    const velha = agora.getTime() - a.modificado.getTime() > HORAS_FOTO * 3_600_000;
    if (alertas.length === 0 && velha && !listadas.has(a.nome)) apagar.add(a.nome);
    else fotosMantidas++;
  }
  return { apagar: [...apagar].sort(), alertas, fotosMantidas };
}
