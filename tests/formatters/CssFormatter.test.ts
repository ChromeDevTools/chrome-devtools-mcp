// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {
  type ContainerQuery,
  CssFormatter,
  type ResolvedContainerDetails,
  type UidResolver,
} from '../../src/formatters/CssFormatter.js';
import {DevTools} from '../../src/third_party/browser.js';
import {
  createMockCSSAtRule,
  createMockCSSInlineStyle,
  createMockCSSMatchedStyles,
  createMockCSSProperty,
  createMockCSSStyleDeclaration,
  createMockDOMNode,
  createMockCSSStyleRule,
  createMockCSSPositionTryRule,
  createMockCSSRegisteredProperty,
  createMockCSSFunctionRule,
  createMockCSSKeyframesRule,
} from '../mocks.js';

describe('CssFormatter', () => {
  function formatterTest(
    label: string,
    setup: (t: it.TestContext) => CssFormatter | Promise<CssFormatter>,
  ) {
    it(label + ' toString', async t => {
      const formatter = await setup(t);
      t.assert.snapshot(formatter.toString());
    });
    it(label + ' toJSON', async t => {
      const formatter = await setup(t);
      t.assert.snapshot(JSON.stringify(formatter.toJSON(), null, 2));
    });
  }

  formatterTest(
    'formats element label with id, class, and uid and no styles',
    () => {
      const matchedStyles = createMockCSSMatchedStyles({node: 'div#main'});
      return new CssFormatter({matchedStyles}, {uid: '1_1'});
    },
  );

  formatterTest(
    'formats inline styles with active and overloaded properties',
    () => {
      const prop1 = createMockCSSProperty('color', 'red');
      const prop2 = createMockCSSProperty('font-size', '14px', {
        important: true,
      });

      const matchedStyles = createMockCSSMatchedStyles({
        nodeStyles: [createMockCSSInlineStyle([prop1, prop2])],
        propertyStates: new Map([[prop1, 'Overloaded']]),
      });

      return new CssFormatter({matchedStyles}, {uid: '1_2'});
    },
  );

  formatterTest('formats transition, animation, and attributes styles', () => {
    const transitionStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('opacity', '1')],
      {type: DevTools.CSSStyleDeclaration.Type.Transition},
    );
    const animationStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('transform', 'scale(1.2)')],
      {
        type: DevTools.CSSStyleDeclaration.Type.Animation,
        animationName: 'pulse',
      },
    );
    const tableNode = createMockDOMNode({selector: 'table#data'});
    const attributesStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('border', '1px')],
      {type: DevTools.CSSStyleDeclaration.Type.Attributes},
    );

    const matchedStyles = createMockCSSMatchedStyles({
      node: tableNode,
      nodeStyles: [transitionStyle, animationStyle, attributesStyle],
      nodeForStyleMap: new Map([[attributesStyle, tableNode]]),
    });

    return new CssFormatter({matchedStyles}, {uid: 'table-1'});
  });

  describe('rule subsets', () => {
    function createMatchedStylesForRuleSubsets() {
      return createMockCSSMatchedStyles({
        nodeStyles: [
          createMockCSSStyleDeclaration(
            [createMockCSSProperty('color', 'red')],
            {
              rule: createMockCSSStyleRule('.rule-1', {
                sourceURL: 'app.css',
                lineNumber: 10,
              }),
            },
          ),
          createMockCSSStyleDeclaration(
            [createMockCSSProperty('color', 'blue')],
            {
              rule: createMockCSSStyleRule('.rule-2', {
                sourceURL: 'app.css',
                lineNumber: 20,
              }),
            },
          ),
          createMockCSSStyleDeclaration(
            [createMockCSSProperty('color', 'green')],
            {
              rule: createMockCSSStyleRule('.rule-3', {
                sourceURL: 'app.css',
                lineNumber: 30,
              }),
            },
          ),
        ],
      });
    }

    formatterTest('matched rules all 3 rules', () => {
      return new CssFormatter(
        {matchedStyles: createMatchedStylesForRuleSubsets()},
        {
          uid: 'btn-1',
        },
      );
    });

    formatterTest('matched rules subset - last rule', () => {
      const matchedStyles = createMatchedStylesForRuleSubsets();
      const fullFormatter = new CssFormatter({matchedStyles}, {uid: 'btn-1'});
      return new CssFormatter(
        {matchedStyles},
        {uid: 'btn-1'},
        fullFormatter.rules.slice(2, 3),
      );
    });
  });

  formatterTest('formats data: and blob: stylesheet URLs correctly', () => {
    const matchedStyles = createMockCSSMatchedStyles({
      nodeStyles: [
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('color', 'blue')],
          {
            rule: createMockCSSStyleRule('.data-rule', {
              sourceURL: 'data:text/css;base64,LmRhdGEte30=',
            }),
          },
        ),
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('color', 'green')],
          {
            rule: createMockCSSStyleRule('.blob-rule', {
              sourceURL: 'blob:http://example.com/1234-5678-90ab',
            }),
          },
        ),
      ],
    });

    return new CssFormatter({matchedStyles}, {uid: 'data-elem'});
  });

  formatterTest('formats mixed inline and matched rules', () => {
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'button#btn-id',
      nodeStyles: [
        createMockCSSInlineStyle([createMockCSSProperty('color', 'red')]),
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('font-size', '16px')],
          {
            rule: createMockCSSStyleRule('.btn', {
              sourceURL: 'style.css',
              lineNumber: 5,
            }),
          },
        ),
      ],
    });

    return new CssFormatter({matchedStyles}, {uid: '1_1'});
  });

  formatterTest('formats nested CSS rules with nesting ancestors', () => {
    const matchedStyles = createMockCSSMatchedStyles({
      nodeStyles: [
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('color', 'blue')],
          {
            rule: createMockCSSStyleRule('& .child', {
              sourceURL: 'styles.css',
              lineNumber: 15,
              columnNumber: 2,
              nestingSelectors: ['.card'],
            }),
          },
        ),
      ],
    });
    return new CssFormatter({matchedStyles}, {uid: 'elem-child'});
  });

  formatterTest(
    'formats constructed stylesheets with and without sourceURL pragma',
    () => {
      const matchedStyles = createMockCSSMatchedStyles({
        nodeStyles: [
          createMockCSSStyleDeclaration(
            [createMockCSSProperty('color', 'purple')],
            {
              rule: createMockCSSStyleRule('.constructed-btn', {
                isConstructed: true,
              }),
            },
          ),
          createMockCSSStyleDeclaration(
            [createMockCSSProperty('color', 'orange')],
            {
              rule: createMockCSSStyleRule('.themed-btn', {
                sourceURL: 'theme.css',
                lineNumber: 10,
                columnNumber: 5,
                isConstructed: true,
              }),
            },
          ),
        ],
      });
      return new CssFormatter({matchedStyles}, {uid: 'elem-constructed'});
    },
  );

  formatterTest('formats injected stylesheet rules', () => {
    const matchedStyles = createMockCSSMatchedStyles({
      nodeStyles: [
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('display', 'none')],
          {
            rule: createMockCSSStyleRule('.extension-override', {
              origin: 'injected',
            }),
          },
        ),
      ],
    });
    return new CssFormatter({matchedStyles}, {uid: 'elem-injected'});
  });

  formatterTest('formats inspector stylesheet rules', () => {
    const matchedStyles = createMockCSSMatchedStyles({
      nodeStyles: [
        createMockCSSStyleDeclaration(
          [createMockCSSProperty('outline', '2px solid red')],
          {
            rule: createMockCSSStyleRule('#interactive-test', {
              sourceURL: 'inspector-stylesheet',
              origin: 'inspector',
            }),
          },
        ),
      ],
    });
    return new CssFormatter({matchedStyles}, {uid: 'elem-inspector'});
  });

  formatterTest('formats @navigation ancestor rule', () => {
    const rule = createMockCSSStyleRule('.nav-link', {
      navigations: [{text: 'same-document'}],
    });
    const style = createMockCSSStyleDeclaration(
      [createMockCSSProperty('color', 'navy')],
      {rule},
    );
    const matchedStyles = createMockCSSMatchedStyles({nodeStyles: [style]});

    return new CssFormatter({matchedStyles}, {uid: 'elem-nav'});
  });

  formatterTest('resolves container queries with node uid', async () => {
    const containerNode = createMockDOMNode({
      selector: 'aside#sidebar',
      backendNodeId: 42,
    });
    const query = {
      text: '(min-width: 300px)',
      name: 'sidebar-cq',
      getContainerForNode: async () => ({
        containerNode,
        getContainerSizeDetails: async () => ({
          queryAxis: 'inline-size',
          width: '350px',
        }),
      }),
    };
    const rule = createMockCSSStyleRule('.widget', {
      containerQueries: [query],
    });
    const style = createMockCSSStyleDeclaration(
      [createMockCSSProperty('padding', '10px')],
      {rule},
    );
    const matchedStyles = createMockCSSMatchedStyles({nodeStyles: [style]});

    const containerDetails = new Map<
      ContainerQuery,
      ResolvedContainerDetails
    >();
    containerDetails.set(query as unknown as ContainerQuery, {
      container: {
        uid: `uid-42`,
        selector: 'aside#sidebar',
      },
    });

    return new CssFormatter(
      {matchedStyles},
      {
        uid: 'elem-widget',
        containerDetails,
      },
    );
  });

  formatterTest('maps invalid and disabled property statuses', () => {
    const validProp = createMockCSSProperty('color', 'red');
    const invalidProp = createMockCSSProperty('background', 'invalid-val', {
      parsedOk: false,
    });
    const disabledProp = createMockCSSProperty('opacity', '0.5', {
      disabled: true,
    });

    const style = createMockCSSInlineStyle([
      validProp,
      invalidProp,
      disabledProp,
    ]);
    const matchedStyles = createMockCSSMatchedStyles({nodeStyles: [style]});

    return new CssFormatter({matchedStyles}, {uid: 'elem-diag'});
  });

  formatterTest(
    'formats @layer, @media, @supports, and @starting-style ancestor rules',
    () => {
      const rule = createMockCSSStyleRule('.test-btn', {
        layers: [{text: 'base'}],
        media: [{text: '(min-width: 500px)'}],
        supports: [{text: '(display: flex)'}],
        startingStyles: [{}],
      });
      const style = createMockCSSStyleDeclaration(
        [createMockCSSProperty('display', 'flex')],
        {rule},
      );
      const matchedStyles = createMockCSSMatchedStyles({nodeStyles: [style]});
      return new CssFormatter({matchedStyles}, {uid: 'btn-1'});
    },
  );

  formatterTest('formats @scope ancestor rule', () => {
    const rule = createMockCSSStyleRule('.scoped-item', {
      scopes: [{text: '(:root)'}],
    });
    const style = createMockCSSStyleDeclaration(
      [createMockCSSProperty('color', 'blue')],
      {rule},
    );
    const matchedStyles = createMockCSSMatchedStyles({nodeStyles: [style]});
    return new CssFormatter({matchedStyles}, {uid: 'item-1'});
  });

  formatterTest(
    'formats inherited styles from ancestors and ignores non-inheritable ones',
    () => {
      const inhStyle = createMockCSSStyleDeclaration(
        [
          createMockCSSProperty('color', 'black'),
          createMockCSSProperty('margin', '20px'),
          createMockCSSProperty('--custom-var', '10px'),
        ],
        {rule: createMockCSSStyleRule('.parent-style')},
      );

      const matchedStyles = createMockCSSMatchedStyles({
        inheritedStyles: [inhStyle],
        parentNode: 'section#parent-sec',
      });

      return new CssFormatter({matchedStyles}, {uid: 'child-1'});
    },
  );

  formatterTest(
    'formats inherited transition and animation styles with parent node',
    () => {
      const inhTransition = createMockCSSStyleDeclaration(
        [createMockCSSProperty('color', 'purple')],
        {type: DevTools.CSSStyleDeclaration.Type.Transition},
      );
      const inhAnimation = createMockCSSStyleDeclaration(
        [createMockCSSProperty('color', 'orange')],
        {
          type: DevTools.CSSStyleDeclaration.Type.Animation,
          animationName: 'pulse',
        },
      );

      const matchedStyles = createMockCSSMatchedStyles({
        inheritedStyles: [inhTransition, inhAnimation],
        parentNode: 'div#wrapper',
      });

      return new CssFormatter({matchedStyles}, {uid: 'child-elem'});
    },
  );

  formatterTest(
    'formats pseudo-elements with rules and inline pseudo styles',
    () => {
      const pseudoRule = createMockCSSStyleRule('button.btn::before', {
        sourceURL: 'styles.css',
        lineNumber: 20,
        columnNumber: 4,
        selectors: [{text: 'button.btn::before'}, {text: 'a.link::before'}],
        nestingSelectors: ['.btn-group'],
      });
      const beforeStyle = createMockCSSStyleDeclaration(
        [
          createMockCSSProperty('content', '"→"'),
          createMockCSSProperty('color', 'blue'),
        ],
        {rule: pseudoRule},
      );
      const afterStyle = createMockCSSStyleDeclaration([
        createMockCSSProperty('content', '"*"'),
      ]);
      const matchedStyles = createMockCSSMatchedStyles({
        pseudoStyles: new Map([
          [DevTools.Protocol.DOM.PseudoType.Before, [beforeStyle]],
          [DevTools.Protocol.DOM.PseudoType.After, [afterStyle]],
        ]),
        matchingSelectorsMap: new Map([[pseudoRule, [0]]]),
      });
      return new CssFormatter({matchedStyles}, {uid: 'btn-pseudo'});
    },
  );

  formatterTest(
    'formats inherited pseudo-elements with ancestor node and resolves uid',
    () => {
      const selectionRule = createMockCSSStyleRule('div.container::selection', {
        sourceURL: 'theme.css',
        lineNumber: 5,
        columnNumber: 1,
      });
      const inheritedSelectionStyle = createMockCSSStyleDeclaration(
        [
          createMockCSSProperty('color', 'white'),
          createMockCSSProperty('background-color', 'navy'),
          createMockCSSProperty('--selection-var', 'red'),
        ],
        {rule: selectionRule},
      );

      const inheritedHighlightStyle = createMockCSSStyleDeclaration([
        createMockCSSProperty('color', 'yellow'),
        createMockCSSProperty('--highlight-color', 'gold'),
      ]);

      const inheritedMarkerStyle = createMockCSSStyleDeclaration([
        createMockCSSProperty('color', 'green'),
        createMockCSSProperty('padding', '5px'),
      ]);

      const directMarkerStyle = createMockCSSStyleDeclaration([
        createMockCSSProperty('content', '"•"'),
      ]);

      const parentNode = createMockDOMNode({
        selector: 'div.container',
        backendNodeId: 10,
      });
      const matchedStyles = createMockCSSMatchedStyles({
        node: createMockDOMNode({selector: 'p.paragraph', backendNodeId: 1}),
        parentNode,
        inheritedStyles: [
          inheritedSelectionStyle,
          inheritedHighlightStyle,
          inheritedMarkerStyle,
        ],
        pseudoStyles: new Map([
          [
            DevTools.Protocol.DOM.PseudoType.Selection,
            [inheritedSelectionStyle],
          ],
          [
            DevTools.Protocol.DOM.PseudoType.Marker,
            [directMarkerStyle, inheritedMarkerStyle],
          ],
        ]),
        customHighlights: new Map([['search', [inheritedHighlightStyle]]]),
      });

      const resolveUid: UidResolver = (backendId: number) =>
        backendId === 10 ? 'cont-10' : undefined;

      return new CssFormatter(
        {matchedStyles},
        {
          uid: 'para-1',
          resolveUid,
        },
      );
    },
  );

  formatterTest('formats @font-palette-values at-rule with name', () => {
    const atRule = createMockCSSAtRule('font-palette-values', {
      name: '--my-palette',
      properties: [
        createMockCSSProperty('font-family', 'Bixa'),
        createMockCSSProperty('base-palette', '3'),
      ],
      sourceURL: 'https://example.com/fonts.css',
      range: {startLine: 10, startColumn: 0, endLine: 14, endColumn: 1},
    });
    const matchedStyles = createMockCSSMatchedStyles({atRules: [atRule]});
    return new CssFormatter({matchedStyles}, {uid: 'elem-at-1'});
  });

  formatterTest('formats @font-face at-rule without name', () => {
    const atRule = createMockCSSAtRule('font-face', {
      properties: [
        createMockCSSProperty('font-family', 'Open Sans'),
        createMockCSSProperty('src', 'url(font.woff2)'),
      ],
    });
    const matchedStyles = createMockCSSMatchedStyles({atRules: [atRule]});
    return new CssFormatter({matchedStyles}, {uid: 'elem-at-2'});
  });

  formatterTest('formats at-rule when present in atRules', () => {
    const atRule = createMockCSSAtRule('counter-style', {
      name: 'thumbs',
      properties: [createMockCSSProperty('system', 'cyclic')],
    });
    const matchedStyles = createMockCSSMatchedStyles({
      atRules: [atRule],
    });
    return new CssFormatter({matchedStyles}, {uid: 'elem-at-4'});
  });

  formatterTest('formats active and inactive @position-try rules', () => {
    const posActive = createMockCSSPositionTryRule('--bottom', {
      active: true,
      properties: [createMockCSSProperty('top', 'anchor(bottom)')],
      sourceURL: 'anchor.css',
      range: {startLine: 20, startColumn: 0, endLine: 22, endColumn: 1},
    });
    const posInactive = createMockCSSPositionTryRule('--top', {
      active: false,
      properties: [createMockCSSProperty('bottom', 'anchor(top)')],
      sourceURL: 'anchor.css',
      range: {startLine: 25, startColumn: 0, endLine: 27, endColumn: 1},
    });
    const matchedStyles = createMockCSSMatchedStyles({
      positionTryRules: [posActive, posInactive],
    });

    return new CssFormatter({matchedStyles}, {uid: 'elem-pos'});
  });

  formatterTest(
    'formats @property rules defined in stylesheets and programmatically',
    () => {
      const propStylesheet = createMockCSSRegisteredProperty('--brand-color', {
        syntax: '"<color>"',
        inherits: false,
        initialValue: '#1a73e8',
        sourceURL: 'theme.css',
        range: {startLine: 10, startColumn: 0, endLine: 14, endColumn: 1},
      });
      const propProgrammatic = createMockCSSRegisteredProperty(
        '--runtime-var',
        {
          syntax: '"<length>"',
          inherits: true,
          initialValue: '10px',
          isProgrammatic: true,
        },
      );
      const matchedStyles = createMockCSSMatchedStyles({
        registeredProperties: [propStylesheet, propProgrammatic],
      });

      return new CssFormatter({matchedStyles}, {uid: 'elem-prop'});
    },
  );

  formatterTest(
    'formats @function custom function rule with parameters and declarations',
    () => {
      const funcRule = createMockCSSFunctionRule('--double(--x)', {
        functionName: '--double',
        properties: [createMockCSSProperty('result', 'calc(var(--x) * 2)')],
        sourceURL: 'math.css',
        range: {startLine: 4, startColumn: 0, endLine: 6, endColumn: 1},
      });
      const matchedStyles = createMockCSSMatchedStyles({
        functionRules: [funcRule],
        cssVariables: {'--x': '10px'},
      });

      return new CssFormatter({matchedStyles}, {uid: 'elem-func'});
    },
  );

  formatterTest(
    'formats @keyframes rule with multiple steps and source location',
    () => {
      const keyframesRule = createMockCSSKeyframesRule('slideIn', [
        {
          key: 'from',
          properties: [createMockCSSProperty('opacity', '0')],
          sourceURL: 'animations.css',
          range: {startLine: 10, startColumn: 2, endLine: 12, endColumn: 3},
        },
        {
          key: 'to',
          properties: [createMockCSSProperty('opacity', '1')],
          sourceURL: 'animations.css',
          range: {startLine: 13, startColumn: 2, endLine: 15, endColumn: 3},
        },
      ]);
      const matchedStyles = createMockCSSMatchedStyles({
        keyframes: [keyframesRule],
      });

      return new CssFormatter({matchedStyles}, {uid: 'elem-kf'});
    },
  );

  formatterTest('resolves var() values inline', () => {
    const style = createMockCSSInlineStyle([
      createMockCSSProperty('color', 'var(--brand)'),
      createMockCSSProperty('padding', 'calc(var(--gap) * 2)'),
      createMockCSSProperty('margin', 'var(--missing, 12px)'),
      createMockCSSProperty('background-color', 'var(--accent) !important', {
        important: true,
      }),
      createMockCSSProperty('content', 'var(--note)'),
    ]);
    const matchedStyles = createMockCSSMatchedStyles({
      nodeStyles: [style],
      cssVariables: {
        '--brand': '#ff0000',
        '--gap': '8px',
        '--accent': '#00ff88',
        '--note': '"a */ b"',
      },
    });

    return new CssFormatter({matchedStyles}, {uid: 'elem-var'});
  });

  formatterTest(
    'omits resolved value when var() is unresolved, disabled, or absent',
    () => {
      const style = createMockCSSInlineStyle([
        createMockCSSProperty('color', 'var(--undefined)'),
        createMockCSSProperty('padding', 'var(--gap) var(--undefined)'),
        createMockCSSProperty('border-width', 'var(--gap)', {disabled: true}),
        createMockCSSProperty('background', 'red /* brand */'),
      ]);
      const matchedStyles = createMockCSSMatchedStyles({
        nodeStyles: [style],
        cssVariables: {'--gap': '8px'},
      });

      return new CssFormatter({matchedStyles}, {uid: 'elem-var-omitted'});
    },
  );

  formatterTest('formats computed styles alongside matched rules', () => {
    const style = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('color', 'red'),
        createMockCSSProperty('padding', '8px'),
        createMockCSSProperty('user-select', 'none'),
      ],
      {rule: createMockCSSStyleRule('.box', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.box',
      nodeStyles: [style],
    });
    const computedStyles = new Map([
      ['color', 'rgb(255, 0, 0)'],
      ['display', 'block'],
      ['height', '40px'],
      ['padding-top', '8px'],
      ['padding-right', '8px'],
      ['padding-bottom', '8px'],
      ['padding-left', '8px'],
      ['position', 'static'],
      ['user-select', 'none'],
      ['-webkit-user-select', 'none'],
      ['width', '120px'],
      ['--brand', '#ff0000'],
    ]);

    return new CssFormatter(
      {matchedStyles, computedStyles},
      {uid: 'elem-computed'},
    );
  });

  formatterTest(
    'includes requested computedProperties and expands shorthands',
    () => {
      const matchedStyles = createMockCSSMatchedStyles({node: 'div#card'});
      const computedStyles = new Map([
        ['display', 'flex'],
        ['height', '100px'],
        ['overflow-x', 'hidden'],
        ['overflow-y', 'auto'],
        ['position', 'static'],
        ['width', '200px'],
        ['z-index', 'auto'],
        ['--brand', '#00aaff'],
      ]);

      return new CssFormatter(
        {matchedStyles, computedStyles},
        {
          uid: 'elem-computed-extra',
          computedProperties: ['position', 'overflow', '--brand'],
        },
      );
    },
  );

  it('marks shorthand as partially overloaded only when its own longhand is overloaded', () => {
    const overriddenEarlierLonghand = createMockCSSProperty(
      'margin-top',
      '1px',
    );
    const activeLonghandTop = createMockCSSProperty('margin-top', '10px');
    const activeLonghandRight = createMockCSSProperty('margin-right', '10px');
    const activeShorthand = createMockCSSProperty('margin', '10px');
    activeShorthand.getLonghandProperties.returns([
      activeLonghandTop,
      activeLonghandRight,
    ]);

    const partialLonghandTop = createMockCSSProperty('padding-top', '5px');
    const partialLonghandRight = createMockCSSProperty('padding-right', '5px');
    const partialShorthand = createMockCSSProperty('padding', '5px');
    partialShorthand.getLonghandProperties.returns([
      partialLonghandTop,
      partialLonghandRight,
    ]);

    const style = createMockCSSStyleDeclaration(
      [overriddenEarlierLonghand, activeShorthand, partialShorthand],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [style],
      propertyStates: new Map([
        [overriddenEarlierLonghand, 'Overloaded'],
        [partialLonghandTop, 'Overloaded'],
      ]),
    });

    const output = new CssFormatter({matchedStyles}, {uid: '1_1'}).toString();
    assert.ok(
      output.includes('    margin: 10px;\n'),
      `Expected active shorthand not to be marked partially overloaded, got:\n${output}`,
    );
    assert.ok(
      output.includes('[partially overloaded: padding-top] padding: 5px;'),
      `Expected partially overridden shorthand to be marked, got:\n${output}`,
    );
  });

  it('omits empty non-custom declarations while keeping empty custom properties', () => {
    const emptyOnlyStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('background', '   ')],
      {rule: createMockCSSStyleRule('.empty-only', {sourceURL: 'app.css'})},
    );
    const mixedStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('margin', ''),
        createMockCSSProperty('--tw-ring-inset', '   '),
        createMockCSSProperty('color', 'red'),
      ],
      {rule: createMockCSSStyleRule('.mixed', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.box',
      nodeStyles: [emptyOnlyStyle, mixedStyle],
    });

    const output = new CssFormatter({matchedStyles}, {uid: '1_1'}).toString();
    assert.ok(
      !output.includes('.empty-only'),
      `Expected empty-only rule to be omitted, got:\n${output}`,
    );
    assert.ok(
      output.includes('.mixed') &&
        output.includes('color: red;') &&
        output.includes('--tw-ring-inset:') &&
        !output.includes('margin:'),
      `Expected mixed rule to keep custom properties and non-empty declarations only, got:\n${output}`,
    );
  });

  it('omits user-agent rules by default and includes them when includeUserAgentStyles is true', () => {
    const uaStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('display', 'block')],
      {rule: createMockCSSStyleRule('div', {origin: 'user-agent'})},
    );
    const authorStyle = createMockCSSStyleDeclaration(
      [createMockCSSProperty('color', 'blue')],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [authorStyle, uaStyle],
    });

    const defaultOutput = new CssFormatter(
      {matchedStyles},
      {uid: '1_1'},
    ).toString();
    assert.ok(defaultOutput.includes('color: blue;'));
    assert.ok(!defaultOutput.includes('user agent stylesheet'));

    const withUaOutput = new CssFormatter(
      {matchedStyles},
      {uid: '1_1', includeUserAgentStyles: true},
    ).toString();
    assert.ok(withUaOutput.includes('user agent stylesheet'));
    assert.ok(withUaOutput.includes('display: block;'));
  });

  it('omits unreferenced inherited custom properties while keeping transitive and direct refs', () => {
    const targetStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('color', 'var(--fg)'),
        createMockCSSProperty('--local', 'var(--direct-from-var)'),
      ],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const inheritedStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('--fg', 'var(--base)'),
        createMockCSSProperty('--base', '#111'),
        createMockCSSProperty('--direct-from-var', '#222'),
        createMockCSSProperty('--unused', '#999'),
        createMockCSSProperty('background', 'var(--ancestor-only)'),
        createMockCSSProperty('--ancestor-only', '#333'),
      ],
      {rule: createMockCSSStyleRule(':root', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [targetStyle],
      inheritedStyles: [inheritedStyle],
      parentNode: 'html',
    });

    const defaultOutput = new CssFormatter(
      {matchedStyles},
      {uid: '1_1'},
    ).toString();
    assert.ok(defaultOutput.includes('--fg: var(--base);'));
    assert.ok(defaultOutput.includes('--base: #111;'));
    assert.ok(defaultOutput.includes('--direct-from-var: #222;'));
    assert.ok(!defaultOutput.includes('--unused'));
    assert.ok(!defaultOutput.includes('--ancestor-only'));

    const withUnusedOutput = new CssFormatter(
      {matchedStyles},
      {uid: '1_1', includeUnusedCustomProperties: true},
    ).toString();
    assert.ok(withUnusedOutput.includes('--unused: #999;'));
  });

  it('filters matched and computed styles by properties including shorthands and custom properties', () => {
    const style = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('margin', '8px'),
        createMockCSSProperty('color', 'red'),
        createMockCSSProperty('--Accent', 'green'),
      ],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [style],
    });
    const computedStyles = new Map([
      ['margin-top', '8px'],
      ['color', 'rgb(255, 0, 0)'],
      ['display', 'block'],
    ]);

    const output = new CssFormatter(
      {matchedStyles, computedStyles},
      {uid: '1_1', properties: ['margin-top', '--Accent']},
    ).toString();
    assert.ok(output.includes('margin-top: 8px;'));
    assert.ok(output.includes('margin: 8px;'));
    assert.ok(output.includes('--Accent: green;'));
    assert.ok(!output.includes('color:'));
    assert.ok(!output.includes('display:'));
  });

  it('ignores var() inside strings and comments and parses commented var() arguments', () => {
    const targetStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('content', '"var(--in-string)"'),
        createMockCSSProperty(
          'color',
          '/* var(--in-comment) */ var(/* c */ --used)',
        ),
      ],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const inheritedStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('--in-string', 'red'),
        createMockCSSProperty('--in-comment', 'blue'),
        createMockCSSProperty('--used', 'green'),
      ],
      {rule: createMockCSSStyleRule(':root', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [targetStyle],
      inheritedStyles: [inheritedStyle],
      parentNode: 'html',
    });

    const output = new CssFormatter({matchedStyles}, {uid: '1_1'}).toString();
    assert.ok(output.includes('--used: green;'));
    assert.ok(!output.includes('--in-string: red;'));
    assert.ok(!output.includes('--in-comment: blue;'));
  });

  it('keeps inherited custom properties referenced from @keyframes rules', () => {
    const keyframesRule = createMockCSSKeyframesRule('fade', [
      {
        key: '100%',
        properties: [createMockCSSProperty('opacity', 'var(--fade-end)')],
      },
    ]);
    const inheritedStyle = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('--fade-end', '0.5'),
        createMockCSSProperty('--unused', '1'),
      ],
      {rule: createMockCSSStyleRule(':root', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [],
      inheritedStyles: [inheritedStyle],
      parentNode: 'html',
      keyframes: [keyframesRule],
    });

    const output = new CssFormatter({matchedStyles}, {uid: '1_1'}).toString();
    assert.ok(output.includes('--fade-end: 0.5;'));
    assert.ok(!output.includes('--unused'));
  });

  it('matches intermediate shorthands and canonical aliases in properties filter', () => {
    const style = createMockCSSStyleDeclaration(
      [
        createMockCSSProperty('border-top', '1px solid red'),
        createMockCSSProperty('overflow-wrap', 'break-word'),
        createMockCSSProperty('color', 'blue'),
      ],
      {rule: createMockCSSStyleRule('.card', {sourceURL: 'app.css'})},
    );
    const matchedStyles = createMockCSSMatchedStyles({
      node: 'div.card',
      nodeStyles: [style],
    });

    const output = new CssFormatter(
      {matchedStyles},
      {uid: '1_1', properties: ['border', 'word-wrap']},
    ).toString();
    assert.ok(output.includes('border-top: 1px solid red;'));
    assert.ok(output.includes('overflow-wrap: break-word;'));
    assert.ok(!output.includes('color:'));
  });
});
