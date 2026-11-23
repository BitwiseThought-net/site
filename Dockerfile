FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache bash

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.js seed.js scripts/test-image.sh scripts/add-record.sh ./
COPY lib ./lib
COPY endpoints ./endpoints
COPY public ./public
RUN sed -i "s/\r$//" test-image.sh add-record.sh && chmod +x test-image.sh add-record.sh

USER node
EXPOSE 8181
CMD ["node", "server.js"]
