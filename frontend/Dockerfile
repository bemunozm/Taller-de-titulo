# syntax=docker/dockerfile:1.7
# Vigilia frontend: Vite build (node) -> static files served by nginx.
# VITE_* values are baked into the bundle at build time (build args).

ARG NODE_IMAGE=node:22-bookworm-slim
ARG NGINX_IMAGE=nginx:stable-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund
COPY . .

ARG VITE_API_URL
ARG VITE_WS_URL
ARG VITE_PRIVACY_CONTROLLER_NAME=
ARG VITE_PRIVACY_CONTACT_EMAIL=
ARG VITE_LEGAL_PARTIES=
ENV VITE_API_URL=${VITE_API_URL} \
    VITE_WS_URL=${VITE_WS_URL} \
    VITE_PRIVACY_CONTROLLER_NAME=${VITE_PRIVACY_CONTROLLER_NAME} \
    VITE_PRIVACY_CONTACT_EMAIL=${VITE_PRIVACY_CONTACT_EMAIL} \
    VITE_LEGAL_PARTIES=${VITE_LEGAL_PARTIES}
RUN npm run build

FROM ${NGINX_IMAGE} AS runtime
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/vigilia.conf
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
