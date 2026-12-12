
import type { NextConfig } from "next";

const onnxRuntimeDependencies = [
  "./node_modules/onnxruntime-node/**/*",
  "./node_modules/onnxruntime-common/**/*",
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,

  outputFileTracingIncludes: {
    "/api/chat": onnxRuntimeDependencies,
    "/api/knowledge/process": onnxRuntimeDependencies,
    "/api/cron/index-knowledge": onnxRuntimeDependencies,
  },

  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
