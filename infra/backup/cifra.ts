/**
 * Cifra do backup (plano 12): formato age, pela biblioteca oficial em JavaScript (age-encryption, do autor do age).
 * Cada arquivo sai cifrado para a chave PÚBLICA de longo prazo e para uma chave temporária, que só existe nesta execução:
 * com ela o executor decifra o arquivo final e compara o SHA-256 antes de enviar. A chave privada de longo prazo nunca entra aqui.
 */
import crypto from 'node:crypto';
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';

/** Chave pública do age: X25519 (age1...) ou híbrida pós-quântica (age1pq1...). */
export const DESTINATARIO = /^age1(pq1)?[02-9ac-hj-np-z]{50,4000}$/;

export const sha256 = (b: Uint8Array): string => crypto.createHash('sha256').update(b).digest('hex');

export interface ChaveTemporaria {
  identidade: string;
  destinatario: string;
}

export async function chaveTemporaria(): Promise<ChaveTemporaria> {
  const identidade = await generateX25519Identity();
  return { identidade, destinatario: await identityToRecipient(identidade) };
}

export async function cifrar(dados: Uint8Array, destinatarios: readonly string[]): Promise<Uint8Array> {
  if (destinatarios.length === 0) throw new Error('nenhum destinatário');
  const e = new Encrypter();
  for (const d of destinatarios) {
    if (!DESTINATARIO.test(d)) throw new Error('destinatário age inválido');
    e.addRecipient(d);
  }
  return e.encrypt(dados);
}

export async function decifrar(cifrado: Uint8Array, identidade: string): Promise<Uint8Array> {
  const d = new Decrypter();
  d.addIdentity(identidade);
  return d.decrypt(cifrado);
}

/**
 * Cifra para a chave pública + a temporária e prova, com a temporária, que o arquivo final decifra para os mesmos bytes.
 * Devolve o cifrado e o SHA-256 dele (o que vai ser conferido no destino).
 */
export async function cifrarConferido(dados: Uint8Array, publica: string, temp: ChaveTemporaria): Promise<{ cifrado: Uint8Array; sha: string }> {
  const cifrado = await cifrar(dados, [publica, temp.destinatario]);
  const volta = await decifrar(cifrado, temp.identidade);
  if (sha256(volta) !== sha256(dados)) throw new Error('a conferência da cifra falhou');
  return { cifrado, sha: sha256(cifrado) };
}
