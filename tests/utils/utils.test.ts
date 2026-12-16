import { dateTime } from '@grafana/data';
import { ModelDefault } from 'utils/default';
import { constrainTagValue, constrainTagValues, findConstraintViolations, getBinaryOptions, getLastImportableDate, getTagDescription, getTagLabel, getTagValueLabel, hasNumericConstraints, isBinaryTag, migrateTag, migrateTags, sanitizeTagConstraints } from 'utils/utils';
import { IModel, ITag, TagValueType } from 'utils/types';

const buildModel = (overrides: Partial<IModel> = {}): IModel => ({ ...ModelDefault, ...overrides });
const now = () => dateTime('2026-12-02T10:30:00');
const fmt = (d?: ReturnType<typeof dateTime>) => d?.format('YYYY-MM-DD HH:mm:ss');

describe('getLastImportableDate', () => {
    it('ends today when future dates are not allowed, ignoring maxFutureTime', () => {
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: false, maxFutureTime: '11M' }), now()))).toBe('2026-12-02 23:59:59');
        expect(fmt(getLastImportableDate(undefined, now()))).toBe('2026-12-02 23:59:59');
    });

    it('has no limit when future dates are allowed without maximum', () => {
        expect(getLastImportableDate(buildModel({ allowFutureDates: true }), now())).toBeUndefined();
        expect(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '  ' }), now())).toBeUndefined();
    });

    it('has no limit when the maximum is invalid', () => {
        expect(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: 'abc' }), now())).toBeUndefined();
        expect(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '-3d' }), now())).toBeUndefined();
    });

    it('adds calendar months and includes the whole last day', () => {
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '11M' }), now()))).toBe('2027-11-02 23:59:59');
    });

    it('clamps to the end of shorter months', () => {
        const jan31 = dateTime('2027-01-31T08:00:00');
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '1M' }), jan31))).toBe('2027-02-28 23:59:59');
    });

    it('distinguishes M (months) from m (minutes)', () => {
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '1m' }), now()))).toBe('2026-12-02 23:59:59');
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '1M' }), now()))).toBe('2027-01-02 23:59:59');
    });

    it('rounds hours up to the end of the day they fall in', () => {
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '12h' }), now()))).toBe('2026-12-02 23:59:59');
        expect(fmt(getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '14h' }), now()))).toBe('2026-12-03 23:59:59');
    });

    it('does not mutate the given date', () => {
        const reference = now();
        getLastImportableDate(buildModel({ allowFutureDates: true, maxFutureTime: '11M' }), reference);
        getLastImportableDate(buildModel({ allowFutureDates: false }), reference);
        expect(fmt(reference)).toBe('2026-12-02 10:30:00');
    });
});

describe('migrateTag', () => {
    it('moves the description of a legacy tag to name', () => {
        expect(migrateTag({ id: 'T1', description: 'Temperature' })).toEqual({ id: 'T1', name: 'Temperature' });
        expect(migrateTag({ id: 'T1', description: 'Temperature' })).not.toHaveProperty('description');
    });

    it('keeps a new tag unchanged, including an empty name', () => {
        const tag = { id: 'T1', name: '', description: 'Hover text' };
        expect(migrateTag(tag)).toEqual(tag);
        expect(migrateTag(tag)).not.toBe(tag);
    });

    it('gives an empty name to a legacy tag without texts', () => {
        expect(migrateTag({ id: 'T1' })).toEqual({ id: 'T1', name: '' });
    });

    it('is idempotent and does not mutate the input', () => {
        const legacy = { id: 'T1', description: 'Temperature' };
        const once = migrateTag(legacy);
        expect(migrateTag(once)).toEqual(once);
        expect(legacy).toEqual({ id: 'T1', description: 'Temperature' });
    });
});

describe('migrateTags', () => {
    it('tolerates undefined and leaves non-object entries untouched', () => {
        expect(migrateTags(undefined)).toEqual([]);
        expect(migrateTags([null, 'x', { id: 'T1', description: 'A' }] as unknown as ITag[])).toEqual([null, 'x', { id: 'T1', name: 'A' }]);
    });
});

describe('getTagDescription', () => {
    it('returns the description only, and nothing for legacy tags or tags with just a name', () => {
        expect(getTagDescription({ id: 'T1', name: 'Temp', description: 'Inlet' })).toBe('Inlet');
        expect(getTagDescription({ id: 'T1', description: 'Legacy name' })).toBe('');
        expect(getTagDescription({ id: 'T1', name: 'Temp' })).toBe('');
    });
});

describe('getTagLabel', () => {
    it('uses the name, also for legacy tags', () => {
        expect(getTagLabel({ id: 'T1', name: 'Temp', description: 'Inlet' })).toBe('Temp');
        expect(getTagLabel({ id: 'T1', description: 'Legacy name' })).toBe('Legacy name');
    });

    it('falls back to the id without a name', () => {
        expect(getTagLabel({ id: 'T1' })).toBe('T1');
        expect(getTagLabel({ id: 'T1', name: '  ', description: 'Inlet' })).toBe('T1');
    });
});

describe('tag value constraints', () => {
  const binary: ITag = { id: 'x', name: '', valueType: TagValueType.Binary, binaryOptions: [{ value: 0, label: 'Off' }, { value: 1 }] };

  it('detects binary tags only with two finite distinct values', () => {
    expect(isBinaryTag(binary)).toBe(true);
    expect(getBinaryOptions(binary)).toHaveLength(2);
    expect(isBinaryTag({ ...binary, binaryOptions: [{ value: 1 }, { value: 1 }] })).toBe(false);
    expect(isBinaryTag({ id: 'x', binaryOptions: binary.binaryOptions })).toBe(false);
    expect(isBinaryTag(undefined)).toBe(false);
  });

  it('labels binary values', () => {
    expect(getTagValueLabel(binary, 0)).toBe('Off');
    expect(getTagValueLabel(binary, 1)).toBe('1');
    expect(getTagValueLabel(binary, 7)).toBe('7');
    expect(getTagValueLabel(undefined, 3)).toBe('3');
  });

  it('constrains numeric values: clamp, step from min or 0, no noise', () => {
    expect(constrainTagValue({ id: 'x', min: 0, max: 10 }, 12)).toBe(10);
    expect(constrainTagValue({ id: 'x', min: 1, max: 9, valueStep: 2 }, 4.2)).toBe(5);
    expect(constrainTagValue({ id: 'x', min: 0, max: 1, valueStep: 0.1 }, 0.30000000000000004)).toBe(0.3);
    // The increment is ignored without both limits
    expect(constrainTagValue({ id: 'x', valueStep: 0.1 }, 0.34)).toBe(0.34);
    expect(constrainTagValue({ id: 'x', min: 1, valueStep: 2 }, 4.2)).toBe(4.2);
    expect(hasNumericConstraints({ id: 'x', valueStep: 2 })).toBe(false);
    expect(constrainTagValue({ id: 'x', min: 0, max: 10, valueStep: 3 }, 100)).toBe(9);
    expect(constrainTagValue({ id: 'x', min: 5, max: 1 }, 100)).toBe(100);
    expect(constrainTagValue({ id: 'x' }, 123.456)).toBe(123.456);
    expect(constrainTagValue({ id: 'x', min: 0 }, NaN)).toBeNaN();
    expect(hasNumericConstraints({ id: 'x' })).toBe(false);
    expect(hasNumericConstraints({ id: 'x', max: 3 })).toBe(true);
  });

  it('constrains binary values to the nearest option (tie: first)', () => {
    expect(constrainTagValue(binary, 0.4)).toBe(0);
    expect(constrainTagValue(binary, 0.5)).toBe(0);
    expect(constrainTagValue(binary, 0.6)).toBe(1);
    expect(constrainTagValue(binary, -9)).toBe(0);
  });

  it('counts violations ignoring null and non finite values', () => {
    expect(findConstraintViolations({ id: 'x', min: 0, max: 1 }, [0, 0.5, 2, -1, null, undefined, NaN])).toBe(2);
    expect(findConstraintViolations(binary, [0, 1, 0.5, 3])).toBe(2);
    expect(findConstraintViolations({ id: 'x' }, [1e9])).toBe(0);
  });

  it('sanitizes invalid constraints without mutating the tag', () => {
    const dirty: ITag = { id: 'x', name: 'n', min: 5, max: 5, valueStep: -1, binaryOptions: [{ value: 0 }, { value: 1 }] };
    const clean = sanitizeTagConstraints(dirty);
    expect(clean).toEqual({ id: 'x', name: 'n' });
    expect(dirty.valueStep).toBe(-1);
    expect(sanitizeTagConstraints({ id: 'x', valueType: TagValueType.Binary, min: 1, binaryOptions: [{ value: 0 }, { value: 1, label: 5 as unknown as string }] }))
      .toEqual({ id: 'x', valueType: TagValueType.Binary, binaryOptions: [{ value: 0 }, { value: 1 }] });
    expect(sanitizeTagConstraints({ id: 'x', valueType: TagValueType.Binary, binaryOptions: [{ value: 1 }, { value: 1 }] }))
      .toEqual({ id: 'x', valueType: TagValueType.Binary });
    expect(sanitizeTagConstraints({ id: 'x', min: 0, max: 5, valueStep: 1 })).toEqual({ id: 'x', min: 0, max: 5, valueStep: 1 });
  });

  it('drops the increment unless both min and max are set', () => {
    expect(sanitizeTagConstraints({ id: 'x', valueStep: 1 })).toEqual({ id: 'x' });
    expect(sanitizeTagConstraints({ id: 'x', min: 0, valueStep: 1 })).toEqual({ id: 'x', min: 0 });
    expect(sanitizeTagConstraints({ id: 'x', max: 5, valueStep: 1 })).toEqual({ id: 'x', max: 5 });
    expect(sanitizeTagConstraints({ id: 'x', min: 5, max: 1, valueStep: 1 })).toEqual({ id: 'x' });
  });

  it('migrateTag sanitizes and keeps the legacy name migration', () => {
    expect(migrateTag({ id: 'x', description: 'Legacy', valueStep: 0 })).toEqual({ id: 'x', name: 'Legacy' });
  });
});

describe('constrainTagValues', () => {
  it('applies the limits to each element', () => {
    expect(constrainTagValues({ id: 'x', min: 0, max: 10 }, [-3, 4, 14])).toEqual([0, 4, 10]);
    expect(constrainTagValues({ id: 'x', min: 0, max: 10, valueStep: 0.5 }, [1.1, 2.3])).toEqual([1, 2.5]);
  });

  it('keeps values of tags without constraints', () => {
    expect(constrainTagValues({ id: 'x' }, [1.234, -5])).toEqual([1.234, -5]);
    expect(constrainTagValues(undefined, [1, 2])).toEqual([1, 2]);
  });

  it('maps every element to its nearest binary value', () => {
    const tag: ITag = { id: 'x', valueType: TagValueType.Binary, binaryOptions: [{ value: 0 }, { value: 1 }] };
    expect(constrainTagValues(tag, [0.2, 0.9, 5])).toEqual([0, 1, 1]);
  });
});
