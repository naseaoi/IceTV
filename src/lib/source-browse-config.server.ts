import 'server-only';

import type { ApiSite } from '@/lib/config';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import type { AdminConfig } from '@/types/admin';

export function supportsSourceCategories(site: ApiSite) {
  const adapter = getSpecialSourceAdapter(site);
  return !adapter || !!adapter.categories;
}

export function getSourceBrowseConfig(
  config: Readonly<AdminConfig>,
  accessibleSources: ReadonlySet<string>,
  authenticated: boolean,
) {
  const sources = config.SourceConfig.filter(
    (site) =>
      config.SiteConfig.EnableSourceBrowse !== false &&
      accessibleSources.has(site.key) &&
      !site.browseDisabled &&
      supportsSourceCategories(site),
  );
  const enableDownload =
    authenticated && config.SiteConfig.EnableDownload === true;
  return {
    SourceBrowse: authenticated
      ? sources.map(({ key, name }) => ({ key, name }))
      : [],
    SourceBrowseAvailable: sources.length > 0,
    EnableWatchParty:
      authenticated && config.SiteConfig.EnableWatchParty === true,
    EnableDownload: enableDownload,
    EnableProxyDownload:
      enableDownload && config.SiteConfig.EnableProxyDownload === true,
  };
}
