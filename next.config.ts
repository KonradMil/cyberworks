import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Parallel dev servers / builds in one checkout (several agents) need separate output dirs.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Dev only: extra hosts allowed to load dev resources (e.g. NEXT_ALLOWED_DEV_ORIGINS=127.0.0.1).
  allowedDevOrigins: process.env.NEXT_ALLOWED_DEV_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean),
  // Native / server-only deps must not be bundled.
  serverExternalPackages: ["pg-boss", "postgres", "nodemailer", "maxmind"],
  // The vendored shared kit (vendor/app-kit, `link:`) ships TypeScript source – Next compiles it like our own code.
  transpilePackages: ["@mikroapps/app-kit"],
  /** CyberWorks is never framed (not a portal miniapp): the panel refuses every frame ancestor (clickjacking lock). */
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }];
  },
};

export default nextConfig;
