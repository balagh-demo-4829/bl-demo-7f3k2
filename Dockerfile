FROM node:22-slim
WORKDIR /app
COPY . .
RUN mkdir -p public && mv common.css dashboard.html icon.svg index.html manifest.webmanifest sw.js public/
ENV PORT=7860 DATA_FILE=/tmp/data.json
USER node
EXPOSE 7860
CMD ["node","server.js"]
