import { contours, dayAt } from './contours';

it('maps the cardinal directions clockwise from day one', () => {
  expect(contours).toHaveLength(43);
  expect([dayAt(0,-1,28), dayAt(1,0,28), dayAt(0,1,28), dayAt(-1,0,28)]).toEqual([1,8,15,22]);
});
