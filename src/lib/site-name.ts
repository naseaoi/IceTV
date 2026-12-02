export function resolveSiteName(siteName?: string): string {
  return siteName || process.env.NEXT_PUBLIC_SITE_NAME || 'IceTV';
}
