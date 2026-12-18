import { prepareDownloadSink } from './sink';

const browser = window as Window & { showSaveFilePicker?: jest.Mock };
afterEach(() => {
  delete browser.showSaveFilePicker;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('点击时同步打开选择器，申请写入流推迟到首片就绪', async () => {
  const writable = { write: jest.fn() };
  const createWritable = jest.fn().mockResolvedValue(writable);
  browser.showSaveFilePicker = jest.fn().mockResolvedValue({ createWritable });
  const prepared = prepareDownloadSink('视频.mp4');
  expect(browser.showSaveFilePicker).toHaveBeenCalledWith({
    suggestedName: '视频.mp4',
  });
  const factory = await prepared;
  expect(createWritable).not.toHaveBeenCalled();
  expect(await factory('视频.mp4')).toBe(writable);
});

test('取消选择文件时保留 AbortError', async () => {
  browser.showSaveFilePicker = jest
    .fn()
    .mockRejectedValue(new DOMException('取消', 'AbortError'));
  await expect(prepareDownloadSink('视频.ts')).rejects.toMatchObject({
    name: 'AbortError',
  });
});

test('内存模式按实际格式保存并释放 Blob URL，取消时不保存', async () => {
  jest.useFakeTimers();
  const create = jest.fn().mockReturnValue('blob:download');
  const revoke = jest.fn();
  const original = globalThis.URL;
  globalThis.URL = class extends original {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  };
  try {
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const factory = await prepareDownloadSink('视频.ts');
    const cancelled = await factory('视频.ts');
    await cancelled.write(Uint8Array.of(1));
    await cancelled.abort();
    expect(click).not.toHaveBeenCalled();
    const sink = await factory('视频.mp4');
    await sink.write(Uint8Array.of(1, 2));
    await sink.write(Uint8Array.of(3));
    await sink.close();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ size: 3, type: 'video/mp4' }),
    );
    expect(click.mock.instances[0]).toMatchObject({
      download: '视频.mp4',
      href: 'blob:download',
    });
    jest.runOnlyPendingTimers();
    expect(revoke).toHaveBeenCalledWith('blob:download');
  } finally {
    globalThis.URL = original;
  }
});
