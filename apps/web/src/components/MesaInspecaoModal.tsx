'use client';

import React, { useState } from 'react';
import {
  AnuncioCompleto,
  CATALOGO_REFERENCIA_SEED,
  ItemIdentificado,
  formatarBRL,
  gerarLinkWhatsApp
} from '@balcao/shared';
import { X, ZoomIn, Sparkles, Scale, Sun, Contrast, MessageCircle } from 'lucide-react';

interface MesaInspecaoModalProps {
  anuncio: AnuncioCompleto;
  onClose: () => void;
}

export function MesaInspecaoModal({ anuncio, onClose }: MesaInspecaoModalProps) {
  const [itemSelecionado, setItemSelecionado] = useState<ItemIdentificado>(anuncio.itens[0]);
  const [modoComparacao, setModoComparacao] = useState(false);
  const [lupaAtiva, setLupaAtiva] = useState(true);
  const [posLupa, setPosLupa] = useState({ x: 50, y: 50, visivel: false });
  const [brilho, setBrilho] = useState(105);
  const [contraste, setContraste] = useState(110);
  const [zoomSync, setZoomSync] = useState(1);

  const referencia =
    CATALOGO_REFERENCIA_SEED.find((r) => r.id === itemSelecionado?.referencia_id) ??
    CATALOGO_REFERENCIA_SEED[0];

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setPosLupa({ x, y, visivel: true });
  };

  const waLink = gerarLinkWhatsApp(anuncio.vendedor.telefone_e164, anuncio.codigo_num, anuncio.titulo);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm">
      <div
        className="relative flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border shadow-2xl"
        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-gold)' }}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3" style={{ borderColor: 'var(--border-gold)' }}>
          <div className="flex items-center gap-3">
            <span className="font-mono-tabular rounded bg-amber-500/20 px-2.5 py-1 text-xs font-bold text-amber-400">
              {anuncio.codigo_num}
            </span>
            <h2 className="text-base font-bold sm:text-lg">{anuncio.titulo}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setLupaAtiva((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                lupaAtiva ? 'border-amber-500 bg-amber-500/20 text-amber-300' : 'border-zinc-600 text-zinc-400'
              }`}
            >
              <ZoomIn className="h-4 w-4" /> Lupa 4x
            </button>
            <button
              onClick={() => setModoComparacao((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                modoComparacao ? 'border-amber-500 bg-amber-500/20 text-amber-300' : 'border-zinc-600 text-zinc-400'
              }`}
            >
              <Scale className="h-4 w-4" /> Mesa Lado a Lado
            </button>
            <button onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Área Visual (Lupa + Pinos ou Mesa Lado a Lado) */}
          <div className="space-y-3 lg:col-span-7">
            <div className={`grid gap-3 ${modoComparacao ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {/* Imagem do Vendedor */}
              <div
                onMouseMove={handleMouseMove}
                onMouseLeave={() => setPosLupa((p) => ({ ...p, visivel: false }))}
                className="relative aspect-square overflow-hidden rounded-xl border"
                style={{ backgroundColor: 'var(--bg-velvet)', borderColor: 'var(--border-gold)' }}
              >
                <img
                  src={anuncio.imagem_principal_url}
                  alt={anuncio.titulo}
                  className="h-full w-full object-contain transition-transform duration-150"
                  style={{
                    filter: `brightness(${brilho}%) contrast(${contraste}%)`,
                    transform: `scale(${zoomSync})`
                  }}
                />

                {/* Pinos Interativos Multi-Peça */}
                {anuncio.itens.map((item) => {
                  const [ymin, xmin, ymax, xmax] = item.bounding_box;
                  const top = (ymin + ymax) / 20;
                  const left = (xmin + xmax) / 20;
                  const selecionado = item.id === itemSelecionado?.id;

                  return (
                    <button
                      key={item.id}
                      onClick={() => setItemSelecionado(item)}
                      style={{ top: `${top}%`, left: `${left}%` }}
                      className={`font-mono-tabular absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 px-2 py-0.5 text-xs font-bold shadow-lg transition ${
                        item.possivel_variante
                          ? 'animate-pulse border-amber-300 bg-amber-500 text-black'
                          : selecionado
                            ? 'border-white bg-emerald-600 text-white'
                            : 'border-amber-500/80 bg-zinc-900/90 text-amber-300'
                      }`}
                      title={`Peça #${item.ordem_pino}: ${item.valor_facial ?? ''}`}
                    >
                      #{item.ordem_pino}
                    </button>
                  );
                })}

                {/* Lupa Circular 4x */}
                {lupaAtiva && posLupa.visivel && (
                  <div
                    className="pointer-events-none absolute h-36 w-36 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-400 shadow-2xl"
                    style={{
                      left: `${posLupa.x}%`,
                      top: `${posLupa.y}%`,
                      backgroundImage: `url(${anuncio.imagem_principal_url})`,
                      backgroundRepeat: 'no-repeat',
                      backgroundSize: '400%',
                      backgroundPosition: `${posLupa.x}% ${posLupa.y}%`,
                      filter: `brightness(${brilho}%) contrast(${contraste}%)`
                    }}
                  />
                )}
              </div>

              {/* Espécime de Referência FDC (Mesa Lado a Lado) */}
              {modoComparacao && (
                <div
                  className="relative aspect-square overflow-hidden rounded-xl border"
                  style={{ backgroundColor: 'var(--bg-velvet)', borderColor: 'var(--border-gold)' }}
                >
                  <span className="absolute left-3 top-3 z-10 rounded bg-black/70 px-2 py-1 text-[11px] font-semibold text-amber-300">
                    Referência FDC • {referencia.valor_facial}
                  </span>
                  <img
                    src={referencia.imagem_fdc_anverso_url}
                    alt={referencia.valor_facial}
                    className="h-full w-full object-contain transition-transform duration-150"
                    style={{ transform: `scale(${zoomSync})` }}
                  />
                </div>
              )}
            </div>

            {/* Controles da Lupa e Zoom Sincronizado */}
            <div className="flex flex-wrap items-center gap-4 rounded-lg border px-4 py-2.5 text-xs" style={{ borderColor: 'var(--border-gold)' }}>
              <label className="flex items-center gap-2">
                <Sun className="h-3.5 w-3.5 text-amber-400" /> Brilho
                <input type="range" min={70} max={150} value={brilho} onChange={(e) => setBrilho(Number(e.target.value))} />
              </label>
              <label className="flex items-center gap-2">
                <Contrast className="h-3.5 w-3.5 text-amber-400" /> Contraste
                <input type="range" min={80} max={160} value={contraste} onChange={(e) => setContraste(Number(e.target.value))} />
              </label>
              {modoComparacao && (
                <label className="flex items-center gap-2">
                  Zoom Sync ({zoomSync.toFixed(1)}x)
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.2}
                    value={zoomSync}
                    onChange={(e) => setZoomSync(Number(e.target.value))}
                  />
                </label>
              )}
            </div>
          </div>

          {/* Ficha Técnica do Pino + Termômetro */}
          <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
            <div className="space-y-4">
              {anuncio.oportunidade_ia && (
                <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3.5">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-amber-400">
                    <Sparkles className="h-4 w-4" /> Oportunidade Detectada pela IA
                  </div>
                  <p className="mt-1 text-sm">{anuncio.motivo_oportunidade}</p>
                </div>
              )}

              {itemSelecionado && (
                <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border-gold)' }}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase text-amber-400">
                      Ficha do Pino #{itemSelecionado.ordem_pino}
                    </span>
                    <span className="font-mono-tabular text-xs text-zinc-400">
                      Confiança IA: {Math.round(itemSelecionado.confianca_ia * 100)}%
                    </span>
                  </div>
                  <h3 className="mt-1 text-lg font-bold">
                    {itemSelecionado.valor_facial ?? 'Peça'} • {itemSelecionado.ano ?? 's/d'}
                  </h3>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="opacity-65">Plano Monetário</dt>
                      <dd className="font-semibold">{itemSelecionado.plano_monetario ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="opacity-65">Conservação</dt>
                      <dd className="font-mono-tabular font-semibold">{itemSelecionado.conservacao_estimada}</dd>
                    </div>
                    <div>
                      <dt className="opacity-65">Material</dt>
                      <dd className="font-semibold">{itemSelecionado.material_estimado ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="opacity-65">Monarca / Período</dt>
                      <dd className="font-semibold">{itemSelecionado.periodo_monarca ?? '—'}</dd>
                    </div>
                  </dl>
                  {itemSelecionado.possivel_variante && (
                    <div className="mt-3 rounded-lg bg-amber-500/15 p-2.5 text-xs text-amber-300">
                      <strong>⚠️ Variante detectada:</strong> {itemSelecionado.descricao_variante}
                    </div>
                  )}
                </div>
              )}

              {/* Termômetro de Mercado */}
              {anuncio.termometro && (
                <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border-gold)' }}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold uppercase text-amber-400">Termômetro de Mercado</span>
                    <span className="opacity-70">{anuncio.termometro.amostras} negociações</span>
                  </div>
                  <div className="font-mono-tabular mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded bg-black/20 p-2">
                      <div className="opacity-65">Mínimo</div>
                      <div className="font-bold text-emerald-400">{formatarBRL(anuncio.termometro.min_centavos)}</div>
                    </div>
                    <div className="rounded bg-black/20 p-2">
                      <div className="opacity-65">Médio</div>
                      <div className="font-bold text-amber-300">{formatarBRL(anuncio.termometro.medio_centavos)}</div>
                    </div>
                    <div className="rounded bg-black/20 p-2">
                      <div className="opacity-65">Máximo</div>
                      <div className="font-bold">{formatarBRL(anuncio.termometro.max_centavos)}</div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t pt-4" style={{ borderColor: 'var(--border-gold)' }}>
              <div>
                <div className="text-xs opacity-70">Valor do Anúncio</div>
                <div className="font-mono-tabular text-2xl font-bold text-amber-400">
                  {formatarBRL(anuncio.preco_total_centavos)}
                </div>
              </div>
              <a
                href={waLink}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2 rounded-lg bg-[#15803D] px-5 py-3 text-sm font-bold text-white transition hover:bg-emerald-700"
              >
                <MessageCircle className="h-4 w-4" /> Falar no WhatsApp
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
