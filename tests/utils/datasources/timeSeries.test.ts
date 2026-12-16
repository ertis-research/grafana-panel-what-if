import { FieldType, PanelData, toDataFrame } from '@grafana/data';
import Papa from 'papaparse';
import { csvTimeSeriesToData, timeSeriesDataToCSV } from 'utils/datasources/csv';
import { getTimeSeriesFromQuery } from 'utils/datasources/grafana';
import {
    alignPredictionTimestamps,
    appendSeriesModifier,
    buildTimeSeriesRequestBody,
    countClampedPoints,
    countModifiedPoints,
    countTimestampsInRange,
    formatTimestamp,
    getEffectiveSeries,
    getModifiedSeries,
    getModifierSample,
    getPointStates,
    hasLineModifications,
    parseTimeSeriesOutput,
    prepareTimeSeriesScenarios,
    SeriesModifierError,
    validateSeriesModifier,
} from 'utils/datasources/timeSeries';
import { ModelDefault } from 'utils/default';
import { idDefault, idNew } from 'utils/constants';
import { Calc, IData, IDataCollection, IFormat, IModel, ISeriesModifier, ITag, SeriesModifierOperation, TagValueType } from 'utils/types';

const DAY = 24 * 3600 * 1000;
const T0 = Date.UTC(2026, 0, 1);
const timestamps = [T0, T0 + DAY, T0 + 2 * DAY];
const tagOrder = ['A', 'B'];
const data = { B: [10.5, 11.5, 12.5], A: [1, 2, 3] };

const format = (input: string, output = '', timeFormat?: string): IFormat => ({ id: 'f', input, output, timeFormat });

describe('formatTimestamp', () => {
    it('formats presets and moment patterns in UTC', () => {
        expect(formatTimestamp(T0, 'iso')).toBe('2026-01-01T00:00:00.000Z');
        expect(formatTimestamp(T0, 'epoch_ms')).toBe(T0);
        expect(formatTimestamp(T0, 'epoch_s')).toBe(T0 / 1000);
        expect(formatTimestamp(T0, 'YYYY-MM-DD HH:mm:ssZ')).toBe('2026-01-01 00:00:00+00:00');
    });
});

describe('buildTimeSeriesRequestBody', () => {
    it('builds the real model payload with [$input, $timestamps]', () => {
        const body = buildTimeSeriesRequestBody(data, timestamps, tagOrder, format('[$input, $timestamps]', '', 'YYYY-MM-DD HH:mm:ssZ'));
        expect(body).toBe('[[1,10.5],[2,11.5],[3,12.5], ["2026-01-01 00:00:00+00:00","2026-01-02 00:00:00+00:00","2026-01-03 00:00:00+00:00"]]');
        expect(JSON.parse(body)).toEqual([[1, 10.5], [2, 11.5], [3, 12.5], ['2026-01-01 00:00:00+00:00', '2026-01-02 00:00:00+00:00', '2026-01-03 00:00:00+00:00']]);
    });

    it('uses the default template without format', () => {
        const body = buildTimeSeriesRequestBody(data, timestamps, tagOrder);
        expect(JSON.parse(body)).toEqual([[1, 10.5], [2, 11.5], [3, 12.5], timestamps.map((t) => new Date(t).toISOString())]);
    });

    it('supports tuples with $each', () => {
        const body = buildTimeSeriesRequestBody(data, timestamps, tagOrder, format('[$each [$time, $input] $end-each]', '', 'epoch_s'));
        expect(JSON.parse(body)).toEqual([
            [T0 / 1000, 1, 10.5],
            [(T0 + DAY) / 1000, 2, 11.5],
            [(T0 + 2 * DAY) / 1000, 3, 12.5],
        ]);
    });

    it('supports objects with $tag-each', () => {
        const body = buildTimeSeriesRequestBody(data, timestamps, tagOrder, format('{"rows": [$each {"t": $time, $tag-each $tag : $input $tag-end-each} $end-each]}', '', 'epoch_ms'));
        expect(JSON.parse(body)).toEqual({
            rows: [
                { t: T0, A: 1, B: 10.5 },
                { t: T0 + DAY, A: 2, B: 11.5 },
                { t: T0 + 2 * DAY, A: 3, B: 12.5 },
            ],
        });
    });

    it('replaces every occurrence of a placeholder', () => {
        const body = buildTimeSeriesRequestBody(data, timestamps, tagOrder, format('{"a": [$input], "b": [$input], "t": $timestamps, "u": $timestamps}', '', 'epoch_s'));
        const parsed = JSON.parse(body);
        expect(parsed.a).toEqual(parsed.b);
        expect(parsed.t).toEqual(parsed.u);
    });

    it('throws when a tag length differs from the timestamps', () => {
        expect(() => buildTimeSeriesRequestBody({ A: [1] }, timestamps, ['A'])).toThrow(/1 values but there are 3 timestamps/);
    });
});

describe('parseTimeSeriesOutput', () => {
    const realResponse = JSON.stringify([
        [-2658.39, -2932.92, -2671.37, -2832.15, -2805.53],
        ['2026-01-08T00:00:00Z', '2026-01-09T00:00:00Z', '2026-01-10T00:00:00Z', '2026-01-11T00:00:00Z', '2026-01-12T00:00:00Z'],
    ], null, 2);

    it('parses the real response with [$output, $output-time]', () => {
        const res = parseTimeSeriesOutput(realResponse, format('', '[$output, $output-time]'));
        expect(res.values).toEqual([-2658.39, -2932.92, -2671.37, -2832.15, -2805.53]);
        expect(res.timestamps).toEqual([0, 1, 2, 3, 4].map((d) => Date.UTC(2026, 0, 8 + d)));
    });

    it('uses the default template when the output is empty', () => {
        expect(parseTimeSeriesOutput(realResponse).values).toHaveLength(5);
    });

    it('parses tuples', () => {
        const res = parseTimeSeriesOutput('[[1700000000, 1.5], [1700086400, 2.5]]', format('', '[[$output-time, $output]]'));
        expect(res).toEqual({ values: [1.5, 2.5], timestamps: [1700000000000, 1700086400000] });
    });

    it('parses objects and nested keys', () => {
        const res = parseTimeSeriesOutput(
            '{"meta": "x", "out": [{"t": "2026-01-01T00:00:00Z", "v": 3}, {"t": "2026-01-02T00:00:00Z", "v": 4}]}',
            format('', '{"out": [{"t": $output-time, "v": $output}]}')
        );
        expect(res).toEqual({ values: [3, 4], timestamps: [T0, T0 + DAY] });
    });

    it('parses epoch ms timestamps as they are', () => {
        const res = parseTimeSeriesOutput(`[[1],[${T0}]]`, format('', '[$output, $output-time]'));
        expect(res.timestamps).toEqual([T0]);
    });

    it('leaves timestamps undefined without $output-time and aligns them with the last input timestamps', () => {
        const res = parseTimeSeriesOutput('{"predictions": [7, 8]}', format('', '{"predictions": $output}'));
        expect(res).toEqual({ values: [7, 8] });
        expect(alignPredictionTimestamps(res, timestamps)).toEqual({ values: [7, 8], timestamps: timestamps.slice(1) });
        expect(alignPredictionTimestamps({ values: [1, 2, 3, 4] }, timestamps).timestamps).toBeUndefined();
    });

    it('throws a clear error for non JSON responses', () => {
        expect(() => parseTimeSeriesOutput('inference internal error', format('', '[$output]'))).toThrow(/not valid JSON: inference internal error/);
    });

    it('throws when the response does not match the template', () => {
        expect(() => parseTimeSeriesOutput('{"a": 1}', format('', '{"b": $output}'))).toThrow(/missing key 'b'/);
        expect(() => parseTimeSeriesOutput('5', format('', '[$output]'))).toThrow(/expected an array/);
    });
});

describe('prepareTimeSeriesScenarios', () => {
    const col = (newValues?: Array<number | null>): IDataCollection => ({
        id: 'c', name: 'c', interval: {} as IDataCollection['interval'], timestamps,
        data: [{ id: 'A', raw_values: [1, 2, 3], new_values: newValues }],
    });

    it('only creates the default scenario without modifications', () => {
        const res = prepareTimeSeriesScenarios(col([null, null, null]));
        expect(res.map((r) => r.id)).toEqual([idDefault]);
    });

    it('overrides raw values point by point in the new scenario', () => {
        const res = prepareTimeSeriesScenarios(col([null, 20, null]));
        expect(res.map((r) => r.id)).toEqual([idDefault, idNew]);
        expect(res[0].data.A).toEqual([1, 2, 3]);
        expect(res[1].data.A).toEqual([1, 20, 3]);
        expect(res[1].timestamps).toEqual(timestamps);
    });

    it('throws on missing timestamps or length mismatch', () => {
        expect(() => prepareTimeSeriesScenarios({ ...col(), timestamps: undefined })).toThrow(/no timestamps/);
        expect(() => prepareTimeSeriesScenarios(col([null]))).toThrow(/modified values/);
    });
});

describe('getTimeSeriesFromQuery', () => {
    const model = { ...ModelDefault, tags: [{ id: 'A' }, { id: 'B' }] } as IModel;

    it('reads the long format and fills gaps', () => {
        const frame = toDataFrame({
            refId: 'Q',
            fields: [
                { name: 'time', type: FieldType.time, values: [T0, T0, T0 + DAY, T0 + 2 * DAY, T0 + 2 * DAY] },
                { name: 'tag', type: FieldType.string, values: ['A', 'B', 'A', 'A', 'B'] },
                { name: 'value', type: FieldType.number, values: [1, 10, 2, 3, 30] },
            ],
        });
        const res = getTimeSeriesFromQuery({ series: [frame] } as unknown as PanelData, 'Q', { ...model, columnTag: 'tag', columnValue: 'value' });
        expect(res.timestamps).toEqual(timestamps);
        expect(res.data.find((d) => d.id === 'A')?.raw_values).toEqual([1, 2, 3]);
        // B has a gap at day 2 -> forward filled
        expect(res.data.find((d) => d.id === 'B')?.raw_values).toEqual([10, 10, 30]);
    });

    it('reads the wide format and back-fills leading gaps', () => {
        const frame = toDataFrame({
            refId: 'Q',
            fields: [
                { name: 'time', type: FieldType.time, values: timestamps },
                { name: 'A', type: FieldType.number, values: [1, 2, 3] },
                { name: 'B', type: FieldType.number, values: [null, 20, 30] },
                { name: 'IGNORED', type: FieldType.number, values: [9, 9, 9] },
            ],
        });
        const res = getTimeSeriesFromQuery({ series: [frame] } as unknown as PanelData, 'Q', { ...model, columnTag: '' });
        expect(res.data.map((d) => d.id)).toEqual(['A', 'B']);
        expect(res.data[1].raw_values).toEqual([20, 20, 30]);
    });

    it.each([
        ['no columns', []],
        ['no rows', [{ name: 'other', type: FieldType.string, values: [] }]],
    ])('treats a frame with %s as no data instead of a missing column', (_case, fields) => {
        const frame = toDataFrame({ refId: 'Q', fields });
        const res = getTimeSeriesFromQuery({ series: [frame] } as unknown as PanelData, 'Q', { ...model, columnTime: '_time' });
        expect(res).toEqual({ timestamps: [], data: [] });
    });

    it('throws when the time column is missing', () => {
        const frame = toDataFrame({ refId: 'Q', fields: [{ name: 'A', type: FieldType.number, values: [1] }] });
        expect(() => getTimeSeriesFromQuery({ series: [frame] } as unknown as PanelData, 'Q', { ...model, columnTag: '' })).toThrow(/Time column/);
    });
});

describe('time series CSV round trip', () => {
    const readBlob = (blob: Blob) => new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
    });

    it('exports and imports the same series including modified points', async () => {
        let exported: Blob | undefined;
        (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (blob: Blob) => {
            exported = blob;
            return 'blob:test';
        };

        const collection: IDataCollection = {
            id: 'c', name: 'c', interval: {} as IDataCollection['interval'], timestamps,
            data: [
                { id: 'A', raw_values: [1, 2, 3], new_values: [null, 20, null] },
                { id: 'B', raw_values: [10.5, 11.5, 12.5] },
            ],
            results: [
                { id: idDefault, data: {}, timestamps, result: [{ connectionId: 'k', series: { values: [5, 6], timestamps: [T0 + 3 * DAY, T0 + 4 * DAY] } }] },
                { id: idNew, data: {}, timestamps, result: [{ connectionId: 'k', series: { values: [7, 8] } }] },
            ],
        };

        timeSeriesDataToCSV(collection, false);
        const content = await readBlob(exported as Blob);

        const imported = csvTimeSeriesToData(Papa.parse<string[]>(content, { skipEmptyLines: 'greedy' }).data, { ...ModelDefault, tags: [{ id: 'A' }, { id: 'B' }] } as IModel);
        expect(imported.timestamps).toEqual(timestamps);
        expect(imported.data[0]).toMatchObject({ id: 'A', raw_values: [1, 2, 3], new_values: [null, 20, null] });
        expect(imported.data[1]).toMatchObject({ id: 'B', raw_values: [10.5, 11.5, 12.5] });
        expect(imported.data[1].new_values).toBeUndefined();
        // Results block (with its own TIME header) is present and ignored on import
        expect(content).toContain('DEFAULT');
    });
});

describe('series modifiers', () => {
    const ts = [T0, T0 + DAY, T0 + 2 * DAY, T0 + 3 * DAY]
    const modifier = (operation: SeriesModifierOperation, value: number, from = 0, to = 3, id = `${operation}${value}${from}${to}`): ISeriesModifier =>
        ({ id, operation, value, fromTime: ts[from], toTime: ts[to] })
    const line = (modifiers?: ISeriesModifier[], newValues?: Array<number | null>): IData => ({ id: 'A', raw_values: [10, 20, 30, 40], modifiers, new_values: newValues })

    it('applies each operation over the whole line', () => {
        expect(getEffectiveSeries(line([modifier(Calc.sum, 5)]), ts)).toEqual([15, 25, 35, 45])
        expect(getEffectiveSeries(line([modifier(Calc.sub, 5)]), ts)).toEqual([5, 15, 25, 35])
        expect(getEffectiveSeries(line([modifier(Calc.mul, 2)]), ts)).toEqual([20, 40, 60, 80])
        expect(getEffectiveSeries(line([modifier(Calc.div, 2)]), ts)).toEqual([5, 10, 15, 20])
        expect(getEffectiveSeries(line([modifier('percent', -10)]), ts)).toEqual([9, 18, 27, 36])
        expect(getEffectiveSeries(line([modifier('set', 7)]), ts)).toEqual([7, 7, 7, 7])
    });

    it('only changes the points inside the inclusive range', () => {
        expect(getEffectiveSeries(line([modifier(Calc.mul, 2, 1, 2)]), ts)).toEqual([10, 40, 60, 40])
    });

    it('counts the timestamps of a date range, both ends included', () => {
        expect(countTimestampsInRange(ts, ts[1], ts[2])).toBe(2)
        expect(countTimestampsInRange(ts, T0 + 1000, T0 + 2 * DAY + 1000)).toBe(2)
        expect(countTimestampsInRange(ts, T0 + 1000, T0 + DAY - 1000)).toBe(0)
        expect(countTimestampsInRange(ts, ts[2], ts[1])).toBe(0)
    });

    it('a date range that is not made of series timestamps only affects the points inside', () => {
        const dates: ISeriesModifier = { id: 'd', operation: Calc.mul, value: 2, fromTime: T0 + DAY - 1000, toTime: T0 + 2 * DAY + 1000 }
        expect(getEffectiveSeries(line([dates]), ts)).toEqual([10, 40, 60, 40])
        expect(appendSeriesModifier(line(), ts, dates)).toHaveLength(1)
    });

    it('chains modifiers in order', () => {
        const data = line([modifier(Calc.mul, 2), modifier(Calc.sum, 1, 1, 3), modifier('set', 0, 3, 3)])
        expect(getEffectiveSeries(data, ts)).toEqual([20, 41, 61, 0])
    });

    it('recomputes when a modifier is removed', () => {
        const first = modifier(Calc.mul, 2)
        const second = modifier(Calc.sum, 1)
        expect(getEffectiveSeries(line([first, second]), ts)).toEqual([21, 41, 61, 81])
        expect(getEffectiveSeries(line([second]), ts)).toEqual([11, 21, 31, 41])
        expect(getEffectiveSeries(line([]), ts)).toEqual([10, 20, 30, 40])
    });

    it('manual overrides win over modifiers', () => {
        const data = line([modifier(Calc.mul, 2)], [null, 99, null, null])
        expect(getEffectiveSeries(data, ts)).toEqual([20, 99, 60, 80])
        expect(getPointStates(data, ts)).toEqual(['modifier', 'manual', 'modifier', 'modifier'])
    });

    it('reports unmodified points and results equal to the original as original', () => {
        expect(getPointStates(line([modifier(Calc.mul, 2, 1, 2)]), ts)).toEqual(['original', 'modifier', 'modifier', 'original'])
        expect(getPointStates(line([modifier(Calc.mul, 1)]), ts)).toEqual(['original', 'original', 'original', 'original'])
        expect(countModifiedPoints(line([modifier(Calc.sum, 5, 0, 1)], [null, null, 7, null]), ts)).toBe(3)
    });

    it('hides floating point noise', () => {
        const data: IData = { id: 'A', raw_values: [0.1], modifiers: [{ id: 'm', operation: Calc.mul, value: 3, fromTime: T0, toTime: T0 }] }
        expect(getEffectiveSeries(data, [T0])).toEqual([0.3])
    });

    it('does not mutate its inputs', () => {
        const data = line([modifier(Calc.sum, 1)], [null, 5, null, null])
        const snapshot = JSON.stringify(data)
        appendSeriesModifier(data, ts, modifier(Calc.mul, 2))
        getEffectiveSeries(data, ts)
        expect(JSON.stringify(data)).toBe(snapshot)
    });

    it('samples the first point of a range at its position in the chain', () => {
        const mods = [modifier(Calc.mul, 2), modifier(Calc.sum, 1, 1, 3)]
        expect(getModifierSample(line(mods), ts, mods, 0)).toEqual({ timestamp: T0, before: 10, after: 20, hiddenByOverride: false })
        expect(getModifierSample(line(mods, [null, 99, null, null]), ts, mods, 1)).toEqual({ timestamp: ts[1], before: 40, after: 41, hiddenByOverride: true })
        expect(getModifierSample(line(mods), ts, [{ ...mods[0], fromTime: T0 + 10 * DAY, toTime: T0 + 11 * DAY }], 0)).toBeUndefined()
    });

    it('appends valid modifiers and rejects invalid ones', () => {
        expect(appendSeriesModifier(line([modifier(Calc.sum, 1)]), ts, modifier(Calc.mul, 2))).toHaveLength(2)
        expect(() => appendSeriesModifier(line(), ts, modifier(Calc.div, 0))).toThrow()
        expect(() => appendSeriesModifier(line(), ts, modifier(Calc.sum, NaN))).toThrow()
        expect(() => appendSeriesModifier(line(), ts, modifier(Calc.sum, Infinity))).toThrow()
        expect(() => appendSeriesModifier(line(), ts, modifier(Calc.sum, 1, 2, 1))).toThrow()
        expect(() => appendSeriesModifier(line([modifier(Calc.mul, 1e308)]), ts, modifier(Calc.mul, 1e308))).toThrow(/non finite/)
    });

    it('uses the effective series in the scenarios and the CSV condition', () => {
        const col: IDataCollection = { id: 'c', name: 'c', interval: {} as IDataCollection['interval'], timestamps: ts, data: [line([modifier(Calc.sum, 5, 1, 2)])] }
        const res = prepareTimeSeriesScenarios(col)
        expect(res.map((r) => r.id)).toEqual([idDefault, idNew])
        expect(res[1].data.A).toEqual([10, 25, 35, 40])
        expect(hasLineModifications(col.data[0])).toBe(true)
    });
});

describe('tag value constraints in modifiers', () => {
    const ts5 = [0, 1, 2, 3, 4].map((i) => T0 + i * DAY);
    const mod = (operation: SeriesModifierOperation, value: number, fromIdx = 0, toIdx = 4, id = 'm'): ISeriesModifier => ({
        id, operation, value, fromTime: ts5[fromIdx], toTime: ts5[toIdx],
    });
    const line = (raw: number[], modifiers: ISeriesModifier[] = []): IData => ({ id: 'T', raw_values: raw, modifiers });
    const numeric: ITag = { id: 'T', valueType: TagValueType.Numeric, min: 0, max: 10, valueStep: 0.5 };
    const binary: ITag = { id: 'T', valueType: TagValueType.Binary, binaryOptions: [{ value: 0, label: 'Off' }, { value: 1, label: 'On' }] };

    it('clamps and snaps only inside the modifier range', () => {
        const data = line([20, 1, 1, 1, -5], [mod(Calc.mul, 3, 1, 3)]);
        expect(getModifiedSeries(data, ts5, numeric)).toEqual([20, 3, 3, 3, -5]);
        const big = line([1, 4, 1, 1, 1], [mod(Calc.mul, 3, 0, 1)]);
        expect(getModifiedSeries(big, ts5, numeric)).toEqual([3, 10, 1, 1, 1]);
    });

    it('anchors the step at min and avoids float noise', () => {
        const tag: ITag = { id: 'T', min: 0.05, max: 10, valueStep: 0.1 };
        expect(getModifiedSeries(line([0, 0, 0, 0, 0], [mod('set', 0.3)]), ts5, tag)[0]).toBe(0.35);
        const tag2: ITag = { id: 'T', min: 0, max: 10, valueStep: 0.1 };
        expect(getModifiedSeries(line([0.1, 0.1, 0.1, 0.1, 0.1], [mod(Calc.mul, 3)]), ts5, tag2)[0]).toBe(0.3);
    });

    it('does not change anything for a legacy tag without constraints', () => {
        const data = line([1, 2, 3, 4, 5], [mod(Calc.mul, 1000, 1, 2)]);
        expect(getModifiedSeries(data, ts5, { id: 'T' })).toEqual(getModifiedSeries(data, ts5));
        expect(getModifiedSeries(data, ts5)).toEqual([1, 2000, 3000, 4, 5]);
    });

    it('snaps to the nearest binary value and inverts', () => {
        const data = line([0, 1, 0.8, 0.2, 1], [mod('invert', 0, 0, 3)]);
        expect(getModifiedSeries(data, ts5, binary)).toEqual([1, 0, 0, 1, 1]);
        expect(getModifiedSeries(line([0, 1, 0, 1, 0], [mod('set', 1, 1, 2)]), ts5, binary)).toEqual([0, 1, 1, 1, 0]);
    });

    it('counts the points changed by the constraints in the last modifier', () => {
        const base = [mod(Calc.sum, 1, 0, 1, 'a')];
        const next = [...base, mod(Calc.mul, 10, 0, 2, 'b')];
        expect(countClampedPoints([5, 5, 5, 5, 5], ts5, next, numeric)).toBe(3);
        expect(countClampedPoints([5, 5, 5, 5, 5], ts5, base, numeric)).toBe(0);
        expect(countClampedPoints([5, 5, 5, 5, 5], ts5, next)).toBe(0);
    });

    it('validates modifiers against the tag', () => {
        const code = (m: ISeriesModifier, tag?: ITag) => {
            try { validateSeriesModifier(m, tag); return undefined; } catch (e) { return e instanceof SeriesModifierError ? e.code : 'other'; }
        };
        expect(code(mod('invert', 0), numeric)).toBe('invertRequiresBinary');
        expect(code(mod('invert', 0))).toBe('invertRequiresBinary');
        expect(code(mod('invert', 0), binary)).toBeUndefined();
        expect(code(mod(Calc.sum, 1), binary)).toBe('binaryOnlyAllowed');
        expect(code(mod('set', 5), binary)).toBe('binaryOnlyAllowed');
        expect(code(mod('set', 1), binary)).toBeUndefined();
        expect(code(mod('set', 11), numeric)).toBe('valueOutOfRange');
        expect(code(mod('set', 5), numeric)).toBeUndefined();
        expect(code(mod(Calc.sum, 100), numeric)).toBeUndefined();
        expect(() => appendSeriesModifier(line([1, 1, 1, 1, 1]), ts5, mod('invert', 0), numeric)).toThrow(SeriesModifierError);
    });

    it('sends the constrained effective series to the model', () => {
        const col: IDataCollection = { id: 'c', name: 'c', interval: {} as never, timestamps: ts5, data: [line([5, 5, 5, 5, 5], [mod(Calc.mul, 10, 0, 0)])] };
        const scenarios = prepareTimeSeriesScenarios(col, [numeric]);
        expect(scenarios.find((s) => s.id === idNew)?.data.T).toEqual([10, 5, 5, 5, 5]);
    });
});
