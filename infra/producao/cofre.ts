/**
 * Cofre dos segredos do Balcão, para levar de um PC a outro.
 * fechar: junta os arquivos de segredo deste PC num arquivo só, cifrado com frase (age, scrypt).
 * abrir:  decifra e devolve cada arquivo ao lugar de origem (o que já existe e é diferente vira .antes-<data>).
 * A frase vem da variável COFRE_SENHA (nunca pela linha de comando).
 *   node infra/producao/cofre.ts fechar <arquivo.age>
 *   node infra/producao/cofre.ts abrir <arquivo.age>
 *   node infra/producao/cofre.ts incluir <arquivo.age> <segredo> [...]  (junta só esses arquivos ao cofre existente; o resto fica como está)
 * O arquivo cifrado NUNCA vai para este repositório (público): fica no repositório privado projetos-claude.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Decrypter, Encrypter } from 'age-encryption';

const ORIGENS: Array<{ pasta: string; so?: string[] }> = [
  { pasta: 'D:/Backups/balcao/producao' },
  { pasta: 'D:/Temp/balcao-provas/r2', so: ['chaves.json', 'senha-descartavel.txt', 'supabase-ca.crt'] },
  { pasta: 'D:/Temp/balcao-provas/r5', so: ['oauth-cliente.json', 'rclone.conf', 'smtp.json', 'destinatarios.json', 'disparo-token.txt'] },
  { pasta: 'D:/Temp/balcao-provas/r1', so: ['segredo.txt'] },
  { pasta: 'D:/Temp/balcao-provas/l3b2', so: ['segredo.txt'] },
];

const [modo, arq, ...extras] = process.argv.slice(2);
const frase = process.env.COFRE_SENHA ?? '';
if (!['fechar', 'abrir', 'incluir'].includes(modo ?? '') || !arq) throw new Error('uso: node infra/producao/cofre.ts fechar|abrir|incluir <arquivo.age> [segredos...] (frase em COFRE_SENHA)');
if (frase.length < 20) throw new Error('COFRE_SENHA ausente ou curta (mínimo 20 caracteres)');

if (modo === 'fechar') {
  const arquivos: Record<string, string> = {};
  for (const o of ORIGENS) {
    if (!fs.existsSync(o.pasta)) continue;
    for (const nome of o.so ?? fs.readdirSync(o.pasta)) {
      const p = `${o.pasta}/${nome}`;
      if (fs.existsSync(p) && fs.statSync(p).isFile()) arquivos[p] = fs.readFileSync(p).toString('base64');
    }
  }
  const e = new Encrypter();
  e.setPassphrase(frase);
  const cifrado = await e.encrypt(JSON.stringify({ versao: 1, criado: new Date().toISOString(), arquivos }));
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, cifrado);
  // prova: decifra de novo e compara
  const d = new Decrypter();
  d.addPassphrase(frase);
  const volta = JSON.parse(await d.decrypt(fs.readFileSync(arq), 'text')) as { arquivos: Record<string, string> };
  const ok = Object.keys(arquivos).every((k) => volta.arquivos[k] === arquivos[k]);
  console.log(`${Object.keys(arquivos).length} arquivos cifrados em ${arq}; conferência ${ok ? 'ok' : 'FALHOU'}`);
  if (!ok) process.exit(1);
} else if (modo === 'incluir') {
  // Junta ao cofre existente só os arquivos pedidos (precisam estar numa das ORIGENS); os outros segredos do cofre não mudam.
  if (extras.length === 0) throw new Error('incluir: diga quais arquivos juntar');
  const d = new Decrypter();
  d.addPassphrase(frase);
  const pacote = JSON.parse(await d.decrypt(fs.readFileSync(arq), 'text')) as { versao: number; criado: string; arquivos: Record<string, string> };
  for (const x of extras) {
    const p = path.resolve(x).replace(/\\/g, '/');
    const origem = ORIGENS.find((o) => path.dirname(p).toLowerCase() === o.pasta.toLowerCase() && (!o.so || o.so.includes(path.basename(p))));
    if (!origem) throw new Error(`incluir: ${x} não está numa pasta de segredos do cofre`);
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`incluir: ${x} não existe`);
    const chave = `${origem.pasta}/${path.basename(p)}`;
    console.log(`${chave}: ${pacote.arquivos[chave] ? 'atualizado' : 'novo'}`);
    pacote.arquivos[chave] = fs.readFileSync(p).toString('base64');
  }
  const e = new Encrypter();
  e.setPassphrase(frase);
  const cifrado = await e.encrypt(JSON.stringify({ ...pacote, criado: new Date().toISOString() }));
  const tmp = `${arq}.novo`;
  fs.writeFileSync(tmp, cifrado);
  const d2 = new Decrypter();
  d2.addPassphrase(frase);
  const volta = JSON.parse(await d2.decrypt(fs.readFileSync(tmp), 'text')) as { arquivos: Record<string, string> };
  const ok = Object.keys(pacote.arquivos).every((k) => volta.arquivos[k] === pacote.arquivos[k]);
  if (!ok) { fs.rmSync(tmp); console.log('conferência FALHOU; cofre não mudou'); process.exit(1); }
  fs.renameSync(tmp, arq);
  console.log(`${Object.keys(pacote.arquivos).length} arquivos no cofre; conferência ok`);
} else {
  const d = new Decrypter();
  d.addPassphrase(frase);
  const pacote = JSON.parse(await d.decrypt(fs.readFileSync(arq), 'text')) as { criado: string; arquivos: Record<string, string> };
  const carimbo = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  let novos = 0, iguais = 0, trocados = 0;
  for (const [p, b64] of Object.entries(pacote.arquivos)) {
    const dados = Buffer.from(b64, 'base64');
    if (fs.existsSync(p)) {
      if (fs.readFileSync(p).equals(dados)) { iguais++; continue; }
      fs.renameSync(p, `${p}.antes-${carimbo}`);
      trocados++;
    } else novos++;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, dados);
  }
  console.log(`cofre de ${pacote.criado}: ${novos} novos, ${iguais} iguais, ${trocados} trocados (anterior guardado como .antes-${carimbo})`);
}
