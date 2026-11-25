import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const jetbrains = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains' });

export const metadata: Metadata = {
  title: 'Balcão Numismático Omnichannel | Colecione • Invista • Preserve',
  description: 'Balcão Inteligente de Moedas e Cédulas com IA Multimodal, Radar de Garimpo e Lotes para Revenda.'
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${inter.variable} ${jetbrains.variable}`}>
      <body className="min-h-screen antialiased transition-colors duration-200">{children}</body>
    </html>
  );
}
