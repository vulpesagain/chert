FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm install --omit=dev
COPY server ./server
COPY public ./public
EXPOSE 8088
CMD ["node", "server/index.js"]
