# Imagem da TreinaDesk API. A mesma imagem de runtime roda em qualquer
# ambiente (Compose, Kubernetes, VM): a configuração vem só de variáveis de
# ambiente e nada aqui depende do orquestrador.
#
# Alvos:
#   runtime (padrão) - só dist/ e dependências de produção; roda a API.
#   tools            - fontes + devDependencies; roda migrations e seed.

ARG NODE_IMAGE=node:24-bookworm-slim

# Todas as dependências (o build precisa do Nest CLI, do TypeScript e do Prisma).
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# Gera o client do Prisma e compila para dist/.
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json prisma7.config.ts ./
COPY prisma ./prisma
COPY src ./src
# O prisma7.config.ts exige DATABASE_URL, mas o generate não conecta no banco.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate \
  && npm run build

# Migrations (prisma migrate deploy) e seed (tsx): um job, não o serviço.
FROM build AS tools
USER node

# Só dependências de produção para a imagem final. --omit=optional tira os
# peers opcionais do @prisma/client (o CLI prisma e o typescript, ~250 MB),
# que o --omit=dev mantém por estarem marcados como devOptional no lockfile.
# A única dependência opcional real de produção é o pg-cloudflare, que não
# é usado no Node.
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
# Forma exec: o node recebe o SIGTERM diretamente (sem npm/sh no meio).
CMD ["node", "dist/main.js"]
