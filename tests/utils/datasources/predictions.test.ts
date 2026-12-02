import { addFormatInput, removeFormatOutput } from 'utils/datasources/predictions';
import { IFormat } from 'utils/types';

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
