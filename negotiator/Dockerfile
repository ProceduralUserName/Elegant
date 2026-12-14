# The negotiator service (HTTP API on port 8787). Build from this folder:
#   docker build -t negotiator .
#   docker run --rm -p 8787:8787 -v negotiator-data:/data -e API_TOKEN=<16+ random characters> -e ANTHROPIC_API_KEY=<key> negotiator
# Chat with it as a brand instead of starting the service:
#   docker run --rm -it -e ANTHROPIC_API_KEY=<key> negotiator npm run chat
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
COPY package.json package-lock.json ./
# tsx runs the TypeScript directly, so the dev dependencies are needed at run time
RUN npm ci --include=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
COPY sim ./sim
RUN mkdir -p /data /app/.chat && chown -R node:node /data /app/.chat
USER node
VOLUME /data
EXPOSE 8787
CMD ["npm", "start"]
