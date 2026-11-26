FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

COPY src ./src
COPY public ./public

# Create data directory
RUN mkdir -p /app/data/audio

EXPOSE 8000

CMD ["node", "src/index.js"]
