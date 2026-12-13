/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: process.cwd(),
  eslint: {
    ignoreDuringBuilds: true,
  },
  async rewrites() {
    return [
      {
        source: '/data/Acs.aspx',
        destination: '/api/controller',
      },
      {
        source: '/GetStatus',
        destination: '/api/controller?method=GetStatus',
      },
      {
        source: '/SearchCardAcs',
        destination: '/api/controller?method=SearchCardAcs',
      },
      {
        source: '/api/AcsDataApi/RequestStatus',
        destination: '/api/controller?method=GetStatus',
      },
      {
        source: '/api/AcsDataApi/RequestCardEvent',
        destination: '/api/controller?method=SearchCardAcs',
      },
    ];
  },
};

export default nextConfig;
