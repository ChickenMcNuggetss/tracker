import { positionAt } from './cycle-timeline.service';

describe('cycle position for the selected local day', () => {
  const starts = ['2026-12-08', '2027-01-05'];
  it('uses the preceding start and the actual distance to the following one', () => {
    expect(positionAt('2026-12-07', starts, 31)).toBeNull();
    expect(positionAt('2026-12-21', starts, 31)).toMatchObject({ day: 14, span: 28 });
    expect(positionAt('2026-12-25', starts, 31)?.day).toBe(18);
    expect(positionAt('2027-01-05', starts, 31)?.day).toBe(1);
  });
  it('counts calendar days across local daylight-saving transitions', () => {
    expect(positionAt('2026-03-09', ['2026-03-07'], 28)?.day).toBe(3);
    expect(positionAt('2026-11-02', ['2026-10-31'], 28)?.day).toBe(3);
  });
  it('does not wrap an extended cycle or invent a start', () => {
    expect(positionAt('2027-02-05', starts, 28)).toMatchObject({ day: 32, span: 32 });
    expect(positionAt('2027-02-05', [], 28)).toBeNull();
    expect(positionAt('2028-03-01', ['2028-02-28'], 28)?.day).toBe(3);
  });
});
