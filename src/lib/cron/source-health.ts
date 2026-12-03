import { CATEGORY_HEALTH_PROBE_CONCURRENCY } from '@/lib/category-health-policy';
import { getConfigForRead } from '@/lib/config';
import { probeSourceSearch } from '@/lib/downstream';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { runWithConcurrency } from '@/lib/downstream-sources/shared';
import { parseSourceCategoryQuery } from '@/lib/source-category';
import { checkSourceCategory } from '@/lib/source-category.server';
import { flushSourceHealthSearch } from '@/lib/source-health.server';
import {
  SOURCE_HEALTH_PROBE_CONCURRENCY,
  SOURCE_HEALTH_PROBE_KEYWORDS,
  SOURCE_HEALTH_PROBE_KEYWORDS_PER_RUN,
} from '@/lib/source-quality-policy';
import { isAdultSourceBlocked } from '@/lib/yellow';

export function getSourceHealthProbeKeywords(now: Date): string[] {
  const utcDay = Math.floor(now.getTime() / 86_400_000);
  const count = SOURCE_HEALTH_PROBE_KEYWORDS.length;
  const start =
    (((utcDay * SOURCE_HEALTH_PROBE_KEYWORDS_PER_RUN) % count) + count) % count;
  return Array.from(
    { length: SOURCE_HEALTH_PROBE_KEYWORDS_PER_RUN },
    (_, index) => SOURCE_HEALTH_PROBE_KEYWORDS[(start + index) % count],
  );
}

export async function probeConfiguredSources(now = new Date()): Promise<void> {
  try {
    const config = await getConfigForRead();
    const keywords = getSourceHealthProbeKeywords(now);
    await runWithConcurrency(
      config.SourceConfig.filter(
        (source) =>
          !source.disabled &&
          !isAdultSourceBlocked(source, config.SiteConfig.DisableYellowFilter),
      ).map((source) => async () => {
        for (const query of keywords) {
          try {
            await probeSourceSearch(source, query);
          } catch (error) {
            console.warn(`Source health probe failed [${source.key}]`, error);
          }
        }
      }),
      SOURCE_HEALTH_PROBE_CONCURRENCY,
    );
    const queries = new Set(
      config.CustomCategories.filter((category) => {
        if (category.type !== 'source' || category.disabled) return false;
        const binding = parseSourceCategoryQuery(category.query);
        const source = config.SourceConfig.find(
          (entry) => entry.key === binding?.sourceKey,
        );
        const adapter = source ? getSpecialSourceAdapter(source) : undefined;
        return (
          source &&
          !source.disabled &&
          !isAdultSourceBlocked(
            source,
            config.SiteConfig.DisableYellowFilter,
          ) &&
          (!adapter || !!adapter.categories)
        );
      }).map((category) => category.query),
    );
    await runWithConcurrency(
      [...queries].map((query) => async () => {
        try {
          await checkSourceCategory(query, undefined, config);
        } catch (error) {
          console.warn('Category health probe deferred', error);
        }
      }),
      CATEGORY_HEALTH_PROBE_CONCURRENCY,
    );
  } catch (error) {
    console.warn('Source health cron failed', error);
  } finally {
    try {
      await flushSourceHealthSearch();
      // The first call may only join an automatic flush; drain samples collected during it.
      await flushSourceHealthSearch();
    } catch (error) {
      console.warn('Source health cron flush failed', error);
    }
  }
}
