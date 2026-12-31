FROM node:20-alpine
WORKDIR /app
COPY server.js index.html ./
COPY lib ./lib
COPY web ./web
COPY plugins ./plugins
COPY vendor ./vendor
COPY data/config.example.json /app/data/config.example.json
# data/ 由 compose 挂载（items.json/media/config.json）；首启若空，server 自建默认配置后可用
CMD ["node", "server.js"]
