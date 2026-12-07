import type { Request } from 'express';
import { IsString } from 'class-validator';
import {
  ArrayMaxSize,
  IsNumber,
  IsOptional,
  Type,
  ValidateNested,
} from '@/packages/clients/class-validator';
import {
  assertValid,
  booleanOrUndefined,
  DROP_UNKNOWN,
  numberOrUndefined,
  userIdFrom,
} from './request-input';
import {
  UnauthorizedError,
  ValidationError,
} from '@/shared/kernel/errors/domain.error';
import { errorCatalog } from '@/shared/kernel/errors/error-catalog';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

class SampleSchema {
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'O nome',
    }),
  })
  name!: string;
}

class SampleItemSchema {
  @IsString({ message: 'O nome deve ser um texto.' })
  name!: string;

  @IsNumber({}, { message: 'O valor deve ser um número.' })
  value!: number;
}

class SampleParentSchema {
  @IsString({ message: 'O nome deve ser um texto.' })
  name!: string;

  @IsOptional()
  @ArrayMaxSize(1, { message: 'Os itens passam de 1.' })
  @ValidateNested({ each: true })
  @Type(() => SampleItemSchema)
  items?: SampleItemSchema[];

  @ValidateNested()
  @Type(() => SampleItemSchema)
  child?: SampleItemSchema;
}

describe('[BK2-15] request-input helpers', () => {
  it('numberOrUndefined treats empty, null and NaN as absent', () => {
    expect(numberOrUndefined('')).toBeUndefined();
    expect(numberOrUndefined(null)).toBeUndefined();
    expect(numberOrUndefined('abc')).toBeUndefined();
    expect(numberOrUndefined('12')).toBe(12);
  });

  it('booleanOrUndefined only accepts the literal strings', () => {
    expect(booleanOrUndefined('true')).toBe(true);
    expect(booleanOrUndefined('false')).toBe(false);
    expect(booleanOrUndefined('1')).toBeUndefined();
  });

  it('userIdFrom throws INVALID_TOKEN without a verified session', () => {
    expect(() => userIdFrom({} as Request)).toThrow(
      expect.objectContaining({ code: ErrorCode.INVALID_TOKEN }),
    );
    const emptyUserId = { user_auth: { userId: '' } } as Request;
    expect(() => userIdFrom(emptyUserId)).toThrow(UnauthorizedError);
    expect(() => userIdFrom(emptyUserId)).toThrow(
      expect.objectContaining({ code: ErrorCode.INVALID_TOKEN }),
    );
    expect(userIdFrom({ user_auth: { userId: 'u1' } } as Request)).toBe('u1');
  });

  it('assertValid rejects unknown fields by default and carries the PT-BR details', async () => {
    await expect(
      assertValid(SampleSchema, { name: 1, extra: true }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      params: {
        details:
          errorCatalog[ErrorCode.PROPERTY_SHOULD_NOT_EXIST]({
            attribute: 'extra',
          }) +
          '; ' +
          errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
            attribute: 'O nome',
          }),
      },
    });
  });

  it('assertValid rejects an unknown field when every known field is valid', async () => {
    const validation = assertValid(SampleSchema, { name: 'ok', extra: true });
    await expect(validation).rejects.toBeInstanceOf(ValidationError);
    await expect(validation).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('assertValid drops unknown fields only when DROP_UNKNOWN is passed', async () => {
    await expect(
      assertValid(SampleSchema, { name: 'ok', extra: true }, DROP_UNKNOWN),
    ).resolves.toBeUndefined();
  });
});

describe('assertValid with nested errors', () => {
  it.each<[string, unknown, string]>([
    [
      '[DAT-01] joins two wrong fields of the same list item with a semicolon',
      { name: 'ok', items: [{ name: 1, value: 'x' }] },
      'O nome deve ser um texto.; O valor deve ser um número.',
    ],
    [
      '[DAT-01] carries the wrong field of a nested object',
      { name: 'ok', child: { name: 'a', value: 'x' } },
      'O valor deve ser um número.',
    ],
    [
      '[DAT-01] puts the root error before the item error',
      { name: 1, items: [{ name: 'a', value: 'x' }] },
      'O nome deve ser um texto.; O valor deve ser um número.',
    ],
    [
      '[DAT-01] names an unknown field of a list item by its path from the root',
      { name: 'ok', items: [{ name: 'a', value: 1, foo: true }] },
      'property items.0.foo should not exist',
    ],
    [
      '[DAT-01] puts the own messages of an error before those of its children',
      {
        name: 'ok',
        items: [
          { name: 'a', value: 1 },
          { name: 'b', value: 'x' },
        ],
      },
      'Os itens passam de 1.; O valor deve ser um número.',
    ],
  ])('%s', async (_title, input, details) => {
    await expect(assertValid(SampleParentSchema, input)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      params: { details },
    });
  });
});
