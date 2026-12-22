# Lightweight Node.js 22 image matching server/package.json ("node": ">=22.0.0")
# Tuned for Back4App Containers free tier (256 MB RAM) and standard Docker PaaS hosts.
FROM node:22-alpine

WORKDIR /app

# Install only production dependencies first for fast Docker layer caching
COPY package*.json ./
RUN npm ci --omit=dev

# Copy Express backend source code (.dockerignore excludes .env, node_modules, and tests)
COPY src ./src

# Pre-create uploads directory owned by non-root `node` user for multer media uploads
RUN mkdir -p /app/uploads/media && chown -R node:node /app

USER node

# Cap V8 heap to 192 MB so Express stays safely inside Back4App's 256 MB free container
ENV NODE_ENV=production
ENV PORT=8080
ENV NODE_OPTIONS=--max-old-space-size=192

EXPOSE 8080

CMD ["node", "src/server.js"]
