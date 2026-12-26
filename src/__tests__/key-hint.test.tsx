import { PassThrough } from 'node:stream';
import { render } from 'ink';
import { expect, it } from 'vitest';
import { Shortcuts } from '../ui/components/ScreenChrome';

const items = ['↑↓ Select', 'Enter View logs', '/ Search', 'q Quit'];

function lines(columns: number) {
  let frame = '';
  const stdout = Object.assign(new PassThrough(), { columns, rows: 24, isTTY: true });
  stdout.on('data', data => { frame ||= data.toString(); });
  const app = render(<Shortcuts items={items} />, { stdout: stdout as never, debug: true, patchConsole: false });
  app.unmount();
  return frame.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '').split('\n').map(line => line.trimEnd()).filter(Boolean);
}

it('puts each key in brackets', () => {
  expect(lines(80)).toEqual(['[↑↓] Select  [Enter] View logs  [/] Search  [q] Quit']);
});

it('drops the brackets rather than take another line', () => {
  expect(lines(52)).toEqual(['↑↓ Select  Enter View logs  / Search  q Quit']);
});

it('keeps each key beside its action when the row has to wrap', () => {
  const wrapped = lines(24);
  expect(wrapped.length).toBeGreaterThan(1);
  for (const item of items) expect(wrapped.some(line => line.includes(item))).toBe(true);
});
