import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', '.playwright-cli/**', '*.config.js', '*.config.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  firebaseRulesPlugin.configs['flat/recommended'],
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // Izolace vrstvy src/data: nesmí znát OpenCascade.js, Three.js ani ostatní vrstvy
    files: ['src/data/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*', 'opencascade.js', 'opencascade.js/*'],
              message: 'Vrstva src/data nesmí importovat Three.js ani OpenCascade.js.',
            },
            {
              group: ['../kernel/*', '../render/*', '../app/*', '../extensions/*'],
              message: 'Vrstva src/data nesmí záviset na vyšších vrstvách aplikace.',
            },
          ],
        },
      ],
    },
  },
  {
    // Izolace vrstvy src/render: zná jen Three.js a čisté přenosové typy sítí
    files: ['src/render/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['opencascade.js', 'opencascade.js/*'],
              message: 'Vrstva src/render nesmí volat OpenCascade.js.',
            },
            {
              group: ['../data/*', '../app/*', '../extensions/*'],
              message: 'Vrstva src/render nesmí znát parametrický model ani řídicí vrstvu.',
            },
          ],
        },
      ],
    },
  },
  {
    // Izolace vrstvy src/extensions: nesmí obcházet kernel ani sahat do Three.js
    files: ['src/extensions/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*', 'opencascade.js', 'opencascade.js/*'],
              message: 'Vrstva src/extensions nesmí přímo importovat Three.js ani OpenCascade.js.',
            },
            {
              group: ['../render/*', '../app/*'],
              message: 'Vrstva src/extensions nesmí záviset na src/render ani src/app.',
            },
          ],
        },
      ],
    },
  },
  {
    // Vrstva src/app nesmí volat OpenCascade.js mimo src/kernel
    files: ['src/app/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['opencascade.js', 'opencascade.js/*'],
              message: 'OpenCascade.js smí být importováno výhradně uvnitř src/kernel.',
            },
          ],
        },
      ],
    },
  },
);
