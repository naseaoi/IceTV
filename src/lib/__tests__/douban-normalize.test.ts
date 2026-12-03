import {
  type DoubanCategoryApiResponse,
  normalizeDoubanCategoryItems,
  normalizeDoubanListSubjects,
  normalizeDoubanRecommendItems,
} from '../douban-normalize';

describe('douban normalizers', () => {
  it('normalizes recent hot category items', () => {
    expect(
      normalizeDoubanCategoryItems([
        {
          id: '1',
          title: '动画',
          card_subtitle: '2026 / 日本',
          pic: { normal: 'normal.jpg', large: 'large.jpg' },
          rating: { value: 8.6 },
        },
      ]),
    ).toEqual([
      {
        id: '1',
        title: '动画',
        poster: 'normal.jpg',
        rate: '8.6',
        year: '2026',
      },
    ]);
  });

  it('skips category entries without a subject identity and keeps the first occurrence of each id', () => {
    const items = [
      { id: '1', title: '同名作品', card_subtitle: '2026' },
      {},
      null,
      { id: '', title: '空 ID' },
      { id: ' ', title: '空白 ID' },
      { id: 2, title: '非法 ID' },
      { id: '3' },
      { id: '4', title: ' ' },
      { id: '5', title: 5 },
      { id: '1', title: '重复作品' },
      { id: '6', title: '同名作品', card_subtitle: '2025' },
    ] as DoubanCategoryApiResponse['items'];

    expect(normalizeDoubanCategoryItems(items)).toEqual([
      { id: '1', title: '同名作品', poster: '', rate: '', year: '2026' },
      { id: '6', title: '同名作品', poster: '', rate: '', year: '2025' },
    ]);
  });

  it('normalizes list subjects', () => {
    expect(
      normalizeDoubanListSubjects([
        {
          id: '2',
          title: '电影',
          cover: 'cover.jpg',
          rate: '7.8',
          card_subtitle: '2025 / 剧情',
        },
      ]),
    ).toEqual([
      {
        id: '2',
        title: '电影',
        poster: 'cover.jpg',
        rate: '7.8',
        year: '2025',
      },
    ]);
  });

  it('normalizes recommend items and filters unsupported types', () => {
    expect(
      normalizeDoubanRecommendItems([
        {
          id: '3',
          title: '剧集',
          year: '2024',
          type: 'tv',
          pic: { large: 'large.jpg' },
          rating: { value: 9.1 },
        },
        {
          id: '4',
          title: '图书',
          year: '2024',
          type: 'book',
          pic: { normal: 'book.jpg' },
          rating: { value: 9.5 },
        },
      ]),
    ).toEqual([
      {
        id: '3',
        title: '剧集',
        poster: 'large.jpg',
        rate: '9.1',
        year: '2024',
      },
    ]);
  });
});
