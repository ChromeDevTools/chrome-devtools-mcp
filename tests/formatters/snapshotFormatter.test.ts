/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {SnapshotFormatter} from '../../src/formatters/SnapshotFormatter.js';
import {TextSnapshot} from '../../src/TextSnapshot.js';
import type {ElementHandle} from '../../src/third_party/browser.js';
import type {TextSnapshotNode} from '../../src/types.js';

describe('snapshotFormatter', () => {
  function createNode(
    id: string,
    role: string,
    name: string,
    children: TextSnapshotNode[] = [],
  ): TextSnapshotNode {
    return {
      id,
      role,
      name,
      children,
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };
  }

  it('omits the StaticText role in text output', () => {
    const node = createNode('1_1', 'link', 'Privacy', [
      createNode('1_2', 'StaticText', 'Privacy Policy'),
    ]);

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "Privacy"
  uid=1_2 "Privacy Policy"
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_1',
      role: 'link',
      name: 'Privacy',
      children: [{id: '1_2', role: 'StaticText', name: 'Privacy Policy'}],
    });
  });

  it('omits uid= when node id is empty', () => {
    const node = createNode('1_1', 'paragraph', 'alpha', [
      createNode('', 'InlineTextBox', 'alpha'),
    ]);

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 paragraph "alpha"
  InlineTextBox "alpha"
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_1',
      role: 'paragraph',
      name: 'alpha',
      children: [{role: 'InlineTextBox', name: 'alpha'}],
    });
  });

  it('skips the only StaticText child duplicating the parent name', () => {
    const node = createNode('1_1', 'link', 'Privacy Policy', [
      createNode('1_2', 'StaticText', 'Privacy Policy'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: false,
    } as TextSnapshot);
    assert.strictEqual(formatter.toString(), `uid=1_1 link "Privacy Policy"\n`);
  });

  it('keeps the duplicate StaticText child in verbose mode', () => {
    const node = createNode('1_1', 'link', 'Privacy Policy', [
      createNode('1_2', 'StaticText', 'Privacy Policy'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: true,
    } as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "Privacy Policy"
  uid=1_2 "Privacy Policy"
`,
    );
  });

  it('keeps the duplicate StaticText child if it has non-text siblings', () => {
    const node = createNode('1_1', 'link', 'Privacy Policy', [
      createNode('1_2', 'StaticText', 'Privacy Policy'),
      createNode('1_3', 'image', 'icon'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: false,
    } as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "Privacy Policy"
  uid=1_2 "Privacy Policy"
  uid=1_3 image "icon"
`,
    );
  });

  it('skips StaticText children whose combined text equals the parent name', () => {
    const node = createNode('1_1', 'link', 'English 7,245,000+ articles', [
      createNode('1_2', 'StaticText', 'English'),
      createNode('1_3', 'StaticText', '7,245,000+ '),
      createNode('1_4', 'StaticText', 'articles'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: false,
    } as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "English 7,245,000+ articles"\n`,
    );
  });

  it('keeps StaticText children whose combined text differs from the parent name', () => {
    const node = createNode('1_1', 'link', 'English', [
      createNode('1_2', 'StaticText', 'English'),
      createNode('1_3', 'StaticText', 'articles'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: false,
    } as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "English"
  uid=1_2 "English"
  uid=1_3 "articles"
`,
    );
  });

  it('omits redundant option attributes in text output', () => {
    const node = createNode('1_1', 'combobox', 'Language', [
      {...createNode('1_2', 'option', 'English'), value: 'English'},
      {
        ...createNode('1_3', 'option', 'Deutsch'),
        value: 'de',
        selected: true,
      },
    ]);

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 combobox "Language"
  uid=1_2 option "English"
  uid=1_3 option "Deutsch" selected value="de"
`,
    );
  });

  it('keeps long non-data url attributes in full', () => {
    const url = 'https://example.com/?q=' + 'a'.repeat(500);
    const node = {...createNode('1_1', 'link', 'Next'), url};

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 link "Next" url="${url}"\n`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_1',
      role: 'link',
      name: 'Next',
      url,
    });
  });

  it('truncates long data url attributes in text and JSON output', () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(5000);
    const truncated = url.slice(0, 255) + '... <truncated>';
    const node = {...createNode('1_1', 'image', 'logo'), url};

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 image "logo" url="${truncated}"\n`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_1',
      role: 'image',
      name: 'logo',
      url: truncated,
    });
  });

  it('formats a snapshot with value properties', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'textbox',
      name: 'textbox',
      value: 'value',
      live: 'polite',
      relevant: 'additions',
      errormessage: 'error-id',
      details: 'details-id',
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const formatted = formatter.toString();
    assert.strictEqual(
      formatted,
      `uid=1_1 textbox "textbox" details="details-id" errormessage="error-id" live="polite" relevant="additions" value="value"
  uid=1_2 statictext "text"
`,
    );
  });

  it('formats a snapshot with boolean properties', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'button',
      name: 'button',
      disabled: true,
      busy: true,
      atomic: true,
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const formatted = formatter.toString();
    assert.strictEqual(
      formatted,
      `uid=1_1 button "button" atomic busy disableable disabled
  uid=1_2 statictext "text"
`,
    );
  });

  it('formats a snapshot with checked properties', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'checkbox',
      name: 'checkbox',
      checked: true,
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const formatted = formatter.toString();
    assert.strictEqual(
      formatted,
      `uid=1_1 checkbox "checkbox" checked
  uid=1_2 statictext "text"
`,
    );
  });

  it('formats a snapshot with multiple different type attributes', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'root',
      name: 'root',
      children: [
        {
          id: '1_2',
          role: 'button',
          name: 'button',
          focused: true,
          disabled: true,
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
        {
          id: '1_3',
          role: 'textbox',
          name: 'textbox',
          value: 'value',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
        {
          id: '1_4',
          role: 'slider',
          name: 'volume',
          valuemin: 0,
          valuemax: 100,
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const formatted = formatter.toString();
    assert.strictEqual(
      formatted,
      `uid=1_1 root "root"
  uid=1_2 button "button" disableable disabled focusable focused
  uid=1_3 textbox "textbox" value="value"
  uid=1_4 slider "volume" valuemax="100" valuemin="0"
`,
    );
  });

  it('formats with DevTools data not included into a snapshot', t => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'checkbox',
      name: 'checkbox',
      checked: true,
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        snapshotId: '1',
        root: node,
        idToNode: new Map(),
        hasSelectedElement: true,
        verbose: false,
      }),
    );
    const formatted = formatter.toString();

    t.assert.snapshot(formatted);
  });

  it('does not include a note if the snapshot is already verbose', t => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'checkbox',
      name: 'checkbox',
      checked: true,
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        snapshotId: '1',
        root: node,
        idToNode: new Map(),
        hasSelectedElement: true,
        verbose: true,
      }),
    );
    const formatted = formatter.toString();

    t.assert.snapshot(formatted);
  });

  it('formats with DevTools data included into a snapshot', t => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'checkbox',
      name: 'checkbox',
      checked: true,
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        snapshotId: '1',
        root: node,
        idToNode: new Map(),
        hasSelectedElement: true,
        selectedElementUid: '1_1',
        verbose: false,
      }),
    );
    const formatted = formatter.toString();

    t.assert.snapshot(formatted);
  });

  it('formats a node with role "none" as ignored', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'none',
      name: '',
      children: [
        {
          id: '1_2',
          role: 'statictext',
          name: 'text',
          children: [],
          elementHandle: async (): Promise<ElementHandle<Element> | null> => {
            return null;
          },
        },
      ],
      elementHandle: async (): Promise<ElementHandle<Element> | null> => {
        return null;
      },
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const formatted = formatter.toString();
    assert.strictEqual(
      formatted,
      `uid=1_1 ignored
  uid=1_2 statictext "text"
`,
    );
  });

  it('toJSON returns expected structure', () => {
    const node: TextSnapshotNode = {
      id: '1_1',
      role: 'root',
      name: 'root',
      busy: true,
      live: 'polite',
      children: [
        {
          id: '1_2',
          role: 'button',
          name: 'button',
          disabled: true,
          children: [],
          elementHandle: async () => null,
        },
      ],
      elementHandle: async () => null,
    };

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    const json = formatter.toJSON();

    assert.deepStrictEqual(json, {
      id: '1_1',
      role: 'root',
      name: 'root',
      busy: true,
      live: 'polite',
      children: [
        {
          id: '1_2',
          role: 'button',
          name: 'button',
          disableable: true,
          disabled: true,
        },
      ],
    });
  });

  it('skips StaticText and LineBreak children whose combined text equals the parent name', () => {
    const node = createNode('1_1', 'link', 'Build better apps', [
      createNode('1_2', 'StaticText', 'Build'),
      createNode('1_3', 'LineBreak', '\n'),
      createNode('1_4', 'StaticText', 'better apps'),
    ]);

    const formatter = new SnapshotFormatter({
      root: node,
      verbose: false,
    } as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      'uid=1_1 link "Build better apps"\n',
    );
  });

  it('collapses long collapsed combobox option lists in non-verbose text output while preserving selected options and JSON', () => {
    const options: TextSnapshotNode[] = Array.from({length: 15}, (_, i) => ({
      ...createNode(`1_${i + 2}`, 'option', `Option ${i + 1}`),
      value: `Option ${i + 1}`,
      ...(i === 12 ? {selected: true} : {}),
    }));
    const combobox: TextSnapshotNode = {
      ...createNode('1_1', 'combobox', 'Country', options),
      expanded: false,
    };

    const formatter = new SnapshotFormatter({
      root: combobox,
      verbose: false,
    } as TextSnapshot);

    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 combobox "Country" expandable
  uid=1_2 option "Option 1"
  uid=1_3 option "Option 2"
  uid=1_4 option "Option 3"
  uid=1_5 option "Option 4"
  uid=1_14 option "Option 13" selected
  ... (10 more options; use verbose=true to list all)
`,
    );

    const json = formatter.toJSON() as {children?: unknown[]};
    assert.strictEqual(json.children?.length, 15);
  });

  it('preserves all combobox options when verbose, expanded, or at most 10 options', () => {
    const tenOptions: TextSnapshotNode[] = Array.from({length: 10}, (_, i) => ({
      ...createNode(`1_${i + 2}`, 'option', `Opt ${i + 1}`),
      value: `Opt ${i + 1}`,
    }));
    const shortCombo: TextSnapshotNode = {
      ...createNode('1_1', 'combobox', 'Status', tenOptions),
      expanded: false,
    };
    const shortOutput = new SnapshotFormatter({
      root: shortCombo,
      verbose: false,
    } as TextSnapshot).toString();
    assert.ok(!shortOutput.includes('more options'));
    assert.ok(shortOutput.includes('Opt 10'));

    const twelveOptions: TextSnapshotNode[] = Array.from(
      {length: 12},
      (_, i) => ({
        ...createNode(`1_${i + 2}`, 'option', `Opt ${i + 1}`),
        value: `Opt ${i + 1}`,
      }),
    );
    const expandedCombo: TextSnapshotNode = {
      ...createNode('1_1', 'combobox', 'Country', twelveOptions),
      expanded: true,
    };
    const expandedOutput = new SnapshotFormatter({
      root: expandedCombo,
      verbose: false,
    } as TextSnapshot).toString();
    assert.ok(!expandedOutput.includes('more options'));
    assert.ok(expandedOutput.includes('Opt 12'));

    const verboseOutput = new SnapshotFormatter({
      root: {...expandedCombo, expanded: false},
      verbose: true,
    } as TextSnapshot).toString();
    assert.ok(!verboseOutput.includes('more options'));
    assert.ok(verboseOutput.includes('Opt 12'));
  });
});
