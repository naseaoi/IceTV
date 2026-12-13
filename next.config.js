const { resolveAppVersion } = require('./src/lib/build-version');
const packageJson = require('./package.json');

const appVersion = resolveAppVersion({
  rootDir: __dirname,
  packageVersion: packageJson.version,
});

const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  // 允许局域网设备（如手机）访问开发服务器，否则开发资源被拦截、页面无法水合
  allowedDevOrigins: ['127.0.0.1', 'localhost', '192.168.*.*'],
  // next dev 检测到 AI 代理时会往 AGENTS.md 追加英文规则块；等效规则已写入 AGENTS.md
  agentRules: false,
  // 纯 ESM 包，next/jest 只转译此处列出的依赖
  transpilePackages: ['boring-avatars', 'artplayer'],
  compiler: {
    removeConsole:
      process.env.NODE_ENV === 'production'
        ? { exclude: ['error', 'warn'] }
        : false,
  },
  serverExternalPackages: ['better-sqlite3', 'mysql2', 'undici'],
  experimental: {
    // 持久化缓存在机械盘上会持续写入与合并、越积越大，拖慢热更新；关闭后热更新只走内存
    turbopackFileSystemCacheForDev:
      process.env.NEXT_TURBOPACK_DEV_CACHE === '1',
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion,
  },

  async headers() {
    return [
      {
        source: '/display-text/:asset',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        source: '/:path*',
        headers: [
          // 视频上游可能拒绝 Referer；同源代理仍靠它识别反代前的 HTTPS 协议。
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ];
  },

  images: {
    unoptimized: false,
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 7 * 24 * 60 * 60,
    qualities: [60, 72, 75],
    deviceSizes: [640, 750, 828, 1080],
    imageSizes: [48, 64, 96, 128, 180, 256, 320, 384],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'img.doubanio.cmliussss.net',
      },
      {
        protocol: 'https',
        hostname: 'img.doubanio.cmliussss.com',
      },
      {
        protocol: 'https',
        hostname: 'lain.bgm.tv',
      },
    ],
  },

  webpack(config) {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      net: false,
      tls: false,
      crypto: false,
    };

    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
    };

    return config;
  },
};

const withSerwist = require('@serwist/next').default;

module.exports = withSerwist({
  swSrc: 'src/sw.ts',
  swDest: 'public/sw.js',
  disable: process.env.NODE_ENV === 'development',
  globPublicPatterns: [
    'changelog.json',
    'favicon.ico',
    'logo.webp',
    'manifest.json',
  ],
  exclude: [/static\/chunks\//, /static\/media\//],
})(nextConfig);
