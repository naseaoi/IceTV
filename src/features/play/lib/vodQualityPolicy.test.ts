import { resolveVodQualityPolicy } from '@/features/play/lib/vodQualityPolicy';

describe('VOD quality policy', () => {
  it('configures xigua quality behavior', () => {
    expect(resolveVodQualityPolicy('xigua')).toEqual({
      defaultHeight: 720,
      autoStartHeight: 720,
      autoMinHeight: 360,
      autoMaxHeight: 720,
      allowFailureDowngrade: true,
      preserveManualSelectionOnFailure: true,
    });
  });

  it('leaves sources without a profile on native ABR with failure downgrade', () => {
    expect(resolveVodQualityPolicy('other')).toEqual({
      allowFailureDowngrade: true,
    });
  });
});
