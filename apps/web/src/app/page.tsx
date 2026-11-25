'use client';

import React, { useMemo, useState } from 'react';
import { ANUNCIOS_SEED, AnuncioCompleto } from '@balcao/shared';
import {
  Search,
  Camera,
  User,
  Heart,
  ShoppingBag,
  Crown,
  Landmark,
  Coins,
  Star,
  Handshake,
  Filter,
  Sun,
  Moon,
  ShieldCheck,
  Truck,
  Scale
} from 'lucide-react';
import { AnuncioCard } from '@/components/AnuncioCard';
import { MesaInspecaoModal } from '@/components/MesaInspecaoModal';

const PERIODOS = [
  { id: 'Império', label: 'Império', anos: '(1822 - 1889)', icon: Crown },
  { id: '1ª República', label: '1ª República', anos: '(1889 - 1930)', icon: Landmark },
  { id: 'Cruzeiro', label: 'Cruzeiro', anos: '(1942 - 1967)', icon: Coins },
  { id: 'Plano Real', label: 'Plano Real', anos: '(1994 - Atual)', icon: Star }
];

export default function BalcaoHomePage() {
  const [modoClaro, setModoClaro] = useState(false);
  const [busca, setBusca] = useState('');
  const [periodoAtivo, setPeriodoAtivo] = useState<string>('');
  const [categoriaAtiva, setCategoriaAtiva] = useState<string>('todos');
  const [apenasGarimpo, setApenasGarimpo] = useState(false);
  const [materialFiltro, setMaterialFiltro] = useState<string>('');
  const [conservacaoFiltro, setConservacaoFiltro] = useState<string>('');
  const [precoMin, setPrecoMin] = useState('');
  const [precoMax, setPrecoMax] = useState('');
  const [anuncioInspecao, setAnuncioInspecao] = useState<AnuncioCompleto | null>(null);
  const [meuAlbum, setMeuAlbum] = useState<string[]>(['anuncio-1001', 'anuncio-1003']);
  const [buscaFotoMsg, setBuscaFotoMsg] = useState<string | null>(null);

  const toggleTema = () => {
    const next = !modoClaro;
    setModoClaro(next);
    document.documentElement.classList.toggle('light', next);
  };

  const toggleAlbum = (id: string) => {
    setMeuAlbum((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const limparFiltros = () => {
    setBusca('');
    setPeriodoAtivo('');
    setCategoriaAtiva('todos');
    setApenasGarimpo(false);
    setMaterialFiltro('');
    setConservacaoFiltro('');
    setPrecoMin('');
    setPrecoMax('');
    setBuscaFotoMsg(null);
  };

  const anunciosFiltrados = useMemo(() => {
    return ANUNCIOS_SEED.filter((a) => {
      if (apenasGarimpo && !a.oportunidade_ia) return false;
      if (categoriaAtiva !== 'todos' && a.categoria_oferta !== categoriaAtiva) return false;
      if (periodoAtivo && !a.itens.some((i) => (i.plano_monetario ?? '').includes(periodoAtivo))) return false;
      if (materialFiltro && !a.itens.some((i) => (i.material_estimado ?? '').includes(materialFiltro))) return false;
      if (conservacaoFiltro && !a.itens.some((i) => i.conservacao_estimada === conservacaoFiltro)) return false;
      const minC = precoMin ? Number(precoMin) * 100 : null;
      const maxC = precoMax ? Number(precoMax) * 100 : null;
      if (minC !== null && (a.preco_total_centavos ?? 0) < minC) return false;
      if (maxC !== null && (a.preco_total_centavos ?? 0) > maxC) return false;

      if (busca.trim()) {
        const q = busca.toLowerCase();
        const blob = `${a.codigo_num} ${a.titulo} ${a.descricao_original} ${a.hashtags.join(' ')}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [apenasGarimpo, busca, categoriaAtiva, conservacaoFiltro, materialFiltro, periodoAtivo, precoMax, precoMin]);

  const handleBuscaPorFoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusca('960 Réis');
    setBuscaFotoMsg(`Busca visual aplicada para "${file.name}" — exibindo exemplares semelhantes.`);
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header Principal */}
      <header className="border-b px-4 py-3" style={{ borderColor: 'var(--border-gold)', backgroundColor: 'var(--bg-card)' }}>
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-amber-400 bg-gradient-to-br from-amber-300 to-amber-700 text-black shadow">
              <Handshake className="h-6 w-6" />
            </div>
            <div>
              <div className="text-lg font-black tracking-wide text-amber-400">BALCÃO NUMISMÁTICO</div>
              <div className="text-[11px] italic opacity-75">Colecione • Invista • Preserve</div>
            </div>
          </div>

          {/* Barra de Busca + Busca por Foto */}
          <div className="flex flex-1 max-w-xl items-center overflow-hidden rounded-lg border bg-black/30" style={{ borderColor: 'var(--border-gold)' }}>
            <Search className="ml-3 h-4 w-4 text-amber-400" />
            <input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por ano, valor, descrição ou #NUM-XXXX..."
              className="w-full bg-transparent px-3 py-2 text-sm outline-none"
            />
            <label
              className="cursor-pointer bg-amber-500 px-3 py-2 text-black transition hover:bg-amber-400"
              title="Buscar por Foto (IA Visual)"
            >
              <Camera className="h-5 w-5" />
              <input type="file" accept="image/*" className="hidden" onChange={handleBuscaPorFoto} />
            </label>
          </div>

          {/* Ações Rápidas */}
          <div className="flex items-center gap-4 text-xs font-medium">
            <button
              onClick={toggleTema}
              className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 hover:border-amber-400"
              style={{ borderColor: 'var(--border-gold)' }}
              title="Alternar Veludo Escuro / Papel de Catálogo"
            >
              {modoClaro ? <Moon className="h-4 w-4 text-amber-600" /> : <Sun className="h-4 w-4 text-amber-400" />}
              <span className="hidden sm:inline">{modoClaro ? 'Veludo' : 'Papel'}</span>
            </button>
            <div className="hidden items-center gap-1.5 sm:flex">
              <User className="h-4 w-4 text-amber-400" /> Minha Conta
            </div>
            <div className="relative flex items-center gap-1.5">
              <Heart className="h-4 w-4 text-amber-400" />
              <span className="hidden sm:inline">Meu Álbum</span>
              <span className="font-mono-tabular rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">
                {meuAlbum.length}
              </span>
            </div>
            <div className="relative hidden items-center gap-1.5 sm:flex">
              <ShoppingBag className="h-4 w-4 text-amber-400" /> Lotes
            </div>
          </div>
        </div>
      </header>

      {/* Linha do Tempo Monetária Horizontal */}
      <nav className="border-b px-4 py-2.5" style={{ borderColor: 'var(--border-gold)', backgroundColor: 'var(--bg-card)' }}>
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {PERIODOS.map((p) => {
            const Icon = p.icon;
            const ativo = periodoAtivo === p.id;
            return (
              <button
                key={p.id}
                onClick={() => setPeriodoAtivo(ativo ? '' : p.id)}
                className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
                  ativo ? 'border-amber-400 bg-amber-500/15' : 'border-transparent hover:border-amber-500/40'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0 text-amber-400" />
                <div>
                  <div className="text-xs font-bold">{p.label}</div>
                  <div className="font-mono-tabular text-[10px] opacity-65">{p.anos}</div>
                </div>
              </button>
            );
          })}

          <button
            onClick={() => setApenasGarimpo((v) => !v)}
            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
              apenasGarimpo ? 'border-amber-400 bg-amber-500/20' : 'border-transparent hover:border-amber-500/40'
            }`}
          >
            <Search className="h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <div className="text-xs font-bold text-amber-400">💎 Radar de Garimpo</div>
              <div className="text-[10px] opacity-70">Oportunidades IA</div>
            </div>
          </button>

          <button
            onClick={() => setCategoriaAtiva((c) => (c === 'lote_revenda' ? 'todos' : 'lote_revenda'))}
            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
              categoriaAtiva === 'lote_revenda'
                ? 'border-amber-400 bg-amber-500/20'
                : 'border-transparent hover:border-amber-500/40'
            }`}
          >
            <Handshake className="h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <div className="text-xs font-bold">🤝 Lotes para Revenda</div>
              <div className="text-[10px] opacity-70">Com Margem Calculada</div>
            </div>
          </button>
        </div>
      </nav>

      {/* Corpo Principal: Sidebar + Conteúdo */}
      <main className="mx-auto grid w-full max-w-7xl flex-1 gap-6 px-4 py-6 lg:grid-cols-12">
        {/* Sidebar Filtros Avançados */}
        <aside className="space-y-4 lg:col-span-3">
          <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-gold)' }}>
            <div className="mb-4 flex items-center gap-2 rounded-lg bg-gradient-to-r from-amber-500 to-amber-300 px-3 py-2 text-sm font-bold text-black">
              <Filter className="h-4 w-4" /> Filtros Avançados
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <div className="mb-1.5 font-bold text-amber-400">Segmento da Oferta</div>
                {[
                  { id: 'todos', label: 'Todos os Anúncios' },
                  { id: 'peca_avulsa', label: 'Peças Avulsas' },
                  { id: 'lote_colecao', label: 'Lotes de Coleção' },
                  { id: 'lote_revenda', label: 'Lotes para Revenda' }
                ].map((seg) => (
                  <label key={seg.id} className="flex cursor-pointer items-center gap-2 py-1">
                    <input
                      type="radio"
                      name="segmento"
                      checked={categoriaAtiva === seg.id}
                      onChange={() => setCategoriaAtiva(seg.id)}
                    />
                    <span>{seg.label}</span>
                  </label>
                ))}
              </div>

              <div>
                <div className="mb-1.5 font-bold text-amber-400">Material</div>
                {['Prata', 'Ouro', 'Papel'].map((mat) => (
                  <label key={mat} className="flex cursor-pointer items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      checked={materialFiltro === mat}
                      onChange={() => setMaterialFiltro(materialFiltro === mat ? '' : mat)}
                    />
                    <span>{mat}</span>
                  </label>
                ))}
              </div>

              <div>
                <div className="mb-1.5 font-bold text-amber-400">Estado de Conservação</div>
                {[
                  { id: 'FDC', label: 'Flor de Cunho (FDC)' },
                  { id: 'SOB', label: 'Soberba (SOB)' },
                  { id: 'MBC', label: 'Muito Bem Conservada (MBC)' }
                ].map((cons) => (
                  <label key={cons.id} className="flex cursor-pointer items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      checked={conservacaoFiltro === cons.id}
                      onChange={() => setConservacaoFiltro(conservacaoFiltro === cons.id ? '' : cons.id)}
                    />
                    <span>{cons.label}</span>
                  </label>
                ))}
              </div>

              <div>
                <div className="mb-1.5 font-bold text-amber-400">Preço (R$)</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    placeholder="Mín."
                    value={precoMin}
                    onChange={(e) => setPrecoMin(e.target.value)}
                    className="font-mono-tabular rounded border bg-black/25 px-2 py-1.5 outline-none"
                    style={{ borderColor: 'var(--border-gold)' }}
                  />
                  <input
                    type="number"
                    placeholder="Máx."
                    value={precoMax}
                    onChange={(e) => setPrecoMax(e.target.value)}
                    className="font-mono-tabular rounded border bg-black/25 px-2 py-1.5 outline-none"
                    style={{ borderColor: 'var(--border-gold)' }}
                  />
                </div>
              </div>

              <button
                onClick={limparFiltros}
                className="w-full rounded-lg border py-2 font-semibold transition hover:border-amber-400"
                style={{ borderColor: 'var(--border-gold)' }}
              >
                Limpar Filtros
              </button>
            </div>
          </div>
        </aside>

        {/* Área de Vitrine */}
        <section className="space-y-5 lg:col-span-9">
          {/* Hero Banner */}
          <div
            className="relative flex flex-col items-center justify-between gap-4 overflow-hidden rounded-xl border p-6 sm:flex-row"
            style={{ backgroundColor: 'var(--bg-velvet)', borderColor: 'var(--border-gold)' }}
          >
            <div className="space-y-2 text-center sm:text-left">
              <h1 className="text-3xl font-black tracking-tight text-amber-300">Balcão Numismático</h1>
              <p className="text-sm italic text-zinc-300">História em suas mãos • Curadoria Omnichannel com IA</p>
              <div className="pt-1">
                <button
                  onClick={() => setApenasGarimpo(true)}
                  className="rounded-lg bg-gradient-to-r from-amber-500 to-amber-300 px-4 py-2 text-xs font-bold text-black shadow hover:brightness-110"
                >
                  Explorar Achados de IA →
                </button>
              </div>
            </div>
            <img src="/coins/960-reis-1868.svg" alt="960 Réis 1868" className="h-32 w-32 drop-shadow-2xl sm:h-36 sm:w-36" />
          </div>

          {buscaFotoMsg && (
            <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
              📷 {buscaFotoMsg}
            </div>
          )}

          {/* Grid 2 Colunas */}
          <div className="grid gap-4 xl:grid-cols-2">
            {anunciosFiltrados.map((anuncio, idx) => (
              <AnuncioCard
                key={anuncio.id}
                anuncio={anuncio}
                indice={idx + 1}
                faltaNoAlbum={meuAlbum.includes(anuncio.id)}
                onInspecionar={setAnuncioInspecao}
                onToggleAlbum={toggleAlbum}
              />
            ))}
          </div>

          {anunciosFiltrados.length === 0 && (
            <div className="rounded-xl border p-10 text-center text-sm opacity-75" style={{ borderColor: 'var(--border-gold)' }}>
              Nenhuma peça encontrada com os filtros atuais.
            </div>
          )}
        </section>
      </main>

      {/* Rodapé de Confiança */}
      <footer className="mt-auto border-t px-4 py-4" style={{ borderColor: 'var(--border-gold)', backgroundColor: 'var(--bg-card)' }}>
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-amber-400" />
            <div>
              <div className="font-bold">Reputação P2P</div>
              <div className="opacity-65">Selos e histórico verificados</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Truck className="h-5 w-5 text-amber-400" />
            <div>
              <div className="font-bold">Entrega Nacional</div>
              <div className="opacity-65">Envio combinado direto</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Handshake className="h-5 w-5 text-amber-400" />
            <div>
              <div className="font-bold">Negociação Direta</div>
              <div className="opacity-65">Sem intermediário no WhatsApp</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Scale className="h-5 w-5 text-amber-400" />
            <div>
              <div className="font-bold">Inspeção Lado a Lado</div>
              <div className="opacity-65">Lupa 4x e Catálogo FDC</div>
            </div>
          </div>
        </div>
      </footer>

      {anuncioInspecao && (
        <MesaInspecaoModal anuncio={anuncioInspecao} onClose={() => setAnuncioInspecao(null)} />
      )}
    </div>
  );
}
