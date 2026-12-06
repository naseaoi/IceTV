import type { IStorage } from '@/lib/types';

export async function assertSourceRoutePhases(storage: IStorage) {
  for (const routeMode of ['browser', 'server'] as const) {
    for (const phase of ['primary', 'fallback'] as const) {
      await storage.recordSourceRouteStat({
        source: 'phases',
        routeMode,
        phase,
        success: phase === 'primary',
        eventAt: Date.UTC(2026, 0, 10),
      });
    }
  }
  const rows = await storage.getSourceRouteStats('2026-01-10');
  expect(rows.filter((row) => row.source === 'phases')).toHaveLength(4);
  for (const routeMode of ['browser', 'server'] as const) {
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          source: 'phases',
          routeMode,
          phase: 'primary',
          successCount: 1,
          failureCount: 0,
        },
        {
          source: 'phases',
          routeMode,
          phase: 'fallback',
          successCount: 0,
          failureCount: 1,
        },
      ]),
    );
  }
  expect(
    (await storage.getAllSourceRouteStatBuckets())
      .filter((row) => row.source === 'phases')
      .map((row) => row.routeMode)
      .sort(),
  ).toEqual(['browser-fb-v3', 'browser-v3', 'server-fb-v3', 'server-v3']);
}

export async function assertSourceSmoothness(storage: IStorage) {
  const delta = {
    source: 'smooth-a',
    bucketDate: '2026-01-02',
    reporter: 'r1',
    routeMode: 'browser' as const,
    mediaType: 'hls' as const,
    watchMs: 300_000,
    stallMs: 2000,
    stallCount: 1,
    unknownMs: 500,
  };
  await storage.recordSourceSmoothReport(delta);
  await storage.recordSourceSmoothReport(delta);
  await storage.recordSourceSmoothReport({ ...delta, routeMode: 'server' });
  await storage.recordSourceSmoothReport({ ...delta, mediaType: 'mp4' });
  await storage.recordSourceSmoothReport({ ...delta, reporter: 'r2' });
  await storage.recordSourceSmoothReport({
    ...delta,
    bucketDate: '2026-01-03',
  });
  await storage.recordSourceSmoothReport({ ...delta, source: 'smooth-b' });
  await storage.recordSourceSmoothReport({
    ...delta,
    bucketDate: '2026-01-01',
  });
  const daily = await storage.getSourceSmoothReporterDaily('2026-01-02');
  expect(daily).toEqual([
    {
      source: 'smooth-a',
      bucketDate: '2026-01-02',
      reporter: 'r1',
      watchMs: 1_200_000,
      stallMs: 8000,
      stallCount: 4,
    },
    {
      source: 'smooth-a',
      bucketDate: '2026-01-02',
      reporter: 'r2',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
    },
    {
      source: 'smooth-b',
      bucketDate: '2026-01-02',
      reporter: 'r1',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
    },
    {
      source: 'smooth-a',
      bucketDate: '2026-01-03',
      reporter: 'r1',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
    },
  ]);
  const breakdown = await storage.getSourceSmoothBreakdown('2026-01-02');
  expect(breakdown).toEqual([
    {
      source: 'smooth-a',
      routeMode: 'browser',
      mediaType: 'hls',
      watchMs: 1_200_000,
      stallMs: 8000,
      stallCount: 4,
      unknownMs: 2000,
      reporterDays: 3,
    },
    {
      source: 'smooth-a',
      routeMode: 'browser',
      mediaType: 'mp4',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
      unknownMs: 500,
      reporterDays: 1,
    },
    {
      source: 'smooth-a',
      routeMode: 'server',
      mediaType: 'hls',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
      unknownMs: 500,
      reporterDays: 1,
    },
    {
      source: 'smooth-b',
      routeMode: 'browser',
      mediaType: 'hls',
      watchMs: 300_000,
      stallMs: 2000,
      stallCount: 1,
      unknownMs: 500,
      reporterDays: 1,
    },
  ]);
  await storage.purgeSourceHealthBefore('2026-01-02');
  expect(await storage.getSourceSmoothReporterDaily('2020-01-01')).toEqual(
    daily,
  );
  expect(await storage.getSourceSmoothBreakdown('2020-01-01')).toEqual(
    breakdown,
  );
  await storage.purgeSourceHealthBefore('2026-01-04');
  expect(await storage.getSourceSmoothReporterDaily('2020-01-01')).toEqual([]);
  expect(await storage.getSourceSmoothBreakdown('2020-01-01')).toEqual([]);
}

export async function assertSourceProxyFailures(storage: IStorage) {
  await storage.recordSourceProxyFailureBatch([]);
  await storage.recordSourceProxyFailureBatch([
    {
      source: 'failure-a',
      bucketDate: '2026-01-01',
      reason: 'http-403',
      failureCount: 99,
    },
    {
      source: 'failure-a',
      bucketDate: '2026-01-02',
      reason: 'http-403',
      failureCount: 2,
    },
    {
      source: 'failure-a',
      bucketDate: '2026-01-03',
      reason: 'http-403',
      failureCount: 3,
    },
    {
      source: 'failure-a',
      bucketDate: '2026-01-02',
      reason: 'timeout',
      failureCount: 1,
    },
    {
      source: 'failure-b',
      bucketDate: '2026-01-02',
      reason: 'connection',
      failureCount: 4,
    },
  ]);
  await storage.recordSourceProxyFailureBatch([
    {
      source: 'failure-a',
      bucketDate: '2026-01-02',
      reason: 'http-403',
      failureCount: 1,
    },
  ]);
  const expected = [
    { source: 'failure-a', reason: 'http-403', failureCount: 6 },
    { source: 'failure-a', reason: 'timeout', failureCount: 1 },
    { source: 'failure-b', reason: 'connection', failureCount: 4 },
  ];
  expect(await storage.getSourceProxyFailures('2026-01-02')).toEqual(expected);
  await storage.purgeSourceProxyFailuresBefore('2026-01-02');
  expect(await storage.getSourceProxyFailures('2020-01-01')).toEqual(expected);
  await storage.purgeSourceProxyFailuresBefore('2026-01-04');
  expect(await storage.getSourceProxyFailures('2020-01-01')).toEqual([]);
}

export async function assertSourcePlayProbePrecedence(storage: IStorage) {
  // 独立源覆盖全部非空组合，验证窗口、每日与最近成功日的同一优先级。
  for (let mask = 1; mask < 16; mask++) {
    const source = `probe-priority-${mask}`;
    const outcomes = [
      { probe: false, success: true },
      { probe: false, success: false },
      { probe: true, success: true },
      { probe: true, success: false },
    ];
    for (let i = 0; i < outcomes.length; i++) {
      if (mask & (1 << i)) {
        for (let repeat = 0; repeat < 2; repeat++)
          await storage.recordSourcePlayReport({
            source,
            bucketDate: '2026-01-10',
            reporter: 'viewer',
            ...outcomes[i],
          });
      }
    }
    const success = Boolean(mask & 1) || (!(mask & 2) && Boolean(mask & 4));
    const counts = {
      successReporterDays: Number(success),
      failureReporterDays: Number(!success),
    };
    expect(
      (await storage.getSourcePlayReporterSummary('2026-01-10')).find(
        (row) => row.source === source,
      ),
    ).toEqual({
      source,
      ...counts,
      lastSuccessDate: success ? '2026-01-10' : null,
    });
    expect(
      (await storage.getSourcePlayReporterDaily('2026-01-10')).find(
        (row) => row.source === source,
      ),
    ).toEqual({
      source,
      bucketDate: '2026-01-10',
      ...counts,
    });
  }
  const report = {
    source: 'probe-then-play',
    bucketDate: '2026-01-10',
    reporter: 'viewer',
  };
  await storage.recordSourcePlayReport({
    ...report,
    probe: true,
    success: true,
  });
  await storage.recordSourcePlayReport({ ...report, success: false });
  expect(
    (await storage.getSourcePlayReporterSummary('2026-01-10')).find(
      (row) => row.source === report.source,
    ),
  ).toMatchObject({
    successReporterDays: 0,
    failureReporterDays: 1,
    lastSuccessDate: null,
  });
  await storage.recordSourcePlayReport({ ...report, success: true });
  expect(
    (await storage.getSourcePlayReporterSummary('2026-01-10')).find(
      (row) => row.source === report.source,
    ),
  ).toMatchObject({
    successReporterDays: 1,
    failureReporterDays: 0,
    lastSuccessDate: report.bucketDate,
  });
}

export async function assertSourcePlayFailures(storage: IStorage) {
  const base = {
    source: 'play-failure',
    bucketDate: '2026-01-02',
    stage: 'detail' as const,
    kind: 'timeout' as const,
    probe: false,
    failureCount: 2,
  };
  await storage.recordSourcePlayFailureBatch([]);
  await storage.recordSourcePlayFailureBatch([
    base,
    { ...base, bucketDate: '2026-01-01', failureCount: 99 },
    { ...base, bucketDate: '2026-01-03', failureCount: 3 },
    { ...base, source: 'PLAY-FAILURE' },
    { ...base, stage: 'media' },
    { ...base, kind: 'network' },
    { ...base, probe: true },
  ]);
  await storage.recordSourcePlayFailureBatch([{ ...base, failureCount: 1 }]);
  const item = {
    source: base.source,
    stage: base.stage,
    kind: base.kind,
    probe: base.probe,
    failureCount: base.failureCount,
  };
  const expected = [
    { ...item, failureCount: 6 },
    { ...item, source: 'PLAY-FAILURE' },
    { ...item, stage: 'media' },
    { ...item, kind: 'network' },
    { ...item, probe: true },
  ];
  const rows = await storage.getSourcePlayFailures('2026-01-02');
  expect(rows).toHaveLength(expected.length);
  expect(rows).toEqual(expect.arrayContaining(expected));
  await storage.purgeSourcePlayFailuresBefore('2026-01-02');
  expect(await storage.getSourcePlayFailures('2020-01-01')).toEqual(rows);
  await storage.purgeSourcePlayFailuresBefore('2026-01-04');
  expect(await storage.getSourcePlayFailures('2020-01-01')).toEqual([]);
}
