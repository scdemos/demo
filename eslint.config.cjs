const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['helix-importer-ui/**', 'tools/!(plugins)/**', '.skills/**/*', '!.skills/**/*/', '!.skills/customer-demo/scripts/**', '**/*.min.js', '.eslintrc.js', 'eslint.config.cjs', 'plugins/**', '**/.wrangler/**'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.browser,
    },
    rules: {
      'linebreak-style': ['error', 'unix'],
      'no-param-reassign': [2, { props: false }],
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
    },
  },
  {
    files: ['.skills/customer-demo/scripts/**/*.mjs', '.skills/customer-demo/scripts/**/*.js'],
    languageOptions: { globals: globals.node },
  },
];
