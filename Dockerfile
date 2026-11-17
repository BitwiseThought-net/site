FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache bash

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.js seed.js test-teapot.sh add-record.sh ./
COPY public ./public
RUN sed -i "s/\r$//" test-teapot.sh add-record.sh && chmod +x test-teapot.sh add-record.sh

USER node
EXPOSE 8181
CMD ["node", "server.js"]
