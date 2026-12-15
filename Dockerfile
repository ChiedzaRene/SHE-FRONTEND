# SHE portal web app: build the React app, then serve it with nginx

# ---- build ----
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY public ./public
COPY src ./src

# Baked into the bundle at build time. "/api" means the API is reached through this same nginx.
ARG REACT_APP_API_URL=/api
ARG REACT_APP_IDLE_MINUTES=30
ENV REACT_APP_API_URL=$REACT_APP_API_URL \
    REACT_APP_IDLE_MINUTES=$REACT_APP_IDLE_MINUTES \
    GENERATE_SOURCEMAP=false
RUN npm run build

# ---- serve ----
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
