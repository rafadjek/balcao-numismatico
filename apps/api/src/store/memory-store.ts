import {
  ANUNCIOS_SEED,
  AnuncioCompleto,
  CATALOGO_REFERENCIA_SEED,
  CatalogoReferencia,
  RadarAlerta,
  calcularDistanciaHammingHex,
  calcularCustoMedioUnitario
} from '@balcao/shared';

export interface SessaoWhatsApp {
  telefone_e164: string;
  estado_atual:
    | 'MENU_INICIAL'
    | 'FLUXO_VENDEDOR_CONFIRMACAO'
    | 'FLUXO_VENDEDOR_CORRECAO'
    | 'FLUXO_COMPRADOR_BUSCA'
    | 'FLUXO_RADAR_CONFIG'
    | 'FLUXO_AVALIACAO_P2P';
  anuncio_rascunho_id?: string | null;
  contexto: Record<string, unknown>;
  ultima_interacao_em: string;
}

export type MutacaoPersistivel =
  | { tipo: 'anuncio'; valor: AnuncioCompleto }
  | { tipo: 'radar'; valor: RadarAlerta }
  | { tipo: 'sessao'; valor: SessaoWhatsApp };

export interface EstadoPersistido {
  anuncios: AnuncioCompleto[];
  catalogo?: CatalogoReferencia[];
  radares: RadarAlerta[];
  sessoes: SessaoWhatsApp[];
  gruposParceiros: string[];
}

class BalcaoStore {
  private anuncios: AnuncioCompleto[] = structuredClone(ANUNCIOS_SEED);
  private catalogo: CatalogoReferencia[] = structuredClone(CATALOGO_REFERENCIA_SEED);
  private radares: RadarAlerta[] = [
    {
      id: 'radar-1',
      usuario_telefone: '+5511988887777',
      tipo_alerta: 'lote_revenda',
      apenas_oportunidades: false,
      ativo: true,
      criado_em: new Date().toISOString()
    }
  ];
  private sessoes = new Map<string, SessaoWhatsApp>();
  private gruposParceiros = new Set<string>(['120363000000001@g.us', '120363000000002@g.us']);
  private seqNumero = 1005;
  private gravador?: (mutacao: MutacaoPersistivel) => Promise<void>;
  private filaGravacao: Promise<void> = Promise.resolve();
  private erroGravacao: unknown;

  configurarPersistencia(gravador: (mutacao: MutacaoPersistivel) => Promise<void>): void {
    this.gravador = gravador;
  }

  hidratar(estado: EstadoPersistido): void {
    this.anuncios = structuredClone(estado.anuncios);
    this.catalogo = structuredClone(estado.catalogo ?? this.catalogo);
    this.radares = structuredClone(estado.radares);
    this.sessoes = new Map(estado.sessoes.map((sessao) => [sessao.telefone_e164, structuredClone(sessao)]));
    this.gruposParceiros = new Set(estado.gruposParceiros);
    const maiorCodigo = this.anuncios.reduce((max, anuncio) => {
      const numero = Number(anuncio.codigo_num.match(/\d+$/)?.[0] ?? 0);
      return Math.max(max, numero);
    }, 1004);
    this.seqNumero = maiorCodigo + 1;
  }

  async aguardarPersistencia(): Promise<void> {
    await this.filaGravacao;
    if (this.erroGravacao) {
      const erro = this.erroGravacao;
      this.erroGravacao = undefined;
      throw erro;
    }
  }

  private enfileirar(mutacao: MutacaoPersistivel): void {
    if (!this.gravador) return;
    const snapshot = structuredClone(mutacao);
    this.filaGravacao = this.filaGravacao.then(async () => {
      try {
        await this.gravador?.(snapshot);
      } catch (erro) {
        this.erroGravacao = erro;
        console.error('Falha ao persistir dados no PostgreSQL:', erro);
      }
    });
  }

  proximoCodigoNum(): string {
    return `#NUM-${this.seqNumero++}`;
  }

  isGrupoParceiro(jid: string): boolean {
    return this.gruposParceiros.has(jid);
  }

  listarAnuncios(filtros?: {
    q?: string;
    categoria?: string;
    periodo?: string;
    tipo?: string;
    material?: string;
    conservacao?: string;
    oportunidade?: boolean;
    precoMin?: number;
    precoMax?: number;
    status?: string;
  }): AnuncioCompleto[] {
    const statusAlvo = filtros?.status ?? 'ativo';
    return this.anuncios.filter((a) => {
      if (a.status !== statusAlvo) return false;
      if (filtros?.categoria && filtros.categoria !== 'todos' && a.categoria_oferta !== filtros.categoria) {
        return false;
      }
      if (filtros?.oportunidade && !a.oportunidade_ia) return false;
      if (filtros?.precoMin !== undefined && (a.preco_total_centavos ?? 0) < filtros.precoMin) return false;
      if (filtros?.precoMax !== undefined && (a.preco_total_centavos ?? 0) > filtros.precoMax) return false;

      if (filtros?.periodo) {
        const matchPeriodo = a.itens.some((i) =>
          (i.plano_monetario ?? '').toLowerCase().includes(filtros.periodo!.toLowerCase())
        );
        if (!matchPeriodo) return false;
      }
      if (filtros?.tipo) {
        const matchTipo = a.itens.some((i) => i.tipo === filtros.tipo);
        if (!matchTipo) return false;
      }
      if (filtros?.material) {
        const matchMat = a.itens.some((i) =>
          (i.material_estimado ?? '').toLowerCase().includes(filtros.material!.toLowerCase())
        );
        if (!matchMat) return false;
      }
      if (filtros?.conservacao) {
        const matchCons = a.itens.some((i) => i.conservacao_estimada === filtros.conservacao);
        if (!matchCons) return false;
      }
      if (filtros?.q) {
        const termo = filtros.q.toLowerCase();
        const texto = [
          a.codigo_num,
          a.titulo,
          a.descricao_original,
          a.motivo_oportunidade ?? '',
          ...a.hashtags,
          ...a.itens.map((i) => `${i.valor_facial ?? ''} ${i.ano ?? ''} ${i.plano_monetario ?? ''}`)
        ]
          .join(' ')
          .toLowerCase();
        if (!texto.includes(termo)) return false;
      }
      return true;
    });
  }

  buscarPorCodigo(codigo: string): AnuncioCompleto | undefined {
    return this.anuncios.find((a) => a.codigo_num.toUpperCase() === codigo.toUpperCase());
  }

  buscarPorId(id: string): AnuncioCompleto | undefined {
    return this.anuncios.find((a) => a.id === id);
  }

  buscarPorVendedor(telefone: string): AnuncioCompleto[] {
    return this.anuncios.filter((a) => a.vendedor.telefone_e164 === telefone && a.status === 'ativo');
  }

  verificarDuplicidadePHash(telefoneVendedor: string, phash: string): AnuncioCompleto | undefined {
    return this.anuncios.find(
      (a) =>
        a.vendedor.telefone_e164 === telefoneVendedor &&
        ['aguardando_confirmacao', 'ativo', 'pausado'].includes(a.status) &&
        calcularDistanciaHammingHex(a.phash_imagem_principal, phash) <= 5
    );
  }

  salvarAnuncio(anuncio: AnuncioCompleto): AnuncioCompleto {
    anuncio.custo_medio_unitario_centavos = calcularCustoMedioUnitario(
      anuncio.preco_total_centavos,
      anuncio.qtd_itens_detectados
    );
    const idx = this.anuncios.findIndex((a) => a.id === anuncio.id);
    if (idx >= 0) {
      this.anuncios[idx] = anuncio;
    } else {
      this.anuncios.unshift(anuncio);
    }
    this.enfileirar({ tipo: 'anuncio', valor: anuncio });
    return anuncio;
  }

  marcarVendido(codigoNum: string, telefoneSolicitante?: string): { ok: boolean; anuncio?: AnuncioCompleto; erro?: string } {
    const anuncio = this.buscarPorCodigo(codigoNum);
    if (!anuncio) return { ok: false, erro: `Anúncio ${codigoNum} não encontrado.` };
    if (telefoneSolicitante && anuncio.vendedor.telefone_e164 !== telefoneSolicitante) {
      return { ok: false, erro: `Apenas o vendedor responsável pode baixar ${codigoNum}.` };
    }
    anuncio.status = 'vendido';
    anuncio.vendedor.vendas_concluidas += 1;
    this.salvarAnuncio(anuncio);
    return { ok: true, anuncio };
  }

  listarCatalogoReferencia(): CatalogoReferencia[] {
    return this.catalogo;
  }

  listarRadares(telefone?: string): RadarAlerta[] {
    if (!telefone) return this.radares;
    return this.radares.filter((r) => r.usuario_telefone === telefone);
  }

  adicionarRadar(alerta: RadarAlerta): RadarAlerta {
    this.radares.push(alerta);
    this.enfileirar({ tipo: 'radar', valor: alerta });
    return alerta;
  }

  casarRadaresParaAnuncio(anuncio: AnuncioCompleto): RadarAlerta[] {
    return this.radares.filter((r) => {
      if (!r.ativo) return false;
      if (r.apenas_oportunidades && !anuncio.oportunidade_ia) return false;
      if (r.preco_max_centavos && (anuncio.preco_total_centavos ?? 0) > r.preco_max_centavos) return false;
      if (r.tipo_alerta === 'lote_revenda') {
        return anuncio.categoria_oferta === 'lote_revenda';
      }
      if (r.palavra_chave) {
        const kw = r.palavra_chave.toLowerCase();
        const texto = `${anuncio.titulo} ${anuncio.itens.map((i) => `${i.valor_facial ?? ''} ${i.ano ?? ''}`).join(' ')}`.toLowerCase();
        return texto.includes(kw);
      }
      return true;
    });
  }

  obterSessao(telefone: string): SessaoWhatsApp {
    const existente = this.sessoes.get(telefone);
    if (existente) return existente;
    const nova: SessaoWhatsApp = {
      telefone_e164: telefone,
      estado_atual: 'MENU_INICIAL',
      contexto: {},
      ultima_interacao_em: new Date().toISOString()
    };
    this.sessoes.set(telefone, nova);
    this.enfileirar({ tipo: 'sessao', valor: nova });
    return nova;
  }

  atualizarSessao(telefone: string, patch: Partial<SessaoWhatsApp>): SessaoWhatsApp {
    const atual = this.obterSessao(telefone);
    const atualizada: SessaoWhatsApp = {
      ...atual,
      ...patch,
      ultima_interacao_em: new Date().toISOString()
    };
    this.sessoes.set(telefone, atualizada);
    this.enfileirar({ tipo: 'sessao', valor: atualizada });
    return atualizada;
  }
}

export const store = new BalcaoStore();
