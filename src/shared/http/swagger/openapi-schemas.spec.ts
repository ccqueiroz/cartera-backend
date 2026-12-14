import { readFileSync } from 'fs';
import { resolve } from 'path';

const srcDir = resolve(__dirname, '../../..');

type OpenApi = {
  components?: { schemas?: Record<string, { enum?: unknown }> };
};

const openapi: OpenApi = JSON.parse(
  readFileSync(resolve(__dirname, 'openapi.json'), 'utf8'),
);

// The enums are read as text: src/shared must not import src/features
// (shared-no-features in the dependency-cruiser, the ESLint restricted zone).
const typescriptEnumValues = (file: string): string[] =>
  Array.from(
    readFileSync(resolve(srcDir, file), 'utf8').matchAll(
      /[:=]\s*['"]([^'"]*)['"]/g,
    ),
    (match) => match[1],
  );

describe('[BK2-10] openapi.json component enums', () => {
  it.each([
    [
      'CategoryDescriptionEnum',
      'features/category/domain/enums/category-description.enum.ts',
    ],
    [
      'CategoryGroupEnum',
      'features/category/domain/enums/category-group.enum.ts',
    ],
    [
      'PaymentMethodDescriptionEnum',
      'features/payment-method/domain/enums/payment-method-description.enum.ts',
    ],
    [
      'PaymentStatusDescriptionEnum',
      'shared/kernel/enums/payment-status.enum.ts',
    ],
  ])('%s equals the TypeScript enum', (schemaName, enumFile) => {
    const expected = typescriptEnumValues(enumFile);

    expect(expected).not.toHaveLength(0);
    expect(openapi.components?.schemas?.[schemaName]?.enum).toEqual(expected);
  });
});

describe('[BK2-50] openapi.json nullable enum', () => {
  it('lists null in the enum of the nullable TransactionOutput period', () => {
    expect(openapi.components?.schemas?.TransactionOutput).toMatchObject({
      properties: {
        period: { nullable: true, enum: expect.arrayContaining([null]) },
      },
    });
  });
});

type ErrorResponseComponent = {
  content?: {
    'application/json'?: {
      schema?: { allOf?: { properties?: { code?: { enum?: string[] } } }[] };
    };
  };
};

const errorResponses = (
  openapi as {
    components?: { responses?: Record<string, ErrorResponseComponent> };
  }
).components?.responses;

describe('[JCE-11] openapi.json future movement date error', () => {
  it.each([
    'TransactionSettleBadRequest',
    'TransactionCreateBadRequest',
    'TransactionInstallmentBadRequest',
  ])(
    '[JCE-11] %s lists MOVEMENT_DATE_IN_FUTURE in the code enum',
    (responseName) => {
      const codes = errorResponses?.[responseName]?.content?.[
        'application/json'
      ]?.schema?.allOf?.find((part) => part.properties?.code?.enum)?.properties
        ?.code?.enum;

      expect(codes).toContain('MOVEMENT_DATE_IN_FUTURE');
    },
  );
});
