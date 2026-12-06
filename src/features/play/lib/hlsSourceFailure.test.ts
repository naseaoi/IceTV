import { getHlsPlaybackFailureKind } from './hlsSourceFailure';

it.each([
  'manifestIncompatibleCodecsError',
  'bufferAddCodecError',
  'bufferIncompatibleCodecsError',
  'bufferAppendError',
])('编码或解码器拒收 %s 归为无法解码', (details) => {
  expect(getHlsPlaybackFailureKind({ type: 'mediaError', details })).toBe(
    'decode',
  );
});

it.each([
  [{ type: 'mediaError', details: 'fragParsingError' }, 'invalid'],
  [{ type: 'networkError', details: 'fragLoadTimeOut' }, 'timeout'],
  [{ type: 'networkError', details: 'fragLoadError' }, 'network'],
  [{ details: 'fragLoadError', response: { code: 502 } }, 'serverError'],
  [{ details: 'fragLoadError', response: { code: 404 } }, 'notFound'],
])('其余错误 %p 保持原类别 %s', (data, kind) => {
  expect(getHlsPlaybackFailureKind(data)).toBe(kind);
});
