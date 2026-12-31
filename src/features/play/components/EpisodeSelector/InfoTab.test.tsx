import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { InfoTab } from '@/features/play/components/EpisodeSelector/InfoTab';

jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => (
    <div data-testid='detail-cover' aria-label={alt} />
  ),
}));

jest.mock('@/components/FavoriteHeartButton', () => ({
  FavoriteHeartButton: ({ label }: { label?: string }) => (
    <button type='button'>{label}</button>
  ),
}));

jest.mock(
  '@/features/play/components/EpisodeSelector/FollowedOpinions',
  () => ({
    FollowedOpinionsButton: () => null,
  }),
);

// jsdom 无排版，按行高给出标题高度模拟折行
function mockTitleLines(lines: number) {
  jest
    .spyOn(HTMLHeadingElement.prototype, 'clientHeight', 'get')
    .mockReturnValue(lines * 24);
  const getComputedStyle = window.getComputedStyle;
  jest
    .spyOn(window, 'getComputedStyle')
    .mockImplementation((element, pseudo) =>
      element instanceof HTMLHeadingElement
        ? ({ lineHeight: '24px' } as CSSStyleDeclaration)
        : getComputedStyle(element, pseudo),
    );
}

afterEach(() => jest.restoreAllMocks());

describe('InfoTab', () => {
  it('点播详情使用统一封面组件', () => {
    render(
      <InfoTab
        videoTitle='测试影片'
        detail={null}
        videoYear='2026'
        favorited={false}
        onToggleFavorite={jest.fn()}
        videoCover='/poster.webp'
        videoDoubanId={0}
      />,
    );

    expect(screen.getByTestId('detail-cover')).toBeInTheDocument();
  });

  it('头部按站内、豆瓣、暂无的顺序展示评分', () => {
    const props = {
      videoTitle: '测试影片',
      detail: null,
      videoYear: '2026',
      favorited: false,
      onToggleFavorite: jest.fn(),
      videoCover: '/poster.webp',
      videoDoubanId: 0,
    };
    const { rerender } = render(
      <InfoTab {...props} rating={{ kind: 'site', average: 8.6, count: 12 }} />,
    );
    expect(screen.getByText('8.6')).toBeInTheDocument();
    expect(screen.getByText('12 人评分')).toBeInTheDocument();

    rerender(<InfoTab {...props} rating={{ kind: 'douban', average: 9.4 }} />);
    expect(screen.getByText('9.4')).toBeInTheDocument();
    expect(screen.getByText('豆瓣评分')).toBeInTheDocument();

    rerender(<InfoTab {...props} rating={{ kind: 'none' }} />);
    expect(screen.getByText('暂无评分')).toBeInTheDocument();

    rerender(<InfoTab {...props} rating={null} />);
    expect(screen.queryByText('暂无评分')).not.toBeInTheDocument();
  });

  it('移动端详情滚动时更新上下柔和边缘', async () => {
    const { container } = render(
      <InfoTab
        videoTitle='测试影片'
        detail={{ desc: '测试简介' } as never}
        videoYear='2026'
        favorited={false}
        onToggleFavorite={jest.fn()}
        videoCover='/poster.webp'
        videoDoubanId={0}
        layout='mobile'
      />,
    );
    const panel = container.querySelector('[data-play-detail-scroll-panel]');
    expect(panel).not.toBeNull();
    Object.defineProperties(panel!, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 500 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });

    fireEvent.scroll(panel!);
    await waitFor(() =>
      expect(panel).toHaveAttribute('data-bottom-fade', 'true'),
    );
    expect(panel).toHaveAttribute('data-top-fade', 'false');

    panel!.scrollTop = 100;
    fireEvent.scroll(panel!);
    await waitFor(() => expect(panel).toHaveAttribute('data-top-fade', 'true'));
    expect(panel).toHaveStyle({
      maskImage:
        'linear-gradient(to bottom, transparent 0, #000 2rem, #000 calc(100% - 2rem), transparent 100%)',
    });

    panel!.scrollTop = 300;
    fireEvent.scroll(panel!);
    await waitFor(() =>
      expect(panel).toHaveAttribute('data-bottom-fade', 'false'),
    );
  });

  const doubanSubject = {
    rate: 8.3,
    directors: ['郭帆'],
    actors: ['吴京', '刘德华', '李雪健', '沙溢', '宁理', '王智', '朱颜曼滋'],
    duration: '173分钟',
    region: '中国大陆',
    types: ['科幻', '冒险'],
    episodesCount: null,
    shortComment: { content: '“这是一条短评” → ★ ★ ★ ★', author: '影迷' },
  };
  const baseProps = {
    videoTitle: '测试影片',
    videoYear: '2026',
    favorited: false,
    onToggleFavorite: jest.fn(),
    videoCover: '/poster.webp',
    videoDoubanId: 123,
  };

  it('用豆瓣摘要补充地区、片长、类型、演职员与短评', () => {
    render(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='desktop'
        douban={doubanSubject}
        showShortComment
      />,
    );

    // 单行标题：年份地区一行，片长与豆瓣入口一行
    expect(screen.getByText('2026 · 中国大陆')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '豆瓣' }).parentElement,
    ).toHaveTextContent('173分钟 · 豆瓣');
    expect(screen.getByRole('list', { name: '类型' })).toHaveTextContent(
      '科幻冒险',
    );
    expect(screen.getByText('郭帆')).toBeInTheDocument();
    // 主演最多展示 6 位
    expect(
      screen.getByText('吴京 / 刘德华 / 李雪健 / 沙溢 / 宁理 / 王智'),
    ).toBeInTheDocument();
    // 短评去掉首尾引号与末尾星级
    expect(screen.getByText('这是一条短评')).toBeInTheDocument();
  });

  it('单行标题只在片长行提供豆瓣入口', () => {
    mockTitleLines(1);
    render(
      <InfoTab
        {...baseProps}
        detail={null}
        rating={{ kind: 'douban', average: 8.3 }}
      />,
    );
    expect(screen.getByText('豆瓣评分').closest('a')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('标题折成两行时片长并入年份地区行', () => {
    mockTitleLines(2);
    render(<InfoTab {...baseProps} detail={null} douban={doubanSubject} />);
    expect(screen.getByText('2026 · 中国大陆').parentElement).toHaveTextContent(
      '2026 · 中国大陆 · 173分钟',
    );
  });

  it.each(['mobile', 'desktop'] as const)(
    '%s 收藏按钮在操作行而不在封面内',
    (layout) => {
      const { container } = render(
        <InfoTab
          {...baseProps}
          detail={null}
          layout={layout}
          onOpenReview={jest.fn()}
        />,
      );
      const favorite = screen.getByRole('button', { name: '收藏' });
      expect(
        container.querySelector('[data-play-detail-cover]'),
      ).not.toContainElement(favorite);
      const reviewButton = screen.getByRole('button', {
        name: layout === 'desktop' ? '写评价' : '评价',
      });
      expect(favorite.parentElement).toContainElement(reviewButton);
      expect(reviewButton).toHaveTextContent('评价');
    },
  );

  it('评价按钮在不同端和评价状态下保持一致的文案与无障碍标签', () => {
    const baseReview = {
      title_norm: '测试影片',
      year: '2026',
      title: '测试影片',
      cover: '',
      douban_id: 123,
      rating: null as number | null,
      content: '不错',
      is_public: false,
      source_key: 'a+1',
      created_at: 1,
      updated_at: 1,
    };

    const { rerender } = render(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='mobile'
        myReview={null}
        onOpenReview={jest.fn()}
      />,
    );
    let btn = screen.getByRole('button', { name: '评价' });
    expect(btn).toHaveAttribute('title', '评价');
    expect(btn).toHaveTextContent('评价');

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='mobile'
        myReview={baseReview}
        onOpenReview={jest.fn()}
      />,
    );
    btn = screen.getByRole('button', { name: '我的评价' });
    expect(btn).toHaveAttribute('title', '我的评价');
    expect(btn).toHaveTextContent('已评价');

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='mobile'
        myReview={{ ...baseReview, rating: 8.5 }}
        onOpenReview={jest.fn()}
      />,
    );
    btn = screen.getByRole('button', { name: '我的评价' });
    expect(btn).toHaveAttribute('title', '我的评价');
    expect(btn).toHaveTextContent('我的 8.5');

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='desktop'
        myReview={null}
        onOpenReview={jest.fn()}
      />,
    );
    btn = screen.getByRole('button', { name: '写评价' });
    expect(btn).toHaveAttribute('title', '写评价');
    expect(btn).toHaveTextContent('评价');

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='desktop'
        myReview={baseReview}
        onOpenReview={jest.fn()}
      />,
    );
    btn = screen.getByRole('button', { name: '编辑我的评价' });
    expect(btn).toHaveAttribute('title', '编辑我的评价');
    expect(btn).toHaveTextContent('已评价');

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='desktop'
        myReview={{ ...baseReview, rating: 8.5 }}
        onOpenReview={jest.fn()}
      />,
    );
    btn = screen.getByRole('button', { name: '编辑我的评价' });
    expect(btn).toHaveAttribute('title', '编辑我的评价');
    expect(btn).toHaveTextContent('我的 8.5');
  });

  it('标题折行后豆瓣评分可点击跳转，其他评分状态保留独立的豆瓣入口', () => {
    mockTitleLines(2);
    const href = 'https://movie.douban.com/subject/123';
    const { rerender } = render(
      <InfoTab
        {...baseProps}
        detail={null}
        rating={{ kind: 'douban', average: 8.3 }}
      />,
    );
    expect(screen.getByRole('link', { name: /豆瓣评分/ })).toHaveAttribute(
      'href',
      href,
    );

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        rating={{ kind: 'site', average: 8.6, count: 12 }}
      />,
    );
    expect(screen.getByText('12 人')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '豆瓣' })).toHaveAttribute(
      'href',
      href,
    );

    rerender(
      <InfoTab {...baseProps} detail={null} rating={{ kind: 'none' }} />,
    );
    expect(screen.getByRole('link', { name: '豆瓣' })).toHaveAttribute(
      'href',
      href,
    );
  });

  it('源站类型优先于豆瓣类型，未要求时不展示短评', () => {
    render(
      <InfoTab
        {...baseProps}
        detail={{ class: '动作,犯罪' } as never}
        layout='desktop'
        douban={doubanSubject}
      />,
    );

    expect(screen.getByRole('list', { name: '类型' })).toHaveTextContent(
      '动作犯罪',
    );
    expect(screen.queryByText('这是一条短评')).not.toBeInTheDocument();
  });

  it('豆瓣摘要加载中显示演职员骨架，无豆瓣 ID 时不显示', () => {
    const { container, rerender } = render(
      <InfoTab {...baseProps} detail={null} douban={undefined} />,
    );
    expect(container.querySelector('dl')).toBeNull();
    expect(container.querySelector('.skeleton')).not.toBeNull();

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        videoDoubanId={0}
        douban={undefined}
      />,
    );
    expect(container.querySelector('.skeleton')).toBeNull();
  });

  it('桌面端带选集时长简介折叠，可展开全文', () => {
    const longDesc = '很长的简介'.repeat(30);
    const { rerender } = render(
      <InfoTab
        {...baseProps}
        detail={{ desc: longDesc } as never}
        layout='desktop'
        withEpisodes
      />,
    );
    const toggle = screen.getByRole('button', { name: '展开全文' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <InfoTab
        {...baseProps}
        detail={{ desc: longDesc } as never}
        layout='desktop'
      />,
    );
    expect(
      screen.queryByRole('button', { name: /展开全文|收起/ }),
    ).not.toBeInTheDocument();
  });

  it('桌面端提供一起看入口且达到 3 个操作时切为纯图标模式，移动端不重复显示', () => {
    const onCreateWatchParty = jest.fn();
    const { rerender } = render(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='desktop'
        onOpenReview={jest.fn()}
        onCreateWatchParty={onCreateWatchParty}
      />,
    );

    const watchBtn = screen.getByRole('button', { name: '一起看' });
    expect(watchBtn).toHaveAttribute('title', '一起看');
    // 收藏 + 写评价 + 一起看 = 3 个，切为纯图标模式，按钮内不含文字「一起看」
    expect(watchBtn).toHaveTextContent('');
    fireEvent.click(watchBtn);
    expect(onCreateWatchParty).toHaveBeenCalledTimes(1);

    rerender(
      <InfoTab
        {...baseProps}
        detail={null}
        layout='mobile'
        onOpenReview={jest.fn()}
        onCreateWatchParty={onCreateWatchParty}
      />,
    );
    expect(screen.queryByRole('button', { name: '一起看' })).toBeNull();
  });
});
