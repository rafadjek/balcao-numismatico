// Carregado com `node --import`: conta qualquer tentativa de rede (net) ou DNS feita pelo processo filho.
import dns from 'node:dns';
import net from 'node:net';

let tentativas = 0;
const conectar = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  tentativas++;
  return conectar.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (...args) {
  tentativas++;
  return lookup.apply(this, args);
};
process.on('exit', () => {
  process.stderr.write(`ESPIAO_TENTATIVAS_REDE=${tentativas}\n`);
});
