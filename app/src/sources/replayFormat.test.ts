import { describe, expect, it } from 'vitest';
import { parseSensorsJsonl, toJsonl } from './replayFormat';

const log = `{"kind":"geo","t":10500.0,"lat":12.97191,"lon":77.59366,"speedKmh":42.5,"accuracyM":6,"heading":81}
{"kind":"motion","t":10433.2,"acc":[0.12,-0.03,0.41],"accG":[0.15,9.71,0.52],"gyro":[0.4,-1.2,0.1]}

`;

describe('replay sensors.jsonl', () => {
  it('parses the spec example, sorts by time and applies the offset', () => {
    const s = parseSensorsJsonl(log, 100);
    expect(s.map((x) => x.kind)).toEqual(['motion', 'geo']);
    expect(s[0].t).toBeCloseTo(10533.2, 6);
    expect(s[1]).toMatchObject({ speedKmh: 42.5, accuracyM: 6 });
  });
  it('round-trips through toJsonl', () => {
    const s = parseSensorsJsonl(log);
    expect(parseSensorsJsonl(toJsonl(s))).toEqual(s);
  });
  it('reports the bad line', () => {
    expect(() => parseSensorsJsonl('{"kind":"geo"}\nnot json')).toThrow(/line 2/);
  });
});
