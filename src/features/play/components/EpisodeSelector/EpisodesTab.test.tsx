import { fireEvent, render, screen } from '@testing-library/react';

import {
  buildEpisodePages,
  EpisodesTab,
} from '@/features/play/components/EpisodeSelector/EpisodesTab';

describe('EpisodesTab', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: jest.fn(),
    });
  });

  it('keeps group counts and title-dependent column spans identical while loading', () => {
    const props = {
      totalEpisodes: 4,
      episodes_titles: ['简中01', '简中02', '特别篇漫长的剧集标题', '繁中02'],
      episodesPerPage: 50,
      value: 3,
      episodeGroups: [
        { label: '简中', count: 2 },
        { label: '繁中', count: 2 },
      ],
    };
    const { container, rerender } = render(<EpisodesTab {...props} loading />);
    const loadingButtons = Array.from(container.querySelectorAll('button'));
    expect(loadingButtons).toHaveLength(4);
    expect(loadingButtons.every((button) => button.disabled)).toBe(true);
    const widths = loadingButtons.map((button) => button.getAttribute('style'));
    rerender(<EpisodesTab {...props} />);
    const readyButtons = Array.from(container.querySelectorAll('button'));
    expect(readyButtons).toHaveLength(loadingButtons.length);
    expect(readyButtons.map((button) => button.getAttribute('style'))).toEqual(
      widths,
    );
    expect(container.querySelector('[data-play-episodes-skeleton]')).toBeNull();
  });

  it('marks finished and partly watched episodes', () => {
    render(
      <EpisodesTab
        totalEpisodes={3}
        episodes_titles={['第1集', '第2集', '第3集']}
        episodesPerPage={50}
        value={3}
        episodeProgress={[
          { finished: true, ratio: 1 },
          { finished: false, ratio: 0.36 },
          null,
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: /^1\s*已看完$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^2\s*看到 36%$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '3' })).toBeTruthy();
  });

  it('shows one movie slot without fabricated pagination', () => {
    const { container } = render(
      <EpisodesTab
        loading
        totalEpisodes={1}
        episodes_titles={[]}
        episodesPerPage={50}
        value={1}
      />,
    );
    expect(container.querySelectorAll('button')).toHaveLength(1);
  });

  it('切换分组时只更新选集目录', () => {
    const onChange = jest.fn();
    render(
      <EpisodesTab
        totalEpisodes={4}
        episodes_titles={['繁中01', '繁中02', '简中01', '简中02']}
        episodesPerPage={50}
        value={1}
        onChange={onChange}
        episodeGroups={[
          { label: '繁中', count: 2 },
          { label: '简中', count: 2 },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '简中' }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTitle('简中01')).toBeInTheDocument();
    expect(screen.queryByTitle('繁中01')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle('简中01'));
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it('无标题分组剧集的兜底文案与提示使用组内集号，分组总数不符时按无分组分页', () => {
    const onChange = jest.fn();
    render(
      <EpisodesTab
        totalEpisodes={4}
        episodes_titles={[]}
        episodesPerPage={50}
        value={3}
        onChange={onChange}
        episodeGroups={[
          { label: '线路1', count: 2 },
          { label: '线路2', count: 2 },
        ]}
      />,
    );

    const ep1Button = screen.getByTitle('第 1 集');
    const ep2Button = screen.getByTitle('第 2 集');
    expect(ep1Button).toHaveTextContent('1');
    expect(ep2Button).toHaveTextContent('2');
    fireEvent.click(ep2Button);
    expect(onChange).toHaveBeenCalledWith(3);

    // 分组总数与剧集数不符，或含非正集数分组，按无分组处理
    expect(
      buildEpisodePages(6, 50, [
        { label: '线路1', count: 2 },
        { label: '线路2', count: 2 },
      ]),
    ).toEqual([{ label: '1-6', start: 1, end: 6 }]);
    expect(
      buildEpisodePages(2, 50, [
        { label: '线路1', count: 2 },
        { label: '线路2', count: 0 },
      ]),
    ).toEqual([{ label: '1-2', start: 1, end: 2 }]);
  });
});
