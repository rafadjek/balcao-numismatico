// A CSP do BFF proíbe eval. O Zod 4 testa `new Function` para compilar esquemas;
// desligar o JIT evita a violação. Este módulo precisa ser importado antes dos esquemas.
import { config } from 'zod';

config({ jitless: true });
