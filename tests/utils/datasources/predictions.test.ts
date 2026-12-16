import { addFormatInput, getIntervalVariations, newDataToObject, removeFormatOutput } from 'utils/datasources/predictions';
import { IData, IFormat, ITag, IntervalTypeEnum, TagValueType } from 'utils/types';

/** Regression tests: they pin the CURRENT single instant behaviour documented in the README. */
const format = (input: string, output = '$output'): IFormat => ({ id: 'f', input, output });

describe('addFormatInput (single instant)', () => {
    it('returns raw JSON without format', async () => {
        expect(await addFormatInput([{ A: [1], B: [2] }], false, false)).toBe('[[1,2]]');
    });

    it('[$input] with one collection', async () => {
        expect(await addFormatInput([{ A: [0.43], B: [0.23], C: [0.1] }], false, false, format('[$input]'))).toBe('[[0.43,0.23,0.1]]');
    });

    it('[$input] with two collections', async () => {
        const body = await addFormatInput([{ A: [0.43], B: [0.23] }, { A: [0.35], B: [0.33] }], false, false, format('[$input]'));
        expect(body).toBe('[[0.43,0.23],[0.35,0.33]]');
    });

    it('[$input] with list values', async () => {
        const body = await addFormatInput([{ A: [1, 2], B: [3, 4] }], true, false, format('[$input]'));
        expect(body).toBe('[[[1,2],[3,4]]]');
    });

    it('advanced $each / $tag-each example', async () => {
        const template = `{
  "service": "my-model-v1",
  "instances": [
    $each
      {
      $tag-each
        $tag : [$input]
      $tag-end-each
      }
    $end-each
  ]
}`;
        const body = await addFormatInput([{ TagA: [1, 2], TagB: [3, 4] }, { TagA: [5, 6], TagB: [7, 8] }], true, false, format(template));
        expect(JSON.parse(body)).toEqual({
            service: 'my-model-v1',
            instances: [{ TagA: [1, 2], TagB: [3, 4] }, { TagA: [5, 6], TagB: [7, 8] }],
        });
    });
});

describe('removeFormatOutput (single instant)', () => {
    it('extracts predictions between the prefix and suffix', () => {
        const out = format('', '{ "model_id": "v2", "predictions": [$output] }');
        expect(removeFormatOutput('{ "model_id": "v2", "predictions": [0.75, 0.82] }', out)).toEqual([0.75, 0.82]);
    });

    it('parses a plain number without format', () => {
        expect(removeFormatOutput('3.5')).toEqual([3.5]);
    });
});

describe('newDataToObject with tag limits (single instant)', () => {
  const data = (d: Partial<IData>): IData[] => [{ id: 'A', ...d }];

  it('clamps each element of a list tag after the proportional scaling', () => {
    const tags: ITag[] = [{ id: 'A', min: 0, max: 10 }];
    const res = newDataToObject(data({ raw_values: [2, 8], new_value: '9' }), false, 1, tags);
    expect(res.A[0]).toBeCloseTo(3.6);
    expect(res.A[1]).toBe(10);
  });

  it('clamps and snaps a typed value without raw values', () => {
    const tags: ITag[] = [{ id: 'A', min: 0, max: 10, valueStep: 0.5 }];
    expect(newDataToObject(data({ new_value: '3.3' }), false, 2, tags).A).toEqual([3.5, 3.5]);
    expect(newDataToObject(data({ new_value: '50' }), false, 1, tags).A).toEqual([10]);
  });

  it('sets every element of a binary list tag to the chosen value', () => {
    const tags: ITag[] = [{ id: 'A', valueType: TagValueType.Binary, binaryOptions: [{ value: 0 }, { value: 1 }] }];
    expect(newDataToObject(data({ raw_values: [0, 1, 0], new_value: '1' }), false, 1, tags).A).toEqual([1, 1, 1]);
  });

  it('keeps the same behaviour without constraints or without tags', () => {
    const d = data({ raw_values: [2, 8], new_value: '9' });
    const expected = newDataToObject(d, false, 1);
    expect(newDataToObject(d, false, 1, [{ id: 'A' }])).toEqual(expected);
    expect(newDataToObject(d, false, 1, [])).toEqual(expected);
  });
});

describe('getIntervalVariations', () => {
  const units = IntervalTypeEnum.units;

  it('does not alter tags without limits', () => {
    const { variations, adjustedCount } = getIntervalVariations({ id: 'A' }, [10], [-5, 0, 5], units);
    expect(variations).toEqual([{ variation: -5, values: [5] }, { variation: 0, values: [10] }, { variation: 5, values: [15] }]);
    expect(adjustedCount).toBe(0);
  });

  it('clamps points and merges the ones with the same value', () => {
    const { variations, adjustedCount } = getIntervalVariations({ id: 'A', max: 12 }, [10], [0, 1, 2, 3, 4], units);
    expect(variations.map((v) => v.variation)).toEqual([0, 1, 2]);
    expect(variations.map((v) => v.values[0])).toEqual([10, 11, 12]);
    expect(adjustedCount).toBe(2);
  });

  it('works in percentage mode and clamps each element of a list', () => {
    const { variations, adjustedCount } = getIntervalVariations({ id: 'A', min: 0, max: 10 }, [2, 8], [0, 10, 20], IntervalTypeEnum.percentage);
    expect(variations[0].values).toEqual([2, 8]);
    expect(variations[1].values[0]).toBeCloseTo(2.2);
    expect(variations[1].values[1]).toBeCloseTo(8.8);
    expect(variations[2].values[0]).toBeCloseTo(2.4);
    expect(variations[2].values[1]).toBeCloseTo(9.6);
    expect(adjustedCount).toBe(0);
    const clamped = getIntervalVariations({ id: 'A', max: 8 }, [2, 8], [0, 10], IntervalTypeEnum.percentage);
    expect(clamped.variations).toHaveLength(2);
    expect(clamped.variations[1].values[0]).toBeCloseTo(2.2);
    expect(clamped.variations[1].values[1]).toBe(8);
    expect(clamped.adjustedCount).toBe(1);
  });

  it('snaps to the value step and skips binary tags', () => {
    const { variations } = getIntervalVariations({ id: 'A', min: 0, max: 100, valueStep: 5 }, [10], [1, 2, 3, 4], units);
    expect(variations.map((v) => v.values[0])).toEqual([10, 15]);
    const binary: ITag = { id: 'A', valueType: TagValueType.Binary, binaryOptions: [{ value: 0 }, { value: 1 }] };
    expect(getIntervalVariations(binary, [0], [1, 2], units)).toEqual({ variations: [], adjustedCount: 0 });
  });
});
