import { fireEvent, render, screen } from '@testing-library/react';

import Select from './Select';

const options = [
  { value: 'a', label: '选项 A' },
  { value: 'b', label: '选项 B' },
];

it('点击关联的标签不展开下拉，只有点击触发器才展开', () => {
  render(
    <>
      <label htmlFor='field'>设置项</label>
      <Select id='field' value='a' onChange={jest.fn()} options={options} />
    </>,
  );
  const trigger = screen.getByRole('button', { name: '设置项' });

  fireEvent.click(screen.getByText('设置项'));
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('listbox')).toBeInTheDocument();
});
