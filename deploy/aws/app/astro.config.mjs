// Overlay this over a `create-emdash` scaffold to target RDS Postgres + S3.
import { defineConfig } from "astro/config";
import node from "@astrojs/node";
import emdash, { s3, memoryCache } from "emdash/astro";
import { postgres } from "emdash/db";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [
    emdash({
      // RDS Postgres — connection string injected from Secrets Manager at runtime.
      database: postgres({ connectionString: process.env.DATABASE_URL }),

      // S3 media. bucket / region / endpoint come from the S3_* env vars set on
      // the task. Credentials are intentionally omitted so the AWS SDK default
      // chain uses the ECS task IAM role — no static access keys in the image.
      storage: s3(),

      // Per-process cache (single Fargate task). Revisit before scaling out;
      // see the object-cache caveat in the system design.
      objectCache: memoryCache(),
    }),
  ],
});
