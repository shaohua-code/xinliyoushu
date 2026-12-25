FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node server ./server
COPY --chown=node:node miniprogram/lib/planner.js ./miniprogram/lib/planner.js
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
