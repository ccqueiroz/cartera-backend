import { applyListParams } from '@/shared/query/apply-list-params';
import { SortOrder } from '@/shared/query/page';

describe('applyListParams', () => {
  const items = [
    {
      id: 'a',
      amount: 30,
      isDefault: true,
      direction: 'IN',
      occurredAt: '2026-01-09T23:59:59.000Z',
    },
    {
      id: 'b',
      amount: 10,
      isDefault: false,
      direction: 'OUT',
      occurredAt: '2026-01-10T00:00:00.000Z',
    },
    {
      id: 'c',
      amount: 30,
      isDefault: false,
      direction: 'IN',
      occurredAt: null,
    },
    {
      id: 'd',
      amount: 20,
      isDefault: false,
      direction: 'OUT',
      occurredAt: '2026-01-20T23:59:59.000Z',
    },
    {
      id: 'e',
      amount: 40,
      isDefault: false,
      direction: 'IN',
      occurredAt: '2026-01-21T00:00:00.000Z',
    },
  ];

  it('returns the items in input order without params', () => {
    expect(applyListParams(items, {})).toEqual(items);
  });

  it.each([
    { field: 'direction', value: 'IN', ids: ['a', 'c', 'e'] },
    { field: 'isDefault', value: 'true', ids: ['a'] },
  ])(
    'keeps the items whose $field as text equals $value',
    ({ field, value, ids }) => {
      const result = applyListParams(items, { sort: { field, value } });
      expect(result.map((item) => item.id)).toEqual(ids);
    },
  );

  it('keeps the items whose date field falls on the exact day', () => {
    const result = applyListParams(items, {
      searchByDate: { field: 'occurredAt', exactlyDate: '2026-01-20' },
    });
    expect(result.map((item) => item.id)).toEqual(['d', 'e']);
  });

  it('keeps the items inside the inclusive interval and leaves out a null date', () => {
    const result = applyListParams(items, {
      searchByDate: {
        field: 'occurredAt',
        initialDate: '2026-01-10',
        finalDate: '2026-01-20',
      },
    });
    expect(result.map((item) => item.id)).toEqual(['d', 'e']);
  });

  describe('with an instant or a civil date field', () => {
    const idsOf = (
      list: { id: string; [field: string]: string | null }[],
      searchByDate: Parameters<typeof applyListParams>[1]['searchByDate'],
    ) => applyListParams(list, { searchByDate }).map((item) => item.id);

    it('[C1] filters an instant by its civil day in Sao Paulo', () => {
      const transfers = [
        // 22:30 of 2026-10-31 in Sao Paulo
        { id: 'evening', createdAt: '2026-11-01T01:30:00.000Z' },
        // 00:00 of 2026-11-01 in Sao Paulo
        { id: 'midnight', createdAt: '2026-11-01T03:00:00.000Z' },
      ];

      expect(
        idsOf(transfers, { field: 'createdAt', exactlyDate: '2026-10-31' }),
      ).toEqual(['evening']);
      expect(
        idsOf(transfers, { field: 'createdAt', exactlyDate: '2026-11-01' }),
      ).toEqual(['midnight']);
      expect(
        idsOf(transfers, {
          field: 'createdAt',
          initialDate: '2026-10-01',
          finalDate: '2026-10-31',
        }),
      ).toEqual(['evening']);
    });

    it('[C1] keeps the initial day and leaves out the evening before it in Sao Paulo', () => {
      const transfers = [
        // 09:00 of 2026-10-01 in Sao Paulo
        { id: 'morning', createdAt: '2026-10-01T12:00:00.000Z' },
        // 23:00 of 2026-09-30 in Sao Paulo
        { id: 'eve', createdAt: '2026-10-01T02:00:00.000Z' },
      ];

      expect(
        idsOf(transfers, { field: 'createdAt', initialDate: '2026-10-01' }),
      ).toEqual(['morning']);
    });

    it('keeps a civil date as it is and leaves out a null date', () => {
      const transfers = [
        { id: 'civil', transferDate: '2026-10-31' },
        { id: 'none', transferDate: null },
      ];

      expect(
        idsOf(transfers, { field: 'transferDate', exactlyDate: '2026-10-31' }),
      ).toEqual(['civil']);
    });

    it('[C3] leaves out an invalid instant without throwing and keeps the other items', () => {
      const transfers = [
        { id: 'short', createdAt: 'not-a-date' },
        { id: 'valid', createdAt: '2026-10-15T12:00:00.000Z' },
        { id: 'long', createdAt: 'not-a-valid-instant' },
      ];

      expect(
        idsOf(transfers, { field: 'createdAt', initialDate: '2026-10-01' }),
      ).toEqual(['valid']);
    });
  });

  it.each([
    ['amount', SortOrder.ASC, ['b', 'd', 'a', 'c', 'e']],
    ['amount', SortOrder.DESC, ['e', 'a', 'c', 'd', 'b']],
    ['direction', SortOrder.ASC, ['a', 'c', 'e', 'b', 'd']],
    ['occurredAt', SortOrder.ASC, ['a', 'b', 'd', 'e', 'c']],
  ])(
    'orders by %s %s, keeping ties in input order and null last',
    (field, direction, ids) => {
      const result = applyListParams(items, {
        ordering: { [field]: direction },
      });
      expect(result.map((item) => item.id)).toEqual(ids);
    },
  );
});
