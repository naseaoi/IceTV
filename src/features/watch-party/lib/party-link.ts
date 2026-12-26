import {
  normalizePartyCode,
  PARTY_CODE_ALPHABET,
  PARTY_CODE_LENGTH,
} from '@/features/watch-party/lib/party-code';

export const PARTY_PARAM = 'party';

const CODE_PATTERN = new RegExp(
  `^[${PARTY_CODE_ALPHABET}]{${PARTY_CODE_LENGTH}}$`,
);

/** 还原房间码；手输的大小写、连字符与易混字符会先归一。 */
export function parsePartyCode(value: string | null): string | null {
  const code = normalizePartyCode(value ?? '');
  return CODE_PATTERN.test(code) ? code : null;
}

export function buildPartyPath(code: string): string {
  return `/party/${code}`;
}

// 地址带上房间码，刷新后能回到房间；state 传 null 的原因见 replacePlayPageUrl
export function writePartyParam(code: string | null): void {
  const url = new URL(window.location.href);
  if (code) {
    url.searchParams.set(PARTY_PARAM, code);
  } else {
    if (!url.searchParams.has(PARTY_PARAM)) return;
    url.searchParams.delete(PARTY_PARAM);
  }
  window.history.replaceState(null, '', url.toString());
}
