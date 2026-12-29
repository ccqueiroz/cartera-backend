import { readPaginationParams } from './pagination-params';
import { ValidationError } from '@/shared/kernel/errors/domain.error';
import { errorCatalog } from '@/shared/kernel/errors/error-catalog';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { SortOrder } from '@/shared/query/page';

const billListFields = {
  ordering: ['dueDate', 'paymentDate', 'amount', 'paidAmount'],
  sort: [
    'categoryDescriptionEnum',
    'paymentMethodDescriptionEnum',
    'paymentStatus',
  ],
  searchByDate: ['dueDate', 'paymentDate'],
};

describe('[BK2-48] readPaginationParams', () => {
  it('reads page and size as numbers', () => {
    expect(
      readPaginationParams({ page: '2', size: '10' }, billListFields),
    ).toEqual({ page: 2, size: 10 });
  });

  it.each([-1, '-1'])('rejects page=%p as negative', (page) => {
    expect(() => readPaginationParams({ page }, billListFields)).toThrow(
      expect.objectContaining({
        code: ErrorCode.VALIDATION_FAILED,
        params: {
          details: errorCatalog[
            ErrorCode.ATTRIBUTE_MUST_NOT_BE_NEGATIVE_MASCULINE
          ]({ attribute: 'page' }),
        },
      }),
    );
  });

  it.each([0, '0'])('accepts page=%p', (page) => {
    expect(readPaginationParams({ page }, billListFields)).toEqual({
      page: 0,
    });
  });

  it.each([0, '0', -1, '-1'])('rejects size=%p as below one', (size) => {
    expect(() => readPaginationParams({ size }, billListFields)).toThrow(
      expect.objectContaining({
        code: ErrorCode.VALIDATION_FAILED,
        params: {
          details: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_GREATER_THAN_ZERO]({
            attribute: 'size',
          }),
        },
      }),
    );
  });

  it.each([1, '1'])('accepts size=%p', (size) => {
    expect(readPaginationParams({ size }, billListFields)).toEqual({
      size: 1,
    });
  });

  it('accepts absent page and size', () => {
    expect(readPaginationParams({}, billListFields)).toEqual({});
  });

  it.each([
    {
      query: { ordering: 'dueDate', direction_order: 'asc' },
      expected: { ordering: { dueDate: SortOrder.ASC } },
    },
    {
      query: { ordering: 'paidAmount', direction_order: 'desc' },
      expected: { ordering: { paidAmount: SortOrder.DESC } },
    },
    {
      query: { sort: 'paymentStatus', sort_value: 'PAID' },
      expected: { sort: { field: 'paymentStatus', value: 'PAID' } },
    },
    {
      query: { search_by_date: 'dueDate', search_by_date_value: '2026-01-15' },
      expected: {
        searchByDate: { field: 'dueDate', exactlyDate: '2026-01-15' },
      },
    },
    {
      query: {
        search_by_date: 'paymentDate',
        search_by_date_value: '2026-01-01-2026-01-31',
      },
      expected: {
        searchByDate: {
          field: 'paymentDate',
          initialDate: '2026-01-01',
          finalDate: '2026-01-31',
        },
      },
    },
  ])('reads the accepted pair $query', ({ query, expected }) => {
    expect(readPaginationParams(query, billListFields)).toEqual(expected);
  });

  it.each([
    { query: { ordering: 'name' } },
    { query: { direction_order: 'up' } },
    { query: { sort: 'amount' } },
    { query: { sort_value: 'PAID' } },
    { query: { search_by_date: 'createdAt' } },
    { query: { search_by_date_value: 'bad' } },
  ])('ignores the incomplete pair $query', ({ query }) => {
    expect(
      readPaginationParams({ page: '1', size: '5', ...query }, billListFields),
    ).toEqual({ page: 1, size: 5 });
  });

  it.each([
    {
      parameter: 'ordering',
      query: { ordering: 'name', direction_order: 'asc' },
    },
    {
      parameter: 'direction_order',
      query: { ordering: 'dueDate', direction_order: 'up' },
    },
    { parameter: 'sort', query: { sort: 'amount', sort_value: '10' } },
    {
      parameter: 'search_by_date',
      query: {
        search_by_date: 'createdAt',
        search_by_date_value: '2026-01-15',
      },
    },
    {
      parameter: 'search_by_date_value',
      query: { search_by_date: 'dueDate', search_by_date_value: '15/01/2026' },
    },
    {
      parameter: 'search_by_date_value',
      query: {
        search_by_date: 'dueDate',
        search_by_date_value: '2026-01-01_2026-01-31',
      },
    },
    {
      parameter: 'search_by_date_value',
      query: {
        search_by_date: 'dueDate',
        search_by_date_value: '2026-01-01-31/01/2026',
      },
    },
    {
      parameter: 'search_by_date_value',
      query: {
        search_by_date: 'dueDate',
        search_by_date_value: '2026-02-01-2026-01-31',
      },
    },
  ])(
    'rejects $parameter in $query with VALIDATION_FAILED',
    ({ parameter, query }) => {
      const read = () => readPaginationParams(query, billListFields);
      expect(read).toThrow(ValidationError);
      expect(read).toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_FAILED,
          params: { details: expect.stringContaining(parameter) },
        }),
      );
    },
  );

  it.each([
    {
      query: { ordering: 'name', direction_order: 'asc' },
      details: errorCatalog[ErrorCode.PARAMETER_DOES_NOT_ACCEPT_FIELD]({
        attribute: 'ordering',
        value: 'name',
      }),
    },
    {
      query: { ordering: 'dueDate', direction_order: 'up' },
      details: errorCatalog[ErrorCode.PARAMETER_MUST_BE_ASC_OR_DESC]({
        attribute: 'direction_order',
      }),
    },
    {
      query: { sort: 'amount', sort_value: '10' },
      details: errorCatalog[ErrorCode.PARAMETER_DOES_NOT_ACCEPT_FIELD]({
        attribute: 'sort',
        value: 'amount',
      }),
    },
    {
      query: {
        search_by_date: 'createdAt',
        search_by_date_value: '2026-01-15',
      },
      details: errorCatalog[ErrorCode.PARAMETER_DOES_NOT_ACCEPT_FIELD]({
        attribute: 'search_by_date',
        value: 'createdAt',
      }),
    },
    {
      query: {
        search_by_date: 'dueDate',
        search_by_date_value: '2026-02-01-2026-01-31',
      },
      details: errorCatalog[ErrorCode.PARAMETER_START_DATE_AFTER_END_DATE]({
        attribute: 'search_by_date_value',
      }),
    },
    {
      query: { search_by_date: 'dueDate', search_by_date_value: '15/01/2026' },
      details: errorCatalog[ErrorCode.PARAMETER_MUST_BE_DATE_OR_DATE_RANGE]({
        attribute: 'search_by_date_value',
      }),
    },
  ])(
    '[BK2-58] rejects $query with the details from the catalog',
    ({ query, details }) => {
      expect(() => readPaginationParams(query, billListFields)).toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_FAILED,
          params: { details },
        }),
      );
    },
  );

  it('reads the one-day range with the initial date equal to the final', () => {
    expect(
      readPaginationParams(
        {
          search_by_date: 'dueDate',
          search_by_date_value: '2026-01-15-2026-01-15',
        },
        billListFields,
      ),
    ).toEqual({
      searchByDate: {
        field: 'dueDate',
        initialDate: '2026-01-15',
        finalDate: '2026-01-15',
      },
    });
  });
});

const NOT_ON_CALENDAR = [
  '2027-02-31',
  '2026-13-01',
  '2027-02-29',
  '2027-02-31-2027-03-10',
  '2027-03-01-2027-02-30',
  '2027-2-1',
];

const NOT_A_DATE_OR_RANGE = {
  code: ErrorCode.VALIDATION_FAILED,
  params: {
    details: errorCatalog[ErrorCode.PARAMETER_MUST_BE_DATE_OR_DATE_RANGE]({
      attribute: 'search_by_date_value',
    }),
  },
};

const readSearchByDate = (value: string): unknown => {
  try {
    return readPaginationParams(
      { search_by_date: 'dueDate', search_by_date_value: value },
      billListFields,
    );
  } catch (error) {
    return error;
  }
};

describe('readPaginationParams calendar check', () => {
  it('[C4] rejects a search_by_date_value that is not on the calendar', () => {
    const rejected = NOT_ON_CALENDAR.map(readSearchByDate);
    expect(rejected).toEqual(
      NOT_ON_CALENDAR.map(() => expect.any(ValidationError)),
    );
    expect(rejected).toMatchObject(
      NOT_ON_CALENDAR.map(() => NOT_A_DATE_OR_RANGE),
    );

    expect(
      ['2028-02-29', '2028-02-29-2028-03-01', ''].map(readSearchByDate),
    ).toEqual([
      { searchByDate: { field: 'dueDate', exactlyDate: '2028-02-29' } },
      {
        searchByDate: {
          field: 'dueDate',
          initialDate: '2028-02-29',
          finalDate: '2028-03-01',
        },
      },
      {},
    ]);
  });
});
