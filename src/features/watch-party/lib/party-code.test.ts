import {
  normalizePartyCode,
  PARTY_CODE_ALPHABET,
  PARTY_CODE_LENGTH,
} from './party-code';

it('短码使用 Crockford Base32，忽略空白、连字符和易混字符', () => {
  expect(PARTY_CODE_LENGTH).toBe(8);
  expect(new Set(PARTY_CODE_ALPHABET).size).toBe(32);
  expect(PARTY_CODE_ALPHABET).not.toMatch(/[ILOU]/);
  expect(normalizePartyCode(' oI-l\n2 3aZ9 ')).toBe('01123AZ9');
});
