import { expect, it } from 'vitest';
import { parseMinikubeStatus } from '../minikube/client';

it('reads stopped profiles and multiple node statuses', () => {
  const stopped = { Name: 'minikube', Host: 'Stopped' };
  const running = { Name: 'worker', Host: 'Running', APIServer: 'Running' };
  expect(parseMinikubeStatus(JSON.stringify(stopped, null, 2))).toEqual([stopped]);
  expect(parseMinikubeStatus([stopped, running].map(row => JSON.stringify(row)).join('\n')))
    .toEqual([stopped, running]);
});

it.each(['null', '', '[]', '{"data":{"message":"driver offline"}}', 'invalid'])(
  'does not fabricate a stopped profile from %j', text => {
    expect(() => parseMinikubeStatus(text)).toThrow();
  },
);
