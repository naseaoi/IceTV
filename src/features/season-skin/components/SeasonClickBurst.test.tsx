import { fireEvent, render } from '@testing-library/react';

import { SeasonClickBurst } from '@/features/season-skin/components/SeasonClickBurst';

let mockArt: { falling: string } | null = null;
jest.mock('@/features/season-skin/components/SeasonDecor', () => ({
  useSeasonArt: () => mockArt,
}));
let mockReduced = false;
jest.mock('@/lib/motion-dom', () => ({
  prefersReducedMotion: () => mockReduced,
}));

const animations: Animation[] = [];
const press = (target: Element, init: Record<string, unknown> = {}) => {
  // jsdom 没有 PointerEvent 的 pointerType
  const event = new MouseEvent('pointerdown', { bubbles: true, ...init });
  Object.defineProperty(event, 'pointerType', {
    value: init.pointerType ?? 'mouse',
  });
  fireEvent(target, event);
};

beforeEach(() => {
  mockArt = { falling: '/petal.svg' };
  mockReduced = false;
  animations.length = 0;
  Element.prototype.animate = jest.fn(() => {
    const animation = {} as Animation;
    animations.push(animation);
    return animation;
  });
});

it('左键点击散开花瓣，播完后移除，页面阻止冒泡也不影响', () => {
  const { container } = render(
    <>
      <button onPointerDown={(event) => event.stopPropagation()} />
      <SeasonClickBurst />
    </>,
  );
  const layer = container.querySelector('[aria-hidden]')!;
  press(container.querySelector('button')!);
  expect(layer.querySelectorAll('img').length).toBeGreaterThan(0);

  animations.forEach((animation) =>
    animation.onfinish?.({} as AnimationPlaybackEvent),
  );
  expect(layer.childElementCount).toBe(0);
});

it('触屏、右键、播放器内与减少动态效果时不触发', () => {
  const { container } = render(
    <>
      <div className='art-video-player'>
        <video />
      </div>
      <div data-player-video>
        <button>换一条线路</button>
      </div>
      <SeasonClickBurst />
    </>,
  );
  press(document.body, { pointerType: 'touch' });
  press(document.body, { button: 2 });
  press(container.querySelector('video')!);
  press(container.querySelector('button')!);
  mockReduced = true;
  press(document.body);
  expect(animations).toHaveLength(0);
});

it('皮肤关闭后不响应点击，重新开启后每次点击只触发一组', () => {
  const { container, rerender } = render(<SeasonClickBurst />);
  press(document.body);
  const perClick = animations.length;
  expect(perClick).toBeGreaterThan(0);

  mockArt = null;
  rerender(<SeasonClickBurst />);
  press(document.body);
  expect(container).toBeEmptyDOMElement();
  expect(animations).toHaveLength(perClick);

  mockArt = { falling: '/petal.svg' };
  rerender(<SeasonClickBurst />);
  press(document.body);
  expect(animations).toHaveLength(perClick * 2);
});
