FROM node:20-alpine
WORKDIR /app
COPY package.json server.js catalog-utils.js supabase-store.js ai-provider.js index.html styles.css app.js privacy.html terms.html ./
ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787
CMD ["node", "server.js"]
