/**
 * Simulador do Storage (L1g, pronto para L3B1): bucket privado `fotos`, sem sobrescrever (409),
 * com falha parcial (`X-Simular-Falha-Parcial: 1` grava o objeto e responde 500, como numa queda após a gravação).
 * Só bytes fictícios, em memória.
 */
import { executarComoPrograma, responder, subir, type Pedido, type Simulador } from '../auth/base.ts';

export async function iniciarSimulador(porta = 0): Promise<Simulador & { objetos: () => string[] }> {
  const objetos = new Map<string, Buffer>();
  const tratar = (p: Pedido) => {
    const m = /^\/objeto\/(fotos)\/([A-Za-z0-9_./-]{1,200})$/.exec(p.caminho);
    if (p.caminho === '/__lista' && p.metodo === 'GET') return responder(p.res, 200, { objetos: [...objetos.keys()].sort() });
    if (!m || m[2]?.includes('..')) return responder(p.res, 404, { erro: 'não encontrado' });
    const chave = m[2] as string;
    if (p.metodo === 'PUT') {
      if (objetos.has(chave)) return responder(p.res, 409, { erro: 'já existe' });
      if (p.req.headers['x-simular-falha'] === '503') return responder(p.res, 503, { erro: 'falha simulada' });
      objetos.set(chave, p.corpo);
      if (p.req.headers['x-simular-falha-parcial'] === '1') return responder(p.res, 500, { erro: 'falha parcial simulada: objeto gravado' });
      return responder(p.res, 201, { chave, tamanho: p.corpo.length });
    }
    if (p.metodo === 'GET') {
      const o = objetos.get(chave);
      if (!o) return responder(p.res, 404, { erro: 'não encontrado' });
      p.res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(o.length), 'cache-control': 'no-store' }).end(o);
      return;
    }
    if (p.metodo === 'DELETE') return objetos.delete(chave) ? responder(p.res, 204) : responder(p.res, 404, { erro: 'não encontrado' });
    return responder(p.res, 405, { erro: 'método não permitido' });
  };
  const sim = await subir(tratar, porta);
  return { ...sim, objetos: () => [...objetos.keys()].sort() };
}

await executarComoPrograma('storage', import.meta.url, iniciarSimulador);
