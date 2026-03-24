FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production

# Install docker CLI for compose commands
RUN apk add --no-cache docker-cli docker-cli-compose curl

COPY package*.json ./
RUN npm ci --production

COPY . .

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD curl -f http://localhost:8080/api/config || exit 1

CMD ["node", "server.js"]
