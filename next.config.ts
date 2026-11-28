import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  webpack(config) {
    config.module.rules.push({
      test: /\.woff$/,
      resourceQuery: /url/,
      type: "asset/resource",
      generator: { filename: "static/media/[name].[contenthash][ext]", publicPath: "/_next/" },
    });
    return config;
  },
};

export default config;
