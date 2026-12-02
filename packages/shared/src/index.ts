// Raiz do pacote: reexporta apenas os módulos novos. Os contratos ficam num
// namespace porque o nome `Estado` existe em dominio e em contratos.
export * from './dominio';
export * from './formatos';
export * from './texto';
export * as contratos from './contratos';
