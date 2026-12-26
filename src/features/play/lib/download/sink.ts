export interface DownloadSink {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export type DownloadSinkFactory = (
  fileName: string,
) => DownloadSink | Promise<DownloadSink>;

export function sanitizeFileBaseName(name: string): string {
  const clean = Array.from(name)
    .filter(
      (char) => char.charCodeAt(0) >= 32 && !'\\/:*?"<>|\x7f'.includes(char),
    )
    .slice(0, 100)
    .join('')
    .trim()
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) return `_${clean}`;
  return clean || '视频';
}

function memorySink(fileName: string): DownloadSink {
  const chunks: BlobPart[] = [];
  return {
    async write(chunk) {
      chunks.push(chunk);
    },
    async abort() {
      chunks.length = 0;
    },
    async close() {
      const type = fileName.endsWith('.mp4') ? 'video/mp4' : 'video/mp2t';
      const url = URL.createObjectURL(new Blob(chunks, { type }));
      chunks.length = 0;
      try {
        const link = document.createElement('a');
        link.download = fileName;
        link.href = url;
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    },
  };
}

// 点击时先选文件，线路和首片确认后才创建写入流。选择器取消原样抛出 AbortError。
export async function prepareDownloadSink(
  fileName: string,
): Promise<DownloadSinkFactory> {
  const browser = window as Window & {
    showSaveFilePicker?: (options: {
      suggestedName: string;
    }) => Promise<FileSystemFileHandle>;
  };
  if (!browser.showSaveFilePicker) return memorySink;
  const handle = await browser.showSaveFilePicker({ suggestedName: fileName });
  return () => handle.createWritable();
}
