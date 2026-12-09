# TirvuTab web — o coletor do tablet no navegador, para o Easypanel.
#
#   1. build: instala as dependências e gera o SPA (expo export --platform web → dist/)
#   2. nginx: serve o dist/ e faz o PROXY das APIs (/proxy/tab, /proxy/tarc, /proxy/tcred),
#      para o navegador falar só com a própria origem (sem CORS nos backends).
#
# No Easypanel: App → Source (este repositório) → Build: Dockerfile → porta 80. As variáveis
# UPSTREAM_* abaixo podem ser trocadas em Environment sem novo build. A câmera do navegador só
# abre em HTTPS: use o domínio com certificado que o Easypanel provê.

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV CI=1 EXPO_NO_TELEMETRY=1
COPY package.json package-lock.json ./
COPY scripts/web ./scripts/web
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx expo export --platform web --output-dir dist

FROM nginx:1.27-alpine
# A imagem lê o DNS do container (/etc/resolv.conf) para NGINX_LOCAL_RESOLVERS: é o `resolver`
# do nginx, que resolve os backends a cada pedido (ver nginx/default.conf.template).
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
# Backends de produção (os mesmos de utils/Environment.tsx do app). Sem barra no fim.
# UPSTREAM_TAB_ALTERNATIVO/_HOST: o balanceador da AWS por trás do tab.tirvumais.com.br (o monólito
# Colaborador). Desde 04/12/2026 o domínio aponta para ESTE container, então /proxy/tab/, /api/ e
# /assets/face/ vão sempre ao balanceador, com Host e SNI = UPSTREAM_TAB_HOST. UPSTREAM_TAB não é
# mais usado pelo nginx (ir pelo domínio virava laço) — ver nginx/default.conf.template.
ENV UPSTREAM_TAB_ALTERNATIVO=https://tirvu-alb-139683698.us-east-1.elb.amazonaws.com \
    UPSTREAM_TAB_HOST=tab.tirvumais.com.br
ENV UPSTREAM_TAB=https://tab.tirvumais.com.br \
    UPSTREAM_TARC=https://tirvu-container-t-arc.xud9uj.easypanel.host \
    UPSTREAM_TCRED=https://tirvu-container-t-credentials.xud9uj.easypanel.host \
    UPSTREAM_TCRED2=https://tirvu-containers-t-credentials.7hvqs4.easypanel.host \
    UPSTREAM_IMAGES=https://tirvumais.com.br
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY nginx/proxy-comum.inc /etc/nginx/conf.d/proxy-comum.inc
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/saude >/dev/null || exit 1
