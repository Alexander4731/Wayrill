/** Error checks complement Prettier; visual conventions belong to shared styles. */
const shared = 'packages/ui/src/styles/{tokens,graph,tables}.css';

export default {
  extends: ['stylelint-config-recommended'],
  referenceFiles: [shared],
  overrides: [
    {
      files: ['packages/ui/src/styles/graph.css', 'aquifer/src/**/*.css'],
      referenceFiles: [shared, 'aquifer/src/styles/workspace.css'],
    },
  ],
  rules: {
    'block-no-redundant-nested-style-rules': true,
    'color-no-invalid-hex': true,
    'function-linear-gradient-no-nonstandard-direction': true,
    'function-no-unknown': true,
    'function-url-no-scheme-relative': true,
    'no-unknown-animations': true,
    'no-unknown-custom-media': true,
    'no-unknown-custom-properties': true,
    'unit-no-unknown': true,
    // Independent component subtrees legitimately use different specificity.
    'no-descending-specificity': null,
  },
};
