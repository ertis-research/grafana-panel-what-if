import { dateTime } from '@grafana/data';
import { ModelDefault } from 'utils/default';
import { getLastImportableDate } from 'utils/utils';
import { IModel } from 'utils/types';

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
