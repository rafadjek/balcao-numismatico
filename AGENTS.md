# Balcão Numismático Omnichannel — AGENTS.md

Projeto em `D:\Projetos Claude\numismatica\balcao-omnichannel`.

## O que é
Ecossistema omnichannel de compra, venda e revenda de numismática (moedas e cédulas) com núcleo único (PostgreSQL + IA Multimodal Gemini Flash + Processamento de Imagem) conectado a WhatsApp, PWA Next.js e Espelho no Facebook.

## Como rodar
1. Copie `.env.example` para `.env` e preencha as credenciais (opcional para modo demo/offline).
2. Instale dependências na raiz: `npm install`
3. Testes da API/Core: `npm test`
4. Backend API + Workers: `npm run dev:api`
5. Frontend PWA: `npm run dev:web`

## Regras do Projeto
- Tudo em português (pt-BR).
- Manter contratos compartilhados em `packages/shared`.
- Nunca commitar `.env` ou chaves reais.
