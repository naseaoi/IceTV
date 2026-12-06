import { parseDoubanSubject } from './douban-subject';

const emptySubject = {
  rate: null,
  directors: [],
  actors: [],
  duration: '',
  region: '',
  types: [],
  episodesCount: null,
  shortComment: null,
};

describe('parseDoubanSubject', () => {
  it('normalizes the real subject abstract payload', () => {
    expect(
      parseDoubanSubject({
        r: 0,
        subject: {
          id: '35267208',
          subtype: 'Movie',
          release_year: '2023',
          title: '流浪地球2‎ (2023)',
          url: 'https://movie.douban.com/subject/35267208/',
          actors: [
            '吴京',
            '刘德华',
            '李雪健',
            '沙溢',
            '宁理',
            '王智',
            '朱颜曼滋',
            '安地',
            '王若熹 ',
            '佟丽娅',
          ],
          directors: ['郭帆'],
          types: ['科幻', '冒险', '灾难'],
          playable: true,
          rate: '8.3',
          star: 4.0,
          duration: '173分钟',
          region: '中国大陆',
          short_comment: {
            content: '“这是俄罗斯的型号，没有安全保险，只有两个扳机。”→ ★ ★ ★',
            author: '百年幻影',
          },
          episodes_count: '',
          is_tv: false,
        },
      }),
    ).toEqual({
      rate: 8.3,
      directors: ['郭帆'],
      actors: [
        '吴京',
        '刘德华',
        '李雪健',
        '沙溢',
        '宁理',
        '王智',
        '朱颜曼滋',
        '安地',
        '王若熹',
        '佟丽娅',
      ],
      duration: '173分钟',
      region: '中国大陆',
      types: ['科幻', '冒险', '灾难'],
      episodesCount: null,
      shortComment: {
        content: '“这是俄罗斯的型号，没有安全保险，只有两个扳机。”→ ★ ★ ★',
        author: '百年幻影',
      },
    });
  });

  it('filters non-string names, trims, deduplicates and drops overlong names before limiting', () => {
    const names = [
      null,
      42,
      {},
      ['名字'],
      true,
      '',
      '  ',
      '名字',
      ' 名字 ',
      '长'.repeat(41),
      '边'.repeat(40),
      ...Array.from({ length: 12 }, (_, i) => `名字${i}`),
    ];
    const subject = parseDoubanSubject({
      subject: { directors: names, actors: names, types: names },
    });
    expect(subject?.directors).toEqual(['名字', '边'.repeat(40), '名字0']);
    expect(subject?.actors).toEqual([
      '名字',
      '边'.repeat(40),
      ...Array.from({ length: 8 }, (_, i) => `名字${i}`),
    ]);
    expect(subject?.types).toEqual([
      '名字',
      '边'.repeat(40),
      '名字0',
      '名字1',
      '名字2',
      '名字3',
    ]);
  });

  it('trims and truncates text fields', () => {
    expect(
      parseDoubanSubject({
        subject: {
          duration: ` ${'时'.repeat(45)} `,
          region: ` ${'区'.repeat(45)} `,
          short_comment: {
            content: ` ${'评'.repeat(210)} `,
            author: ` ${'名'.repeat(45)} `,
          },
        },
      }),
    ).toEqual({
      ...emptySubject,
      duration: '时'.repeat(40),
      region: '区'.repeat(40),
      shortComment: { content: '评'.repeat(200), author: '名'.repeat(40) },
    });
  });

  it('defaults missing or mistyped fields', () => {
    expect(parseDoubanSubject({ subject: {} })).toEqual(emptySubject);
    expect(
      parseDoubanSubject({
        subject: {
          directors: '导演',
          actors: {},
          types: null,
          duration: 120,
          region: ['中国'],
        },
      }),
    ).toEqual(emptySubject);
  });

  it.each([
    null,
    undefined,
    {},
    'subject',
    [],
    { subject: null },
    { subject: [] },
    { subject: '电影' },
  ])('rejects a missing subject object: %p', (payload) => {
    expect(parseDoubanSubject(payload)).toBeNull();
  });

  it.each([
    undefined,
    null,
    {},
    [],
    { content: '' },
    { content: '   ', author: '作者' },
    { content: 42 },
  ])('returns null for an empty short comment: %p', (shortComment) => {
    expect(
      parseDoubanSubject({ subject: { short_comment: shortComment } })
        ?.shortComment,
    ).toBeNull();
  });

  it('keeps a comment with a missing author', () => {
    expect(
      parseDoubanSubject({
        subject: { short_comment: { content: ' 短评 ', author: 42 } },
      })?.shortComment,
    ).toEqual({ content: '短评', author: '' });
  });

  it.each([0, -1, 10.1, '11', '', ' ', '8.3abc', true, [], {}, NaN, Infinity])(
    'rejects invalid rating %p',
    (rate) => {
      expect(parseDoubanSubject({ subject: { rate } })?.rate).toBeNull();
    },
  );

  it.each([
    ['10', 10],
    [8.3, 8.3],
    [' 8.3 ', 8.3],
  ])('accepts rating %p', (rate, expected) => {
    expect(parseDoubanSubject({ subject: { rate } })?.rate).toBe(expected);
  });

  it.each([
    ['', null],
    ['40', 40],
    [40, 40],
    ['0', null],
    [-1, null],
    ['1.5', null],
    ['40集', null],
    [true, null],
    [Infinity, null],
  ])('normalizes episodes_count %p', (episodesCount, expected) => {
    expect(
      parseDoubanSubject({ subject: { episodes_count: episodesCount } })
        ?.episodesCount,
    ).toBe(expected);
  });
});
