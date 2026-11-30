FROM node:20-alpine
WORKDIR /app
COPY package.json server.js index.html ./
# rider accounts, road reports and SOS log are kept in /data (a Docker volume)
RUN mkdir -p /data && chown node:node /data
ENV PORT=3000 \
    DATA_FILE=/data/data.json \
    NODE_ENV=production
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:3000/api/status >/dev/null || exit 1
CMD ["node", "server.js"]
