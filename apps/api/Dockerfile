FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm install --workspace=packages/shared --workspace=apps/api
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY infra/supabase/migrations infra/supabase/migrations
RUN npm --workspace=packages/shared run build && npm --workspace=apps/api run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/infra/supabase/migrations ./infra/supabase/migrations
EXPOSE 3001
CMD ["node", "apps/api/dist/server.js"]
