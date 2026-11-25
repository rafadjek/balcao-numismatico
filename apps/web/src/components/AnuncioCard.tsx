'use client';

import React from 'react';
import { AnuncioCompleto, formatarBRL, gerarLinkWhatsApp } from '@balcao/shared';
import { Eye, Heart, Share2, MessageCircle, Sparkles, Handshake, ShieldCheck } from 'lucide-react';

interface AnuncioCardProps {
  anuncio: AnuncioCompleto;
  indice: number;
  faltaNoAlbum: boolean;
  onInspecionar: (anuncio: AnuncioCompleto) => void;
  onToggleAlbum: (anuncioId: string) => void;
}

export function AnuncioCard({
  anuncio,
  indice,
  faltaNoAlbum,
  onInspecionar,
  onToggleAlbum
}: AnuncioCardProps) {
  const itemPrincipal = anuncio.itens[0];
  const waLink = gerarLinkWhatsApp(anuncio.vendedor.telefone_e164, anuncio.codigo_num, anuncio.titulo);
  const parcela12x = anuncio.preco_total_centavos ? Math.round((anuncio.preco_total_centavos * 1.12) / 12) : null;

  return (
    <article
      className="group relative flex flex-col overflow-hidden rounded-xl border transition hover:border-amber-400/80 sm:flex-row"
      style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-gold)' }}
    >
      {/* Imagem no Veludo + Medalha Numerada */}
      <button
        onClick={() => onInspecionar(anuncio)}
        className="relative flex aspect-square w-full shrink-0 items-center justify-center overflow-hidden p-3 sm:w-48"
        style={{ backgroundColor: 'var(--bg-velvet)' }}
        title="Clique para abrir Lupa 4x e Mesa de Inspeção"
      >
        <span className="font-mono-tabular absolute left-2.5 top-2.5 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-amber-300 bg-gradient-to-b from-amber-300 to-amber-600 text-sm font-black text-black shadow-lg">
          {indice}
        </span>
        <img
          src={anuncio.imagem_principal_url}
          alt={anuncio.titulo}
          className="h-full w-full object-contain transition duration-300 group-hover:scale-105"
        />
        <span className="font-mono-tabular absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
          {anuncio.codigo_num}
        </span>
      </button>

      {/* Conteúdo */}
      <div className="flex flex-1 flex-col justify-between p-4">
        <div className="space-y-1.5">
          {/* Badges */}
          <div className="flex flex-wrap items-center gap-1.5">
            {anuncio.oportunidade_ia && (
              <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-amber-500 to-amber-300 px-2.5 py-0.5 text-[11px] font-bold text-black">
                <Sparkles className="h-3 w-3" /> Tesouro IA:{' '}
                {anuncio.tipo_oportunidade === 'abaixo_mercado' ? 'Abaixo do Mercado' : 'Possível Sobredata'}
              </span>
            )}
            {anuncio.categoria_oferta === 'lote_revenda' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/60 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                <Handshake className="h-3 w-3" /> Lote para Revenda
              </span>
            )}
            {faltaNoAlbum && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                ✨ Falta na sua coleção
              </span>
            )}
          </div>

          <h3
            onClick={() => onInspecionar(anuncio)}
            className="cursor-pointer text-base font-bold leading-snug hover:text-amber-400"
          >
            {anuncio.titulo}
          </h3>

          <div className="flex flex-wrap items-center gap-2 text-xs opacity-75">
            <span>
              {itemPrincipal?.material_estimado ?? 'Metal'} • {itemPrincipal?.conservacao_estimada ?? 'MBC'}
            </span>
            <span>•</span>
            <span className="inline-flex items-center gap-1 text-amber-400">
              <ShieldCheck className="h-3.5 w-3.5" /> {anuncio.vendedor.selo_reputacao.replace('_', ' ')}
            </span>
          </div>

          {/* Calculadora de Margem do Revendedor */}
          {anuncio.categoria_oferta === 'lote_revenda' && anuncio.custo_medio_unitario_centavos && (
            <div className="font-mono-tabular mt-1.5 grid grid-cols-3 gap-1.5 rounded-lg border border-amber-500/30 bg-black/25 p-2 text-[11px]">
              <div>
                <span className="block opacity-65">Qtd</span>
                <strong>{anuncio.qtd_itens_detectados} pçs</strong>
              </div>
              <div>
                <span className="block opacity-65">Custo Unit.</span>
                <strong className="text-amber-300">{formatarBRL(anuncio.custo_medio_unitario_centavos)}</strong>
              </div>
              <div>
                <span className="block opacity-65">Potencial</span>
                <strong className="text-emerald-400">
                  {formatarBRL(anuncio.potencial_revenda_centavos ?? Math.round((anuncio.preco_total_centavos ?? 0) * 1.45))}
                </strong>
              </div>
            </div>
          )}
        </div>

        {/* Preço e Ações */}
        <div className="mt-3 flex flex-wrap items-end justify-between gap-2 pt-2">
          <div>
            <div className="font-mono-tabular text-xl font-extrabold text-amber-400">
              {formatarBRL(anuncio.preco_total_centavos)}
            </div>
            {parcela12x && (
              <div className="font-mono-tabular text-[11px] opacity-70">ou 12x de {formatarBRL(parcela12x)}</div>
            )}
            <div className="mt-1.5 flex items-center gap-3 text-[11px] opacity-70">
              <span className="flex items-center gap-1">
                <Eye className="h-3 w-3" /> {anuncio.visualizacoes}
              </span>
              <button onClick={() => onToggleAlbum(anuncio.id)} className="flex items-center gap-1 hover:text-amber-400">
                <Heart className={`h-3 w-3 ${faltaNoAlbum ? 'fill-amber-400 text-amber-400' : ''}`} /> {anuncio.curtidas}
              </button>
              <button onClick={() => onInspecionar(anuncio)} className="flex items-center gap-1 hover:text-amber-400">
                <Share2 className="h-3 w-3" /> Inspecionar
              </button>
            </div>
          </div>

          <a
            href={waLink}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-lg bg-[#15803D] px-3.5 py-2 text-xs font-bold text-white shadow transition hover:bg-emerald-700"
          >
            <MessageCircle className="h-3.5 w-3.5" /> Falar no WhatsApp
          </a>
        </div>
      </div>
    </article>
  );
}
