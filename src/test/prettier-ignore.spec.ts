import { readFileSync } from 'fs';
import { resolve } from 'path';

// Prettier 2.8.8 ships no types and @types/prettier is not installed, so the
// spec types only the three calls it makes.
type Prettier = {
  getFileInfo(
    filePath: string,
    options: { ignorePath: string },
  ): Promise<{ ignored: boolean }>;
  resolveConfig(filePath: string): Promise<Record<string, unknown> | null>;
  check(source: string, options: Record<string, unknown>): boolean;
};

const prettier = jest.requireActual<Prettier>('prettier');

const root = resolve(__dirname, '../..');
const ignorePath = resolve(root, '.prettierignore');

const ignoredByFormat = async (files: string[]) =>
  Object.fromEntries(
    await Promise.all(
      files.map(async (file) => {
        const info = await prettier.getFileInfo(resolve(root, file), {
          ignorePath,
        });
        return [file, info.ignored];
      }),
    ),
  );

describe('prettier ignore', () => {
  it('[C1] leaves the generated openapi.json and the build outputs out of the format', async () => {
    expect(
      await ignoredByFormat([
        'src/shared/http/swagger/openapi.json',
        'coverage/coverage-final.json',
        'dist/main.js',
      ]),
    ).toStrictEqual({
      'src/shared/http/swagger/openapi.json': true,
      'coverage/coverage-final.json': true,
      'dist/main.js': true,
    });
  });

  it('[C2] keeps the migration template already formatted', async () => {
    const filepath = resolve(
      root,
      '.claude/skills/be-slice-blueprint/templates/migration.md',
    );
    const config = await prettier.resolveConfig(filepath);

    expect(
      prettier.check(readFileSync(filepath, 'utf8'), { ...config, filepath }),
    ).toBe(true);
  });

  it('keeps the source code and package.json inside the format', async () => {
    expect(
      await ignoredByFormat([
        'src/shared/query/apply-list-params.ts',
        'package.json',
      ]),
    ).toStrictEqual({
      'src/shared/query/apply-list-params.ts': false,
      'package.json': false,
    });
  });
});
