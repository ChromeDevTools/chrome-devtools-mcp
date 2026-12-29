// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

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

  it('drops LineBreak nodes, empty string attributes, and shortens same-origin URLs in default mode', () => {
    const root: TextSnapshotNode = {
      ...createNode('1_0', 'RootWebArea', 'Home', [
        createNode('1_1', 'LineBreak', '\n'),
        {
          ...createNode('1_2', 'link', 'Books'),
          url: 'http://localhost:3000/books/1',
          valuetext: '',
        },
        {
          ...createNode('1_3', 'link', 'External'),
          url: 'https://other.example/page',
        },
      ]),
      url: 'http://localhost:3000/',
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 RootWebArea "Home" url="http://localhost:3000/"
  uid=1_2 link "Books" url="/books/1"
  uid=1_3 link "External" url="https://other.example/page"
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_0',
      role: 'RootWebArea',
      name: 'Home',
      url: 'http://localhost:3000/',
      children: [
        {id: '1_2', role: 'link', name: 'Books', url: '/books/1'},
        {
          id: '1_3',
          role: 'link',
          name: 'External',
          url: 'https://other.example/page',
        },
      ],
    });
  });

  it('keeps LineBreak nodes, empty string attributes, and full URLs in verbose mode', () => {
    const root: TextSnapshotNode = {
      ...createNode('1_0', 'RootWebArea', 'Home', [
        createNode('1_1', 'LineBreak', '\n'),
        {
          ...createNode('1_2', 'link', 'Books'),
          url: 'http://localhost:3000/books/1',
          valuetext: '',
        },
      ]),
      url: 'http://localhost:3000/',
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: true,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 RootWebArea "Home" url="http://localhost:3000/"
  uid=1_1 LineBreak "\n"
  uid=1_2 link "Books" url="http://localhost:3000/books/1" valuetext=""
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_0',
      role: 'RootWebArea',
      name: 'Home',
      url: 'http://localhost:3000/',
      children: [
        {id: '1_1', role: 'LineBreak', name: '\n'},
        {
          id: '1_2',
          role: 'link',
          name: 'Books',
          url: 'http://localhost:3000/books/1',
          valuetext: '',
        },
      ],
    });
  });

  it('keeps a LineBreak node when it is the selected element', () => {
    const root: TextSnapshotNode = createNode('1_0', 'paragraph', 'a b', [
      createNode('1_1', 'StaticText', 'a'),
      createNode('1_2', 'LineBreak', '\n'),
      createNode('1_3', 'StaticText', 'b'),
    ]);

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: true,
        selectedElementUid: '1_2',
        verbose: false,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 paragraph "a b"
  uid=1_1 "a"
  uid=1_2 LineBreak "\n" [selected in the DevTools Elements panel]
  uid=1_3 "b"
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_0',
      role: 'paragraph',
      name: 'a b',
      children: [
        {id: '1_1', role: 'StaticText', name: 'a'},
        {id: '1_2', role: 'LineBreak', name: '\n'},
        {id: '1_3', role: 'StaticText', name: 'b'},
      ],
    });
  });

  it('skips redundant StaticText children separated by LineBreak', () => {
    const root: TextSnapshotNode = createNode(
      '1_0',
      'link',
      'First line Second line',
      [
        createNode('1_1', 'StaticText', 'First line'),
        createNode('1_2', 'LineBreak', '\n'),
        createNode('1_3', 'StaticText', 'Second line'),
      ],
    );

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 link "First line Second line"\n`,
    );
  });

  it('scopes URL shortening to each RootWebArea origin', () => {
    const root: TextSnapshotNode = {
      ...createNode('1_0', 'RootWebArea', 'Main', [
        {
          ...createNode('1_1', 'link', 'Main Link'),
          url: 'https://a.example/home',
        },
        {
          ...createNode('1_2', 'RootWebArea', 'Embedded', [
            {
              ...createNode('1_3', 'link', 'Top Origin'),
              url: 'https://a.example/home',
            },
            {
              ...createNode('1_4', 'link', 'Iframe Same Origin'),
              url: 'https://b.example/details',
            },
          ]),
          url: 'https://b.example/embed',
        },
      ]),
      url: 'https://a.example/',
    };

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 RootWebArea "Main" url="https://a.example/"
  uid=1_1 link "Main Link" url="/home"
  uid=1_2 RootWebArea "Embedded" url="https://b.example/embed"
    uid=1_3 link "Top Origin" url="https://a.example/home"
    uid=1_4 link "Iframe Same Origin" url="/details"
`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_0',
      role: 'RootWebArea',
      name: 'Main',
      url: 'https://a.example/',
      children: [
        {id: '1_1', role: 'link', name: 'Main Link', url: '/home'},
        {
          id: '1_2',
          role: 'RootWebArea',
          name: 'Embedded',
          url: 'https://b.example/embed',
          children: [
            {
              id: '1_3',
              role: 'link',
              name: 'Top Origin',
              url: 'https://a.example/home',
            },
            {
              id: '1_4',
              role: 'link',
              name: 'Iframe Same Origin',
              url: '/details',
            },
          ],
        },
      ],
    });
  });

  it('does not shorten URLs when root is not a RootWebArea', () => {
    const root: TextSnapshotNode = createNode('1_0', 'navigation', 'Nav', [
      {
        ...createNode('1_1', 'link', 'Home'),
        url: 'https://a.example/home',
      },
    ]);

    const formatter = new SnapshotFormatter(
      new TextSnapshot({
        root,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      formatter.toString(),
      `uid=1_0 navigation "Nav"
  uid=1_1 link "Home" url="https://a.example/home"
`,
    );
  });

  it('keeps a LineBreak root node, omits empty url, and preserves double-slash URLs', () => {
    const lineBreakRoot = createNode('1_0', 'LineBreak', '\n');
    const lineBreakFormatter = new SnapshotFormatter(
      new TextSnapshot({
        root: lineBreakRoot,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      lineBreakFormatter.toString(),
      'uid=1_0 LineBreak "\n"\n',
    );
    assert.deepStrictEqual(lineBreakFormatter.toJSON(), {
      id: '1_0',
      role: 'LineBreak',
      name: '\n',
    });

    const urlRoot: TextSnapshotNode = {
      ...createNode('1_0', 'RootWebArea', 'Main', [
        {...createNode('1_1', 'link', 'Empty'), url: ''},
        {
          ...createNode('1_2', 'link', 'Double Slash'),
          url: 'https://a.example//other.example/path',
        },
      ]),
      url: 'https://a.example/',
    };
    const urlFormatter = new SnapshotFormatter(
      new TextSnapshot({
        root: urlRoot,
        idToNode: new Map(),
        snapshotId: '1',
        hasSelectedElement: false,
        verbose: false,
      }),
    );
    assert.strictEqual(
      urlFormatter.toString(),
      `uid=1_0 RootWebArea "Main" url="https://a.example/"
  uid=1_1 link "Empty"
  uid=1_2 link "Double Slash" url="https://a.example//other.example/path"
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

  it('compacts long data url attributes in text and JSON output', () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(5000);
    const compacted = 'data:image/png;base64,<3750B>';
    const node = {...createNode('1_1', 'image', 'logo'), url};

    const formatter = new SnapshotFormatter({root: node} as TextSnapshot);
    assert.strictEqual(
      formatter.toString(),
      `uid=1_1 image "logo" url="${compacted}"\n`,
    );
    assert.deepStrictEqual(formatter.toJSON(), {
      id: '1_1',
      role: 'image',
      name: 'logo',
      url: compacted,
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
});
