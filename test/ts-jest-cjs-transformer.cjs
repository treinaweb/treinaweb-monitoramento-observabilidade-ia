// Transformer do Jest: ts-jest + troca de `import.meta.url`.
//
// O pacote é ESM ("type": "module") e o client do Prisma gerado em
// src/generated/prisma usa `import.meta.url`, mas os testes rodam em CommonJS
// (ver jest.config.ts). Em CommonJS, `import.meta` não existe, e o arquivo
// falha com "exports is not defined". Aqui a expressão é trocada pelo
// equivalente em CommonJS antes de o ts-jest compilar. O código de produção
// continua intacto.
const { default: tsJest } = require('ts-jest');

const IMPORT_META_URL = /\bimport\.meta\.url\b/g;
const CJS_URL = "require('node:url').pathToFileURL(__filename).href";

const rewrite = (source) => source.replace(IMPORT_META_URL, CJS_URL);

module.exports = {
  createTransformer(tsJestConfig) {
    const transformer = tsJest.createTransformer(tsJestConfig);
    return {
      ...transformer,
      process: (source, path, options) =>
        transformer.process(rewrite(source), path, options),
      processAsync: (source, path, options) =>
        transformer.processAsync(rewrite(source), path, options),
      getCacheKey: (source, path, options) =>
        transformer.getCacheKey(rewrite(source), path, options),
      getCacheKeyAsync: (source, path, options) =>
        transformer.getCacheKeyAsync(rewrite(source), path, options),
    };
  },
};
