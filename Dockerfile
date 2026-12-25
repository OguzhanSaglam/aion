# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/graph/package.json packages/graph/
COPY packages/core/package.json packages/core/
COPY packages/simulator/package.json packages/simulator/
COPY packages/sdk-typescript/package.json packages/sdk-typescript/
COPY adapters/kubernetes/package.json adapters/kubernetes/
COPY adapters/linux/package.json adapters/linux/
COPY adapters/opentelemetry/package.json adapters/opentelemetry/
COPY adapters/prometheus/package.json adapters/prometheus/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
# Leaves only what the API and worker load at run time. The simulator is not part of the image.
RUN rm -rf node_modules packages/simulator packages/sdk-typescript packages/sdk-python tests scripts \
  && npm ci --omit=dev --no-audit --no-fund --workspace=@toagis/api --workspace=@toagis/worker

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/packages ./packages
COPY --from=build /src/adapters ./adapters
COPY --from=build /src/schemas ./schemas
COPY --from=build /src/apps/api ./apps/api
COPY --from=build /src/apps/worker ./apps/worker
COPY --from=build /src/apps/web/dist ./apps/web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/src/main.ts"]
