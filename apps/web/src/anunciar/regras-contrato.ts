/** Só para os testes: o corpo do PUT /meus-anuncios/:id lido direto do contrato congelado. */
import { ROTAS_M1 } from '@balcao/shared/contratos';

const rota = ROTAS_M1.find((r) => r.id === 'PUT /meus-anuncios/:id');
if (!rota?.entrada.corpo) throw new Error('Rota fora do contrato');
export const CorpoCompletoTeste = rota.entrada.corpo;
