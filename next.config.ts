import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // /api/guides reads the guidelines from the repository at request time: ship them with it.
  outputFileTracingIncludes: {
    "/api/guides": ["./standard/guides/**/*"],
  },
  partialPrefetching: true,
  // The page was «Метрики»: old links and bookmarks land on «Бизнес».
  async redirects() {
    return [{ source: "/metrics", destination: "/business", permanent: false }];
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
