FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates unzip bash \
  && rm -rf /var/lib/apt/lists/*
# helm
RUN curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
# kubectl (pin to cluster minor 1.34)
RUN curl -fsSLo /usr/local/bin/kubectl https://dl.k8s.io/release/v1.34.0/bin/linux/amd64/kubectl \
  && chmod +x /usr/local/bin/kubectl
# aws-cli v2
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscli.zip \
  && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip
WORKDIR /app
COPY store-provisioner/package.json store-provisioner/package-lock.json ./
RUN npm ci --omit=dev
COPY store-provisioner/src ./src
COPY store-provisioner/public ./public
# the emdash chart the provisioner deploys per store
COPY charts/emdash ./charts/emdash
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "src/index.js"]
