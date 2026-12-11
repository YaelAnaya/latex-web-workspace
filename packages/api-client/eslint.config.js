import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules', 'src/schema.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  { files: ['**/*.ts'], languageOptions: { ecmaVersion: 2023 } },
);
