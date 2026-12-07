# Spec: marketplace aberto de numismática ("Balcão", nome de trabalho)

Versão 1, 01/12/2026. Autor: Product Manager. Aprovado pelo CEO (Rafael). Arquiteto: decide hospedagem, autenticação, fila e demais escolhas técnicas, respeitando o que está aqui.
Convenções: **R** = regra de domínio; **hipótese** = sem fonte, a confirmar; **a validar (jurídico)** = não inventei lei, precisa de revisão de profissional; Teste **L** = roda local com simuladores; **L+C** = precisa também de credenciais reais (smoke).

## 1. Objetivo

Site onde qualquer pessoa cadastrada anuncia e procura moedas, cédulas, selos e afins, com moderação, denúncia e bloqueio. Produto independente: não cita nem integra a loja do Rafael (MundoMoedas/Shopee) e não reutiliza a marca dela. A plataforma só aproxima as partes: não recebe pagamento, não entrega, não garante a negociação e não atesta autenticidade. Canais extras (IA por foto, WhatsApp, Facebook, alertas, catálogo) são opcionais e isolados: o site funciona sem eles.

Custo: só serviços gratuitos, sem cobrança automática de excedente. Cota acabou = recurso degrada com aviso, nunca gera conta. Avisos de custo: (1) domínio próprio é pago por ano, então usar subdomínio gratuito até o Rafael decidir; (2) Oracle Always Free: exigência de cartão **não sei** (não confirmado); (3) cotas atuais do Gemini **não sei**.

## 2. Perfis e permissões

| Perfil | Pode | Não pode |
|---|---|---|
| Visitante (anônimo) | Navegar, buscar, ver anúncios ativos e perfis públicos, ler regras | Ver contato, favoritar, denunciar, anunciar |
| Usuário (conta única, é comprador e vendedor) | Favoritar, registrar interesse, revelar contato (com limite), denunciar, bloquear, criar alertas, anunciar (editar/pausar/vender/remover só o que é seu), avaliar após negociação confirmada, exportar e excluir a própria conta | Ver dados de outro usuário, aprovar anúncio |
| Moderador | Fila de moderação, aprovar/recusar/remover, tratar denúncias, suspender conta, revisar contestação (não a própria decisão, salvo a regra de moderador único da seção 7) | Mudar papéis, ligar/desligar canais, ver e-mail/telefone sem motivo registrado |
| Admin | Tudo do moderador, conceder/remover papéis, ligar/desligar canais, ver saúde e cotas | Editar ou apagar a auditoria |
| Robô (serviço) | Agir só pela conta vinculada ao remetente; criar rascunho/captação | Publicar anúncio sozinho, enviar mensagem fria |

R: papel de moderador/admin vive em tabela do servidor, concedido só por admin (o primeiro admin é criado por script do Rafael). Nunca vem de token, cookie ou corpo de requisição do cliente.
Conta: ativa, suspensa (temporária), banida, em carência de exclusão, excluída. Confiança: **nova** (padrão) ou **confiável** (ver 6.4).

## 3. Marcos (ordem de entrega; o escopo completo permanece)

| Marco | Entrega | Funciona sozinho porque |
|---|---|---|
| M1 | Marketplace seguro: cadastro, site, anúncio manual, moderação, denúncia, contestação, bloqueio, interesse, avaliações, LGPD, backup, painel de saúde, layout novo | Não depende de nenhum canal externo |
| M2 | IA por foto (anúncio e busca) | Sem IA o formulário manual continua igual |
| M3 | WhatsApp (privado e grupo) e alertas (Radar) | Alertas também funcionam no site; robô desligável |
| M4 | Facebook (página do projeto), catálogo do dia, referência de preços da casa | Publicação é pós-aprovação e assíncrona |

Local com simuladores (todos os marcos): banco Postgres local, caixa de e-mail falsa, armazenamento em disco, Gemini falso (sucesso, JSON inválido, timeout, 429, campos proibidos), Evolution falso (webhooks assinados, QR, desconexão, banimento), Graph API falsa (sucesso, token expirado, limite, página errada), relógio simulado.
Exige credenciais reais (smoke no fim de cada marco, listado em 12): Supabase real, VM Oracle, chip + Evolution, chave Gemini, página/app Meta.

## 4. Fluxos

**F1 Visitante.** Abre o site (celular primeiro) com busca visível e anúncios logo abaixo; filtros ficam recolhidos. Busca por texto, tipo, país/período, material, conservação, UF, faixa de preço. Abre o detalhe; para falar com o vendedor é levado ao cadastro/login.

**F2 Cadastro e conta.** E-mail (método de login a critério do arquiteto, sem custo), nome de exibição, UF, aceite de Termos/Privacidade com versão e data, declaração de maioridade (hipótese; idade mínima a validar (jurídico)). Telefone é opcional e só pedido ao ativar contato por WhatsApp ou robô. Tela "Privacidade": consentimentos, exportar dados, excluir conta.

**F3 Vendedor.** Novo anúncio (rascunho) pelo celular: tipo, fotos (câmera), campos da peça (R1), preço (ou "a combinar"), declarações (não é item proibido; é ou não réplica). Salva rascunho, envia para análise (pendente). Acompanha estado, motivo de recusa, contesta. Edita, pausa, marca vendido (indicando o comprador entre os interessados, opcional), remove.

**F4 Comprador.** Favorita (privado), registra interesse ("Tenho interesse"), revela contato (login + limite + registro), conversa fora da plataforma, e se a negociação for confirmada pelas duas partes, avalia. Pode denunciar e bloquear.

**F5 Moderador.** Fila de pendentes do mais antigo para o mais novo; vê fotos, campos, histórico da conta, marcações de IA/canal de origem, checklist de proibidos; aprova ou recusa com motivo. Fila de denúncias e de contestações. Suspende conta com motivo e prazo. Toda ação gera auditoria.

**F6 Denúncia e contestação.** Usuário logado denuncia anúncio, perfil ou avaliação (motivo da lista + texto curto). O denunciado não vê quem denunciou. Decidida a ação, o afetado pode contestar uma vez por decisão; outro moderador revisa (exceção: moderador único, seção 7).

**F7 IA por foto (M2).** Consentimento (uma vez, revogável) → envia só a foto recodificada → recebe sugestões marcadas → vendedor confere e edita todos os campos → marca "Conferi" → segue o fluxo F3. Sem IA/cota/consentimento: preenchimento manual.

**F8 WhatsApp privado (M3).** O usuário escreve primeiro ao robô. Vincula a conta com código gerado no site. Pode: buscar (resposta traz link do anúncio no site, nunca o telefone), criar rascunho de anúncio com fotos (vai à moderação, nunca direto ao ar), consultar "meus anúncios", "vendido #NUM-xxxx", criar alertas (com SIM), sair (SAIR). Menu sempre com botões e a lista numerada equivalente.

**F9 WhatsApp grupo (M3).** Admin de um grupo autoriza o robô (registro de quem autorizou, quando, texto). Só mensagem com gatilho explícito do autor (menciona o robô ou usa #balcao) vira **captação**; o resto é descartado sem guardar. O robô responde no máximo uma vez no grupo pedindo que o autor confirme no privado (iniciado por ele). Com o consentimento do autor (texto, versão, data) nasce rascunho que vai à moderação. Nunca vai ao ar sozinho.

**F10 Alertas (M3).** No site: criar alerta por filtros (peça, ano, valor máximo), entrega no sino do site; WhatsApp só com opt-in. No WhatsApp: pedir alerta → robô explica frequência e como sair → usuário responde SIM → alerta ativo. Cada alerta termina com "Para parar, responda SAIR".

**F11 Facebook (M4).** Anúncio ativo + consentimento do vendedor → fila → post na página do projeto. Vendido/pausado/removido/conta suspensa/consentimento revogado → post retirado.

**F12 Exclusão e exportação.** Exportar: arquivo privado, link de 24 h. Excluir: reautenticação, carência de 7 dias cancelável (hipótese), depois remoção (ver 9).

**F13 Admin.** Painel de saúde: canais (estado, última checagem, último erro sem segredo, fila), cotas (banco, arquivos, tráfego se disponível, IA), último backup. Liga/desliga canal com auditoria. WhatsApp: QR só aqui.

## 5. Modelo de dados conceitual

Conta (id, e-mail, nome de exibição, UF, cidade opcional, confiança, estado, criada em) · Papel (conta, papel, concedido por, quando) · Contato (conta, telefone cifrado, hash para bloqueio; tabela separada, nunca em listagem) · Consentimento (conta, tipo, versão do texto, ação aceitou/revogou, data) · Anuncio (id, código #NUM, dono, estado, tipo, categoria peça avulsa/lote de coleção/lote, título, descrição, preço em centavos ou nulo, quantidade, réplica sim/não, origem do canal, campos de domínio, versão, datas) · Item (peça dentro do lote: campos de domínio, caixa de marcação) · Foto (anúncio, ordem, papel anverso/reverso/detalhe, arquivo recodificado, pHash, texto alternativo) · AnuncioHistorico (versões e mudanças de preço) · Favorito · Interesse · Negociacao (anúncio, vendedor, comprador, confirmações das duas partes) · Avaliacao (negociação, avaliador, nota, comentário, estado) · Denuncia · Decisao (moderação) · Contestacao · Sancao (suspensão/ban, motivo, prazo) · Bloqueio · RevelacaoContato (quem, anúncio, quando) · Alerta (conta, filtros, canal, ativo) · OptIn (conta, canal, texto, versão, data, saída) · EntregaAlerta · CanalConfig (canal, ligado, estado, última checagem, último erro) · Job/Outbox (fila de tarefas por canal, tentativas) · WebhookRecebido (id da mensagem, para barrar repetição) · VinculoWhatsapp (conta, número cifrado) · GrupoAutorizado · Captacao · PostFacebook · CatalogoDia · AmostraPreco (derivada de negociações confirmadas) · Auditoria (somente acréscimo) · Exportacao · PedidoExclusao · TipoDePecaReferencia (lista para sugestão de campos; **sem** importar texto/imagens de catálogos de terceiros: direitos a validar (jurídico)).

Aproveitamento do MVP (para o arquiteto): manter FSM do WhatsApp (adaptada), schemas Zod, `#NUM-xxxx`, FTS em português, pHash, recortes com sharp, dedupe. Trocar: `vendedores` por Conta (telefone sai da tabela pública); `radar_alertas` e `avaliacoes_p2p` passam a apontar para conta, não telefone; enum de estados novo (seção 7); remover `oportunidade_ia`, `tipo_oportunidade`, `motivo_oportunidade`, `selo_reputacao` gerado, `visualizacoes`, `curtidas`, `potencial_revenda`, `termometro` sem amostra, `grupo => ativo`. Descartar: `ANUNCIOS_SEED` em produção, `/api/radar` aberto, CORS aberto, rótulos "OURO_VERIFICADO".

## 6. Regras de domínio

**6.1 Peça (fonte: REFERENCIA, "Modelo de dados polimórfico" e "Catálogo, conservação e venda", que é plano do Rafael sem fonte lida).**
- R1 Campos por tipo. Moeda: país, período (Brasil Colônia, Império, República, Plano Real, Mundial), denominação, ano, material/metal, peso em g (2 casas), diâmetro e espessura em mm, borda, tiragem se souber, anomalias (lista da REFERENCIA: reverso invertido, boné, cunho quebrado, data vazada, batida dupla, meia-lua, núcleo deslocado, mula). Cédula: estampa, série, número de série, assinaturas, substrato (papel/polímero). Selo: código de catálogo (RHM, Scott, Yvert, Stanley Gibbons, Michel), goma (MNH, MH, MNG, usado), centragem, denteação, defeitos (afinamento, manchas). Todo valor é **informado pelo vendedor** e assim rotulado.
- R2 Conservação: FDC/UNC, SOB/AU, MBC/VF, BC/F, R/UTG (REFERENCIA, "Escala de conservação"). **Hipótese:** a REFERENCIA também traz escala 0 a 10 marcada "sem fonte" e pede confirmar com catálogos; adotar a das siglas até o Rafael confirmar. Certificadora (NGC, PCGS, PMG) e número do certificado: campo livre "informado pelo vendedor", sem verificação.
- R3 Catálogos citados (Bentes, Amato, Krause/KM, Pick, Numista, RHM) são só campo de texto de referência opcional.
- R4 Fotos: mínimo anverso e reverso para moeda, cédula e selo, sem reflexo (REFERENCIA, galeria obrigatória, adaptada da Shopee: **hipótese** de que vale aqui). Máximo 8 por anúncio (hipótese).
- R5 Título sugerido: Tipo + País + Valor/Tema + Ano/Período + Material/Conservação, até 120 caracteres (REFERENCIA, adaptado).
- R6 Dicas de guarda e envio (nunca PVC; Mylar/PET, PP, PE, acrílico, cartão pH neutro, glassine; embalagem anti-dobra) aparecem como ajuda no formulário, não como regra.
- R7 Lote: preço por peça = preço total ÷ quantidade, cálculo simples e rotulado. Sem "margem", "potencial de lucro" ou "revenda calculada".
- R8 Preço: em reais, centavos inteiros, ou "a combinar". Sem parcelamento, sem frete calculado (envio é combinado entre as partes).
- R9 Raridade, valor de mercado, "termômetro", "oportunidade" e "garimpo": **fora** até haver amostra real (ver 6.6). Nenhum texto diz "autêntico", "verificado", "original garantido".

**6.2 Itens proibidos e réplicas (lista inicial; regras legais a validar (jurídico)).** Cédula/moeda falsificada apresentada como genuína; réplica ou reprodução sem a marca "Réplica" no anúncio e na foto (declaração obrigatória, rótulo visível no card); bens culturais ou arqueológicos de origem duvidosa (campo opcional "origem/procedência"; moderador recusa se houver indício); peça roubada ou sob disputa; itens fora do tema (armas, drogas etc.); anúncio que induza a pagamento fora/adiantado para terceiros; dados pessoais no texto. Legislação específica (circulação de numerário, bens culturais, exportação, ouro/prata, menores) **não foi pesquisada**: a validar (jurídico) antes de publicar os Termos.

**6.3 Reputação com dados reais.** Perfil mostra: membro desde, número de negociações confirmadas pelas duas partes, nota média **somente** com 3 ou mais avaliações (hipótese; abaixo disso mostra "N avaliações"), UF. Nada de selos ouro/prata/bronze/"verificado". "Telefone confirmado" só existiria com processo real de confirmação (fora do M1).

**6.4 Contas confiáveis (hipótese).** Vira confiável: conta com 30 dias ou mais, e-mail confirmado, 10 ou mais anúncios aprovados e nenhum recusado por motivo grave, 3 ou mais negociações confirmadas pelas duas partes, 0 denúncias procedentes. Anúncio de conta confiável publica direto e entra em revisão por amostragem (hipótese: 1 em 5) e por denúncia. Volta a "nova" após 1 denúncia procedente. **Nunca** pós-moderação: anúncio vindo de grupo do WhatsApp, anúncio de réplica, lote para revenda de conta com menos de 90 dias. Até o Rafael aprovar a regra, **todo anúncio de qualquer conta passa pela moderação antes de ir ao ar** (o M1 entrega a regra de confiança desligada por padrão).

**6.5 Avaliação.** Só participantes de negociação confirmada: o vendedor marca "vendido" apontando um usuário que registrou interesse; o comprador confirma "Sim, comprei". Uma avaliação por negociação e por parte; nota 1 a 5, comentário até 300 caracteres; denunciável e moderável. **Hipótese:** só o comprador avalia o vendedor (avaliar comprador fica para depois).

**6.6 Referência de preços (M4).** Só com amostra real: negociações confirmadas pelas duas partes do mesmo tipo, denominação, ano e conservação. Mínimo **5** amostras (hipótese); mostra "n amostras", período e faixa mínimo a máximo, rotulada "referência desta plataforma, não é avaliação". Abaixo do mínimo: "Sem amostras suficientes (x de 5)". Nunca "preço justo" nem "abaixo do mercado". Preço de negociação é o declarado pelo vendedor ao marcar vendido (hipótese) e pode ser contestado.

**6.7 Anúncio parado (hipótese).** Após 60 dias ativo sem confirmação do vendedor ("ainda está à venda?"), o anúncio pausa sozinho.

**6.8 Contato.** Telefone do vendedor existe só em tabela separada, cifrado. O botão "Ver contato" exige login, limite de 20 revelações por dia por conta (hipótese) e grava RevelacaoContato. Telefone e e-mail digitados em título/descrição são barrados ou mascarados, para não driblar o registro. Nenhuma rota recebe telefone como parâmetro de busca.

## 7. Máquina de estados do anúncio

Estados: `rascunho`, `pendente`, `ativo`, `recusado`, `pausado`, `vendido`, `removido`.

| De | Para | Quem/Quando | Condição |
|---|---|---|---|
| (novo) | rascunho | Dono; IA; robô (após consentimento) | Conta ativa |
| rascunho | pendente | Dono envia | Validação completa: campos, fotos mínimas, declarações |
| rascunho | removido | Dono descarta | Apaga de fato se nunca houve decisão, denúncia ou contestação. Se houve, fica `removido`, invisível ao público, e só o registro necessário é mantido (seção 9) |
| pendente | ativo | Moderador (diferente do dono) | Checklist ok |
| pendente | recusado | Moderador | Motivo obrigatório (lista) + nota |
| pendente | rascunho | Dono retira para editar | - |
| recusado | rascunho | Dono edita | Mantém histórico e motivo |
| recusado | ativo | Moderador diferente do que recusou | Contestação procedente |
| ativo | pausado | Dono; moderador; sistema (3 denúncias de contas distintas, 60 dias parado, conta suspensa) | Motivo registrado |
| pausado | ativo | Dono (pausa dele, sem edição sensível desde a aprovação); moderador (qualquer pausa) | Pausa por denúncia/suspensão só moderador |
| ativo ou pausado | pendente | Sistema, por edição sensível | Ver abaixo |
| ativo ou pausado | vendido | Dono | Opcional indicar comprador. De `pausado`, só se **nenhuma** pausa aberta for de denúncia, moderador, suspensão ou exclusão (senão 409) |
| vendido | estado anterior à venda (ativo ou pausado) | Dono, até 7 dias (hipótese) | Comprador não confirmou. O motivo e a origem da pausa são preservados: anúncio pausado por denúncia, moderador ou suspensão volta **pausado**, e só moderador o reativa. Conta suspensa ou em carência de exclusão não desfaz venda |
| qualquer, menos removido | removido | Dono; moderador (motivo); exclusão da conta | Terminal, exceto remoção por moderação contestada (linha abaixo) |
| removido (por moderação) | ativo | Moderador diferente | Contestação procedente |

Edição de anúncio aprovado: **sensível** = fotos, título, descrição, tipo/categoria, campos de domínio, réplica, quantidade → volta a `pendente` e sai do ar até nova aprovação (evita trocar a peça depois de aprovada). **Não sensível** = preço, "a combinar", pausa → continua ativo; cada mudança de preço fica no histórico visível ao moderador. Conta confiável (se regra ligada): edição sensível continua ao ar e entra na revisão por amostragem.
**Moderador único:** quando a tabela exige "moderador diferente" e não há outro moderador ou admin ativo apto, quem decidiu pode revisar a contestação somente após 24 h (hipótese), com nova justificativa obrigatória, marca "revisão sem segundo moderador" na auditoria e aviso ao dono. Havendo outro apto, a regra normal vale. Ninguém, em nenhum caso, aprova ou revisa anúncio, denúncia ou sanção **próprios**: aguardam outro moderador, e o painel avisa.
**Vendido não contorna a moderação:** se um anúncio vendido receber pausa de denúncia, moderador, suspensão ou exclusão, o link público passa a dar 404 enquanto ela existir.
**Limite e contestação:** o limite de 30 anúncios (A19) não impede restaurar um anúncio por contestação procedente; novos envios continuam bloqueados até haver vaga.
**Carência de exclusão da conta:** ao pedir a exclusão, os anúncios ativos são pausados com origem "exclusão", o contato deixa de ser revelado e nada novo é publicado. Cancelar restaura só o que essa pausa mudou, nunca pausas de outra origem. No fim da carência, tudo vira `removido`, sem volta.
Transição fora da tabela: erro 409, nada muda. Somente `ativo` aparece em listas; `vendido` abre por link com faixa "Vendida" e sai da lista; os demais estados dão 404 a quem não é dono ou moderador.

## 8. Canais: falhas e limites

Regra geral: cada canal tem **liga/desliga** (admin, auditado), **estado visível** (ok, degradado, fora do ar, desligado, aguardando credencial), última checagem e último erro sem segredo. Publicar anúncio, buscar, cadastrar e moderar nunca esperam um canal: o que é de canal vai para fila (outbox) com até 3 tentativas e espera crescente; após 5 falhas seguidas o canal vira "degradado" e a fila pausa.

| Canal | Falha provável | Comportamento | Limites (valores iniciais, hipótese) |
|---|---|---|---|
| E-mail transacional (gratuito) | Cota diária | Cadastro mostra "tente mais tarde"; não cria conta ativa sem confirmação | Cota do serviço; fila |
| IA (Gemini) | Cota, timeout, JSON inválido, sem chave | Aviso e formulário manual | 10 usos/dia/conta; limite global configurável; chave de projeto **sem faturamento** (confirmar) |
| WhatsApp (Evolution/Baileys, não oficial) | Desconexão, banimento do chip, QR expirado | Fila pausa; admin vê; site segue | ≤ 60 msgs/h, ≤ 250/dia, espaço aleatório de 4 a 8 s; ≤ 5 alertas/dia/usuário; 30 msgs/min inbound/remetente |
| Facebook (Graph) | Token expirado, permissão revogada, limite, revisão da Meta (não confirmado) | "Degradado"; fila retém 48 h, depois descarta com aviso | 1 post por anúncio |
| Catálogo do dia | Falha na geração | Mantém o anterior e avisa o admin | 1 por dia |
| Banco/arquivos (Supabase Free: 500 MB, 1 GB, 5 GB + 5 GB cache; pausa após 1 semana sem uso; sem backup automático) | Cota, pausa | 80% = aviso no admin; 95% = bloqueia novos uploads/anúncios com mensagem, leitura continua; tarefa diária evita pausa; **nenhum upgrade automático** | Foto recodificada ≤ 1600 px WebP (≈ 200 KB, hipótese); 8 fotos por anúncio |
| Hospedagem Oracle A1 (2 OCPU/12 GB) | Falta de vaga, retomada por ociosidade (CPU, rede e memória abaixo de 20% por 7 dias) | Arquiteto decide; site estático de manutenção como reserva | - |

WhatsApp, riscos já avisados ao Rafael: protocolo não oficial, chip pode ser banido. Mitigar: chip exclusivo, nada de mensagem fria, opt-in, espaçamento e teto de envio.

## 9. LGPD e segurança (resumo; detalhes viram critérios)

- Coletar o mínimo: e-mail, nome de exibição, UF; telefone e cidade opcionais. Sem dado sensível. Sem rastreadores de terceiros.
- Consentimentos separados e com versão: termos, privacidade, IA por foto (avisa que o Google pode usar e revisar o conteúdo nas cotas gratuitas; texto exato a validar (jurídico)), alertas por WhatsApp, divulgação no Facebook, autoria em grupo.
- Retenção inicial (hipótese; prazos legais a validar (jurídico)): conta ativa = enquanto existir; após exclusão, dados pessoais somem em até 30 dias (backups expiram em até 30 dias); anúncio removido = 90 dias e depois apagado, salvo denúncia/disputa aberta (na exclusão da conta, textos, versões e fotos são apagados na execução final, sem esperar os 90 dias; em caso aberto, fica só o mínimo necessário, com acesso restrito); denúncias, decisões e auditoria = 12 meses após o encerramento, com identificadores pseudonimizados se a conta foi excluída; registros de revelação de contato = 6 meses; captação de grupo sem confirmação = 7 dias; exportação = 24 h; logs de aplicação = 30 dias sem telefone/e-mail completos; marca "não contatar" (hash) enquanto necessária para não reenviar a quem saiu; ids de webhook = 7 dias.
- Segurança: privilégio mínimo; validação de entrada por schema; saída escapada; upload conferido por conteúdo, recodificado, sem EXIF; limites por conta e por IP; proteção contra spam (CAPTCHA gratuito é **hipótese**; WCAG 2.2 3.3.8 proíbe teste cognitivo na autenticação, então só desafio invisível); cookies HttpOnly/Secure/SameSite; CORS fechado (mesma origem, nenhuma outra liberada); cabeçalhos de segurança; segredos só em ambiente; repositório é público: nunca dado pessoal nem segredo nele nem em artefato de CI.
- Backup (Supabase Free não tem): dump diário criptografado, destino privado, fora do PC do Rafael, nunca artefato público, teste de restauração, retenção 30 dias.

## 10. Critérios de aceite

Cada item termina com marco e tipo de teste. Total e contagem por marco na seção 14.

### M1: marketplace seguro

- **A01** (M1) Cadastro só conclui com aceite de Termos e Privacidade (versão e data gravadas) e declaração de maioridade; sem isso não cria conta. Teste: L
- **A02** (M1) Anúncio só é criado por conta com e-mail confirmado; erro de login não revela se o e-mail existe. Teste: L
- **A03** (M1) Mais de 5 cadastros/hora por IP retornam 429 com Retry-After. No login, depois de 10 falhas em 15 min da mesma conta no mesmo IP, 30 da mesma conta somando todos os IPs ou 50 do mesmo IP somando todas as contas, novas tentativas retornam 429 com Retry-After. Tentativas em andamento ocupam vaga; login correto e indisponibilidade do serviço de autenticação não contam como falha; concluir a recuperação da senha zera as falhas da conta e da combinação conta+IP atual, nunca as do IP. Valores configuráveis. Teste: L
- **A04** (M1) Visitante vê lista, busca e detalhe de anúncios ativos sem login. Rascunho, pendente, recusado, pausado e removido dão 404 para quem não é dono/moderador; vendido abre com faixa "Vendida" e não está na lista, mas dá 404 se tiver pausa aberta de denúncia, moderador, suspensão ou exclusão. Teste: L
- **A05** (M1) Telefone nunca aparece: nenhuma ocorrência de número, `wa.me` ou campo telefone no HTML, JSON, sitemap ou metadados de lista, detalhe e perfil, para anônimo e para logado que ainda não revelou o contato. Teste: L
- **A06** (M1) "Ver contato" exige login, respeita o limite de 20/dia/conta (o 21º recebe 429 com mensagem clara) e grava quem, qual anúncio e quando. Teste: L
- **A07** (M1) Busca em português ignora acento e caixa ("reis" acha "Réis"), com filtros tipo, país/período, material, conservação, UF e preço, paginada; p95 abaixo de 1 s com 5 mil anúncios (hipótese de meta). Teste: L
- **A08** (M1) Em 360, 390 e 768 px: sem rolagem horizontal, campo de busca inteiro e visível, anúncios aparecem **antes** dos filtros (filtros recolhidos), legendas cortam em 2 linhas sem vazar. Verificado por captura de tela. Teste: L
- **A09** (M1) Dados de demonstração não vão a produção: build de produção não contém `ANUNCIOS_SEED` nem imagens de exemplo (varredura do pacote e do banco = 0) e a API recusa iniciar com a flag de demo. Teste: L
- **A10** (M1) Nenhuma tela ou API tem curtidas, visualizações, parcelamento, potencial de lucro, raridade, selos "verificado/ouro/prata/bronze" ou "autêntico" (varredura de textos e schemas; exceção: texto legal que **nega** a garantia). Teste: L
- **A11** (M1) Favoritos são privados e sem contador público. Teste: L
- **A12** (M1) Vendedor cria rascunho com os campos de R1 do tipo escolhido, réplica sim/não e no mínimo 2 fotos (anverso e reverso) para moeda, cédula e selo; envio muda para pendente. Teste: L
- **A13** (M1) Upload: tipo conferido pelo conteúdo (arquivo .jpg que é HTML, SVG ou EXE é recusado), recusa acima de 8 MB ou 40 megapixels, recodifica para WebP até 1600 px, saída sem EXIF/GPS (verificado com foto que tinha GPS), nome aleatório. Teste: L
- **A14** (M1) Texto com `<script>` ou `<img onerror>` aparece como texto puro em lista, detalhe, fila de moderação e e-mails; telefone e link externo em título/descrição são barrados com mensagem. Teste: L
- **A15** (M1) Vendedor só lê, edita, pausa ou remove o que é seu: teste de acesso por id alheio em todas as rotas de escrita e leitura de rascunho dá 403/404 e deixa registro. Teste: L
- **A16** (M1) A máquina de estados da seção 7 está implementada: teste de tabela cobre todas as 49 combinações; as fora da tabela dão 409 sem efeito. Teste: L
- **A17** (M1) Anúncio de conta nova nunca vai a ativo sem aprovação de moderador; a regra de conta confiável existe mas vem **desligada**. Teste: L
- **A18** (M1) Editar anúncio ativo: foto, título, descrição, tipo, campos da peça, réplica ou quantidade voltam a pendente e tiram do ar; mudar preço mantém ativo e grava histórico. Teste: L
- **A19** (M1) Conta nova: no máximo 10 criações em 24 h e 30 anúncios ativos+pendentes (valores configuráveis); excedeu, mensagem clara. Teste: L
- **A20** (M1) Mesma foto (pHash) do mesmo vendedor em dois anúncios não encerrados é avisada e bloqueada. Teste: L
- **A21** (M1) "Marcar vendido" tira o anúncio da lista, mantém o detalhe com faixa, permite indicar comprador entre os interessados e permite desfazer em até 7 dias se o comprador não confirmou. Desfazer devolve o estado anterior: anúncio pausado por denúncia, moderador ou suspensão **nunca** volta a ativo por essa via, e anúncio com uma dessas pausas não pode ser marcado como vendido (testes específicos). Teste: L
- **A22** (M1) Papel de moderador/admin só existe na tabela do servidor: forjar papel em corpo, token ou metadado do cliente não dá acesso; só admin concede papel. Teste: L
- **A23** (M1) Fila mostra pendentes do mais antigo ao mais novo; aprovar publica; recusar exige motivo da lista (nota opcional) e o vendedor o vê; moderador não aprova o próprio anúncio. Teste: L
- **A24** (M1) Toda ação de moderador/admin (aprovar, recusar, remover, suspender, papel, canal, contestação) grava auditoria com quem, o quê, alvo, antes/depois e quando; a aplicação não consegue alterar nem apagar esses registros. Teste: L
- **A25** (M1) Denúncia por usuário logado, motivo da lista, uma por alvo por usuário, até 10/dia; entra na fila; o denunciado não vê quem denunciou. Teste: L
- **A26** (M1) 3 denúncias de contas distintas num anúncio ativo o pausam e o põem em prioridade; só moderador reativa ou remove; o dono é avisado. Teste: L
- **A27** (M1) Contestação: uma por decisão (recusa, remoção, suspensão), em até 30 dias, texto até 1000 caracteres, decidida por moderador diferente, com resultado registrado e visível ao dono. Sem outro apto, vale a regra de moderador único da seção 7 (antes de 24 h dá 409; caso próprio é sempre negado). Teste: L
- **A28** (M1) Conta suspensa não publica nem revela contato, seus anúncios ficam pausados, e ela ainda acessa contestação, exportação e exclusão; motivo e prazo aparecem. Teste: L
- **A29** (M1) Bloqueio: se A bloqueia B, B não registra interesse nem revela contato nos anúncios de A e não aparece como interessado; A deixa de ver os anúncios de B; reversível. Teste: L
- **A30** (M1) Formulário mostra a lista de itens proibidos e exige a declaração; réplica leva rótulo "Réplica" visível no card e no detalhe; recusa por "item proibido" é um motivo da lista. Teste: L
- **A31** (M1) Registrar interesse: logado, um por anúncio; o vendedor vê os interessados só pelo nome de exibição, sem e-mail nem telefone. Teste: L
- **A32** (M1) Avaliar só é permitido após negociação confirmada pelas duas partes (vendedor aponta o comprador, comprador confirma); qualquer outra tentativa dá 403; uma avaliação por negociação; nota 1 a 5, comentário até 300 caracteres escapado e denunciável. Teste: L
- **A33** (M1) Perfil mostra só dados reais (membro desde, negociações confirmadas, nota com 3 ou mais avaliações, senão "N avaliações"); sem negociação mostra "Sem negociações confirmadas". Teste: L
- **A34** (M1) Cada consentimento grava tipo, versão do texto, ação e data; revogar é tão fácil quanto aceitar; a tela Privacidade os lista. Teste: L
- **A35** (M1) Exportação gera arquivo com perfil, anúncios, interesses, avaliações e consentimentos, acessível só ao dono por link que expira em 24 h; uma por dia. Teste: L
- **A36** (M1) Exclusão: reautenticação, carência de 7 dias cancelável, com anúncios fora do ar e contato bloqueado desde o pedido; cancelar não desfaz pausas de outra origem; depois da carência, e-mail, telefone, fotos, alertas, interesses e favoritos deixam de existir no banco e no armazenamento; anúncios são removidos; avaliações escritas ficam anonimizadas; o que permanece (registros de moderação, marca "não contatar" em hash) está descrito na Política. Teste: L
- **A37** (M1) Cadastro pede só e-mail, nome de exibição e UF; telefone e cidade são opcionais. Teste: L
- **A38** (M1) Nenhuma rota aceita telefone como parâmetro de consulta; nenhuma lista alertas, sessões ou contatos por número. Teste: L
- **A39** (M1) Acesso direto ao banco com a chave pública ou com papel de usuário comum não devolve dado pessoal de ninguém; a chave de serviço não existe no pacote do navegador. Teste: L
- **A40** (M1) CORS fechado (site e API na mesma origem; nenhuma outra origem é liberada e nenhum cabeçalho `Access-Control-Allow-*` é enviado); rotas de moderação e admin exigem papel; cabeçalhos de segurança (CSP, nosniff, frame deny) e cookies HttpOnly/Secure/SameSite presentes; corpo acima de 1 MB (fora upload) dá 413; entrada fora do schema dá 400. Teste: L
- **A41** (M1) Varredura de segredos (CI e local) retorna 0; `.env` fora do Git; nenhum dado pessoal em repositório, log de CI ou artefato. `npm audit` sem alerta crítico ou alto sem exceção escrita. Teste: L
- **A42** (M1) Acessibilidade WCAG 2.2 AA: axe sem violação séria/crítica nas telas do M1 em 390 e 1280 px; fluxo completo por teclado; foco visível e nunca escondido por barra fixa; contraste de texto 4,5:1; alvos ao menos 24 px (meta 44); fotos com alternativa; erros ligados aos campos; sem teste cognitivo no login; respeita reduzir movimento. Teste: L
- **A43** (M1) Existem, em captura de tela, os estados vazio, erro, carregando e pendente/recusado/pausado/vendido das telas principais, conforme `docs/branding.md`. Teste: L
- **A44** (M1) Todo texto em português do Brasil; datas dd/mm/aaaa; valores R$ 1.234,56. Teste: L
- **A45** (M1) Backup diário automático fora do PC do Rafael, criptografado, em destino privado e nunca em artefato público; restaurar em banco vazio recupera as mesmas contagens; backups com mais de 30 dias são apagados. Teste: L+C
- **A46** (M1) Painel admin mostra uso de banco e arquivos (e tráfego quando houver dado), avisa a 80%, bloqueia novos uploads a 95% sem erro 500, não tem caminho de upgrade automático; tarefa diária impede a pausa por inatividade. Teste: L+C
- **A47** (M1) Painel de saúde lista cada canal com estado e liga/desliga auditado; WhatsApp, IA e Facebook aparecem "desligado" ou "aguardando credencial". Teste: L
- **A48** (M1) Com todos os canais externos ausentes, inválidos ou "fora do ar", os testes de ponta a ponta de cadastro, publicação, busca, moderação, denúncia e exclusão passam (celular 390 e desktop 1280). Teste: L
- **A49** (M1) Testes, tipos e compilação passam; os 8 testes atuais continuam verdes ou foram substituídos por equivalentes; a gravação no PostgreSQL passa em teste de integração contra banco real. Teste: L+C
- **A50** (M1) Ampliar foto (lupa) funciona por toque e por teclado e anverso/reverso são alternáveis sem arrastar. Teste: L

### M2: IA por foto

- **A51** (M2) Sem chave, sem cota, timeout (10 s, hipótese) ou JSON inválido, o formulário manual funciona igual e mostra "Identificação por foto indisponível agora"; nunca erro 500. Teste: L
- **A52** (M2) Sem consentimento de IA registrado nenhuma requisição sai (simulador conta 0); o texto avisa que o Google pode usar e revisar o conteúdo nas cotas gratuitas. Teste: L
- **A53** (M2) A requisição ao simulador contém só a imagem recodificada (até 1024 px, sem EXIF) e instrução fixa; sem nome, e-mail, telefone, localização ou id; se não der para remover o EXIF, não envia. Teste: L
- **A54** (M2) Resposta validada por schema; inválida tenta no máximo 2 vezes e cai no manual. Teste: L
- **A55** (M2) Campos vindos da IA aparecem marcados "Sugestão da IA, confira" e o envio exige o vendedor marcar "Conferi todos os campos"; nada sai de rascunho automaticamente. Teste: L
- **A56** (M2) Preço, valor de mercado, raridade, oportunidade e afirmações de autenticidade na resposta da IA são descartados (teste com resposta simulada que os contém). Teste: L
- **A57** (M2) Tela da IA traz o rótulo "Estimativa" e a lista "O que a IA não sabe": autenticidade, peso e medidas, estado real, variantes e valor; conservação sempre como estimativa. Teste: L
- **A58** (M2) Limite de 10 usos/dia/conta e teto global configurável; excedeu = aviso "limite do dia", contador no admin, nada cobrado. Teste: L
- **A59** (M2) Revogar o consentimento faz o próximo uso pedir de novo; a tela informa que o que já foi enviado ao Google não pode ser retirado por nós (texto a validar (jurídico)). Teste: L
- **A60** (M2) "Identificar pela foto" na busca só sugere termos de busca, com as mesmas regras de consentimento, EXIF e rótulo; nunca promete "peça igual". Teste: L
- **A61** (M2) Pinos numerados de lote usam caixas válidas (0 a 1000 dentro da imagem), o vendedor ajusta ou remove, e falha de recorte usa a foto inteira. Teste: L
- **A62** (M2) Moderador vê quais campos vieram de sugestão da IA e quais o vendedor alterou. Teste: L
- **A63** (M2) Casos do simulador passam: sucesso, JSON inválido, timeout, 429, campos proibidos. Smoke real com 1 foto e chave real sem faturamento. Teste: L+C

### M3: WhatsApp e alertas

- **A64** (M3) Webhook sem segredo/assinatura válidos dá 401 sem efeito; comparação em tempo constante; segredo só em variável de ambiente. Teste: L
- **A65** (M3) Mesma mensagem (id) é processada uma vez; repetição dá 200 sem efeito; mensagem com horário fora de ±5 min é rejeitada (hipótese). Teste: L
- **A66** (M3) Mais de 30 mensagens/min do mesmo remetente são descartadas (hipótese). Teste: L
- **A67** (M3) O canal só liga depois de o admin marcar "chip exclusivo confirmado" (auditado); o painel e a documentação avisam para nunca usar o número pessoal. Teste: L
- **A68** (M3) Fila só entrega a quem escreveu primeiro ao robô ou tem opt-in ativo; envio a outro número é bloqueado antes de chegar ao provedor (simulador recebe 0). Teste: L
- **A69** (M3) Alerta por WhatsApp só fica ativo após o usuário responder SIM a um texto que diz frequência e como sair; grava data, versão do texto e hash do número; sem SIM nada é enviado. Teste: L
- **A70** (M3) Toda mensagem de alerta termina com "Para parar, responda SAIR"; SAIR/PARAR (com ou sem acento, qualquer caixa) desativa tudo em menos de 1 min, confirma uma vez e nada mais é enviado até novo opt-in. Teste: L
- **A71** (M3) Envio respeita 60/h, 250/dia, espaço aleatório de 4 a 8 s (resposta a quem escreveu: 1 a 3 s, 0450/0451) e 5 alertas/dia/usuário (excesso vira resumo); valores configuráveis; verificado com relógio simulado. Teste: L
- **A72** (M3) Toda mensagem com botões traz a lista numerada equivalente e aceita "1", "2"; todos os fluxos completam sem botões. Teste: L
- **A73** (M3) Pelo privado, só conta vinculada cria rascunho de anúncio, que vai a pendente (nunca ativo); sem vínculo, o robô responde com o link de cadastro. Teste: L
- **A74** (M3) Respostas do robô e resultados de busca nunca contêm telefone de vendedor (apontam para o link do anúncio no site); logs mascaram números. Teste: L
- **A75** (M3) "vendido #NUM-x" e "meus anúncios" atuam só sobre anúncios da conta vinculada ao remetente; outro número recebe recusa. Teste: L
- **A76** (M3) Grupo não autorizado é ignorado sem guardar nada; autorização registra grupo, quem autorizou, data e texto, e é revogável; em grupo autorizado só mensagem com gatilho explícito do autor gera captação; o resto é descartado sem persistir. Teste: L
- **A77** (M3) Captação guarda o mínimo, não vira anúncio e gera no máximo 1 resposta no grupo pedindo confirmação no privado; sem consentimento do autor em 7 dias é apagada. Teste: L
- **A78** (M3) Com consentimento (texto, versão, data) o anúncio de grupo nasce como rascunho, vai a pendente e **sempre** passa por moderador, mesmo de conta confiável; nenhum caminho de código de grupo leva a ativo (teste de tabela). Teste: L
- **A79** (M3) Alertas no site: por filtros, por conta, máximo 20, entrega no sino do site, excluíveis; WhatsApp só com opt-in. Teste: L
- **A80** (M3) Quando um anúncio vira ativo, alertas casados são avisados em até 5 min, uma vez por alerta; pausa/venda/remoção cancela envios pendentes. Teste: L
- **A81** (M3) `/api/radar` aberto deixa de existir; qualquer rota de alertas exige conta e devolve só os do próprio usuário. Teste: L
- **A82** (M3) Estados do canal (conectado, aguardando QR, desconectado, suspeita de banimento, desligado) são registrados; ao desconectar ou banir, a fila pausa, o admin é avisado e o site segue funcionando (derrubar o simulador). Teste: L
- **A83** (M3) QR aparece só no painel admin autenticado, expira e não vai a log; credenciais da sessão do Baileys ficam fora do Git e cifradas em disco (hipótese). Teste: L
- **A84** (M3) Falha de envio: até 3 tentativas com espera crescente e depois "falhou", sem laço infinito e sem número em log. Teste: L
- **A85** (M3) Casos do simulador passam: assinatura inválida, repetição, grupo não autorizado, gatilho, consentimento, SAIR, limite, banimento. Smoke real: parear com chip exclusivo, 1 mensagem recebida, 1 enviada, 1 SAIR. Teste: L+C

### M4: Facebook, catálogo e referência de preços

- **A86** (M4) Facebook nasce desligado; sem token mostra "aguardando credencial" e nada tenta publicar. Teste: L
- **A87** (M4) Só anúncio ativo **e** com consentimento do vendedor é publicado; pendente, recusado ou sem consentimento geram 0 postagens. Teste: L
- **A88** (M4) A postagem leva foto principal recodificada, título, preço, UF e link do site; nunca telefone, e-mail ou localização exata. Teste: L
- **A89** (M4) Vendido, pausado, removido, conta suspensa ou consentimento revogado retiram a postagem em até 15 min; falha ao retirar repete e alerta o admin. Teste: L
- **A90** (M4) Publica só na página configurada; se o token for de outra página ou de perfil pessoal, recusa. Teste: L
- **A91** (M4) Token expirado, permissão revogada ou limite deixam o canal "degradado" sem afetar o site; a fila retém 48 h e depois descarta com aviso. Teste: L
- **A92** (M4) Catálogo do dia é gerado todo dia sem depender do PC, com anúncios ativos aprovados nas últimas 24 h, sem telefone nem e-mail, com links para o site; sem novidades não publica catálogo vazio; arquivo até 5 MB e legível no celular (hipótese de meta). Teste: L
- **A93** (M4) Envio do catálogo por WhatsApp só a quem fez opt-in "catálogo diário", com as regras de SAIR e limites do M3. Teste: L
- **A94** (M4) Referência de preços só aparece com 5 ou mais amostras reais (hipótese), mostra "n amostras", período e faixa, com rótulo "referência desta plataforma, não é avaliação"; abaixo disso exibe "Sem amostras suficientes (x de 5)"; nunca vira "preço justo" ou "abaixo do mercado". Teste: L
- **A95** (M4) Casos do simulador passam: sucesso, token expirado, limite, post inexistente ao retirar, página errada. Smoke real quando houver página e app Meta. Teste: L+C
- **A96** (M4) Repetição de A48 com Facebook e WhatsApp simulados fora do ar: o site segue completo. Teste: L

## 11. Casos de borda

- Usuário troca o e-mail ou perde o acesso: reautenticação antes de mudar; recuperação sem revelar se a conta existe.
- Vendedor com anúncio pendente exclui a conta: anúncio e fotos saem; denúncia aberta contra ele preserva só o necessário (seção 9).
- Dois moderadores abrem o mesmo anúncio: o segundo a decidir recebe aviso "já decidido"; vale a primeira decisão.
- Comprador some após o vendedor marcar vendido: negociação fica "aguardando confirmação" e não gera avaliação nem amostra de preço.
- Vendedor aponta como comprador alguém que não registrou interesse: bloqueado.
- Denúncia em massa coordenada (3 contas novas): pausa preventiva é reversível por moderador; contas denunciantes com padrão de abuso sofrem limite.
- Foto idêntica em contas diferentes: avisa o moderador (possível golpe), não bloqueia sozinho.
- Foto muito grande, HEIC do celular: se a conversão não for possível, mensagem pede JPEG ou PNG. Ocupação do armazenamento perto do teto: seção 8.
- Texto com emoji, nomes com acento, preço 0 ou negativo: preço mínimo R$ 1,00 ou "a combinar".
- Supabase pausado: site estático de manutenção em vez de erro cru. Backup da última rotina continua disponível.
- Mensagem do WhatsApp sem texto (só áudio/sticker): robô responde uma vez com o menu numerado. Mensagem editada ou apagada no grupo antes do consentimento: captação descartada.
- Usuário envia SAIR no meio de um fluxo: tem prioridade sobre qualquer estado da conversa.
- Grupo revoga autorização: captações pendentes do grupo são apagadas.
- Anúncio com pedido de pagamento adiantado a terceiros: motivo de recusa e de denúncia.
- Relógio do servidor com desvio: tolerância de ±5 min no webhook; acima disso, alerta no admin.
- Ao mudar a escala de conservação (hipótese R2), anúncios antigos mantêm o valor original.

## 12. O que depende do Rafael

Contas e acessos: projeto Supabase (já iniciado) e senha nova; conta Oracle Cloud (cartão: **não sei**); chip exclusivo + aparelho para o QR; chave Gemini de projeto **sem faturamento ativo**; página do Facebook do projeto e app Meta (revisão da Meta **não confirmada**); serviço gratuito de e-mail. Decisões: nome definitivo do produto (e checagem de disponibilidade), domínio (custo anual), aprovar a regra de contas confiáveis (6.4), aprovar os prazos de retenção. Jurídico, a validar antes de publicar: Termos, Política de Privacidade, textos de consentimento (IA, WhatsApp, Facebook, grupo), idade mínima, itens proibidos e bens culturais, guarda de registros, uso de imagens de catálogos de terceiros.
Smoke com credenciais reais por marco: M1 banco real e backup; M2 1 foto no Gemini; M3 pareamento e 1 conversa; M4 1 post e 1 retirada.

## 13. Fora de escopo

Pagamento, escrow, frete e rastreio; garantia, mediação ou seguro da negociação; autenticação ou classificação de peças por terceiros; leilão com lances; aplicativo nativo (o site é responsivo/instalável); chat interno (o contato é fora); "garimpo/oportunidade IA", "termômetro", raridade e preço sugerido sem amostra; comparação lado a lado com imagens de catálogo FDC (direitos a validar); captação passiva de grupos; mensagem fria ou transmissão em massa; integração com a loja, a marca ou os dados do MundoMoedas/Shopee; avaliação do comprador pelo vendedor (hipótese: depois); login social; monetização, anúncios pagos; moderação automática por IA (a IA só sugere ao vendedor).

## 14. Contagem de critérios por marco

M1 = 50 (A01 a A50) · M2 = 13 (A51 a A63) · M3 = 22 (A64 a A85) · M4 = 11 (A86 a A96). Total 96. Os da seção 10 marcados L+C: A45, A46, A49, A63, A85, A95.

## 15. Hipóteses e dúvidas abertas

Hipóteses numéricas (todas configuráveis): limites de seção 8, 3 denúncias para pausa, 20 contatos/dia, 5 amostras, 3 avaliações, 60 dias parado, 7 dias de carência e de desfazer venda, retenções da seção 9, regra de conta confiável. Dúvidas que **não** bloqueiam o arquiteto: nome, exigência de cartão na Oracle, cotas atuais do Gemini, revisão da Meta, escala de conservação 0 a 10 versus siglas. Decisões do arquiteto: hospedagem, autenticação (e verificação de telefone gratuita, se houver), fila, e-mail, destino do backup, CAPTCHA invisível, RLS ou camada de API para o acesso a dados.
