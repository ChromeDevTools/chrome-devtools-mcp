// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import type {Argv, Options, PositionalOptions} from 'yargs';

import type {ArgDef} from './cli-options.js';

/**
 * Builds the yargs command string and usage line for a CLI command.
 *
 * Optional flag args are rendered as `[--flag]` in the usage line only: as
 * part of the command string yargs parses each one as a trailing positional,
 * and a variadic positional has to be the last one. Which args are positional
 * is decided at build time by `scripts/generate-cli.ts`.
 *
 * A required positional array without `minItems > 0` is rendered as `[name..]`
 * so omitting it passes an empty array instead of failing yargs validation.
 */
export function buildCommand(
  commandName: string,
  args: Record<string, ArgDef>,
): {command: string; usage: string} {
  let command = commandName;
  let flags = '';
  for (const [name, arg] of Object.entries(args)) {
    if (!arg.positional) {
      flags += ` [--${name}]`;
    } else if (arg.type === 'array') {
      const requiresItem = arg.required && (arg.minItems ?? 0) > 0;
      command += requiresItem ? ` <${name}..>` : ` [${name}..]`;
    } else if (arg.required) {
      command += ` <${name}>`;
    } else {
      command += ` [${name}]`;
    }
  }

  return {command, usage: `$0 ${command}${flags}`};
}

/** Maps a non-array JSON Schema type to the yargs type that parses it. */
function toYargsScalarType(type: string): 'number' | 'boolean' | 'string' {
  if (type === 'integer' || type === 'number') {
    return 'number';
  }
  return type === 'boolean' ? 'boolean' : 'string';
}

function buildBaseYargsOptions(
  opt: ArgDef,
): Pick<PositionalOptions, 'describe' | 'array' | 'type' | 'choices'> {
  const options: Pick<
    PositionalOptions,
    'describe' | 'array' | 'type' | 'choices'
  > = {
    describe: opt.description,
  };
  if (opt.type === 'array') {
    options.array = true;
    if (opt.items?.type) {
      options.type = toYargsScalarType(opt.items.type);
    }
  } else {
    options.type = toYargsScalarType(opt.type);
  }
  if (opt.enum) {
    options.choices = opt.enum;
  }
  return options;
}

/**
 * Registers positional and flag definitions for a tool command on a yargs
 * builder instance.
 */
export function registerCommandArgs(
  y: Argv,
  args: Record<string, ArgDef>,
): void {
  for (const [argName, opt] of Object.entries(args)) {
    if (opt.positional) {
      const options: PositionalOptions = buildBaseYargsOptions(opt);
      if (opt.default !== undefined) {
        options.default = opt.default;
      } else if (
        opt.type === 'array' &&
        opt.required &&
        (opt.minItems ?? 0) > 0
      ) {
        // Clear yargs's implicit `default: []` on required variadic positionals
        // so `--help` does not print `[default: []]`.
        options.default = undefined;
      }
      y.positional(argName, options);
    } else {
      const options: Options = buildBaseYargsOptions(opt);
      if (opt.default !== undefined) {
        // Document the default in --help without populating argv, so the
        // daemon applies its current tool schema and config defaults.
        options.defaultDescription = JSON.stringify(opt.default);
      }
      y.option(argName, options);
    }
  }
}

/**
 * How an option takes its value. `text` is a free-form string, which can start
 * with `-`. `text-array` is an array of free-form strings, whose items can
 * start with `-`. `array` is any other array option (for example, numbers or a
 * fixed set of choices). `value` is any other single value: a number or one of
 * a fixed set of choices.
 */
export type OptionKind = 'boolean' | 'array' | 'text-array' | 'text' | 'value';

/**
 * Options that are available on every tool command and are consumed by yargs
 * rather than forwarded to the tool.
 */
export const GLOBAL_CLI_OPTIONS: ReadonlyMap<string, OptionKind> = new Map([
  ['sessionId', 'value'],
  ['outputFormat', 'value'],
  ['rpcTimeout', 'value'],
  ['help', 'boolean'],
  ['version', 'boolean'],
]);

/**
 * Describes what a CLI command accepts, as needed by `shieldLiteralArgs`.
 */
export interface CommandArgSpec {
  /** Known option names (camelCase and aliases) and how they take values. */
  options: Map<string, OptionKind>;
  /** Number of positional arguments. */
  positionalCount: number;
  /** Whether the last positional is variadic. */
  variadic: boolean;
}

/**
 * Builds a `CommandArgSpec` for a tool command from its generated arg
 * definitions and the options available on every command.
 */
export function getCommandArgSpec(
  args: Record<string, ArgDef>,
  globalOptions: ReadonlyMap<string, OptionKind> = GLOBAL_CLI_OPTIONS,
): CommandArgSpec {
  const options = new Map(globalOptions);
  let positionalCount = 0;
  let variadic = false;
  for (const [name, arg] of Object.entries(args)) {
    if (arg.positional) {
      positionalCount++;
      variadic = arg.type === 'array';
    } else {
      options.set(name, toOptionKind(arg.type, arg.enum, arg.items));
    }
  }
  return {options, positionalCount, variadic};
}

export function toOptionKind(
  type: string | undefined,
  choices?: ReadonlyArray<string | number>,
  items?: ArgDef['items'],
): OptionKind {
  if (type === 'boolean') {
    return 'boolean';
  }
  if (type === 'array') {
    if (items?.type === 'string' && !items.enum) {
      return 'text-array';
    }
    return 'array';
  }
  if (type === 'string' && !choices) {
    return 'text';
  }
  return 'value';
}

const LITERAL_ARG_PREFIX = '\0literal:';
// Mirrors yargs-parser's negative number detection. A token it does not match,
// such as `-1e5` or `-5.`, is parsed by yargs as a group of short flags.
const NEGATIVE_NUMBER = /^-([0-9]+(\.[0-9]+)?|\.[0-9]+)$/;

function optionName(token: string): string {
  let name = token.replace(/^-+/, '');
  const eq = name.indexOf('=');
  if (eq !== -1) {
    name = name.slice(0, eq);
  }
  if (name.startsWith('no-')) {
    name = name.slice(3);
  }
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function findCommandIndex(argv: readonly string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('-')) {
      return i;
    }
    if (!token.startsWith('--')) {
      return -1;
    }
    const kind = GLOBAL_CLI_OPTIONS.get(optionName(token));
    if (kind === undefined) {
      return -1;
    }
    if (token.includes('=') || token.startsWith('--no-')) {
      continue;
    }
    if (kind === 'boolean') {
      if (/^(true|false)$/.test(argv[i + 1] ?? '')) {
        i++;
      }
    } else if (
      i + 1 < argv.length &&
      (!argv[i + 1].startsWith('-') || NEGATIVE_NUMBER.test(argv[i + 1]))
    ) {
      i++;
    }
  }
  return -1;
}

/**
 * Shields values that yargs cannot carry through its parsing.
 *
 * yargs-parser treats a token starting with `-` (other than a negative number)
 * that follows an option as the next flag, replacing the option value with
 * `''`. yargs re-parses command positionals as `--name value` pairs, so they
 * are affected in the same way. It also never fills positionals from the
 * tokens after `--`. See
 * https://github.com/yargs/yargs/issues/1312 and
 * https://github.com/yargs/yargs/issues/1821.
 *
 * Shielded tokens are replaced by opaque placeholders that `restore` maps back
 * to the original values. Shielding only applies once the command token
 * (following any leading global options) resolves to a `CommandArgSpec`;
 * otherwise `argv` is returned unchanged. After a command spec is resolved, a
 * token is shielded when:
 *
 * - it is a lone `-`, which can never be an option;
 * - it follows the first `--`, which is dropped so the tokens populate
 *   positionals;
 * - it starts with `-`, is not a known option of the command, and the command
 *   still has an unfilled positional. Known options and their values are
 *   skipped the way yargs consumes them, so a dash-prefixed value such as
 *   `--flag` in a positional slot is passed through as text, while an unknown
 *   flag after all positionals are filled is still rejected by yargs;
 * - it starts with `-`, is neither `--` nor a known option of the command, and
 *   follows an option that takes free-form text (as in
 *   `--geolocation -33.86,151.2`) or appears among the values of an option
 *   that takes an array of free-form text (as in
 *   `--computed-properties --brandTone color --accent`). After an option that
 *   takes a number, a fixed set of choices, or an array of such values, such a
 *   token is left to yargs, which rejects it.
 *
 * `getSpec` resolves the spec of a command by name and returns `undefined`
 * for tokens that are not a tool command.
 */
export function shieldLiteralArgs(
  argv: readonly string[],
  getSpec: (commandName: string) => CommandArgSpec | undefined,
): {
  argv: string[];
  restore: (value: unknown) => unknown;
} {
  const commandIndex = findCommandIndex(argv);
  const spec = commandIndex === -1 ? undefined : getSpec(argv[commandIndex]);
  if (!spec) {
    return {argv: [...argv], restore: value => value};
  }

  const literals = new Map<string, string>();
  const result = argv.slice(0, commandIndex + 1);
  const shield = (token: string): void => {
    const placeholder = `${LITERAL_ARG_PREFIX}${literals.size}`;
    literals.set(placeholder, token);
    result.push(placeholder);
  };

  let filled = 0;
  let afterDoubleDash = false;
  const isLiteralOptionValue = (token: string): boolean => {
    return (
      token.startsWith('-') &&
      token !== '--' &&
      !NEGATIVE_NUMBER.test(token) &&
      spec.options.get(optionName(token)) === undefined
    );
  };
  for (let i = commandIndex + 1; i < argv.length; i++) {
    const token = argv[i];
    if (afterDoubleDash) {
      shield(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (token === '-') {
      shield(token);
      filled++;
      continue;
    }
    if (!token.startsWith('-') || NEGATIVE_NUMBER.test(token)) {
      result.push(token);
      filled++;
      continue;
    }

    const kind = spec.options.get(optionName(token));
    if (kind !== undefined) {
      result.push(token);

      // For single flags (e.g. `--page-size=5`), `=` already includes the value,
      // so skip to the next token. For array flags (e.g. `--computed-properties=a --b`),
      // yargs keeps reading the next words into the array, so enter the loop below.
      if (token.includes('=') && kind !== 'array' && kind !== 'text-array') {
        continue;
      }
      if (kind === 'boolean') {
        if (/^(true|false)$/.test(argv[i + 1] ?? '')) {
          result.push(argv[++i]);
        }
      } else if (kind === 'array' || kind === 'text-array') {
        while (i + 1 < argv.length) {
          const next = argv[i + 1];
          if (!next.startsWith('-') || NEGATIVE_NUMBER.test(next)) {
            result.push(argv[++i]);
          } else if (kind === 'text-array' && isLiteralOptionValue(next)) {
            shield(argv[++i]);
          } else {
            break;
          }
        }
      } else if (i + 1 < argv.length) {
        const value = argv[++i];
        if (kind === 'text' && isLiteralOptionValue(value)) {
          shield(value);
        } else {
          result.push(value);
        }
      }
      continue;
    }

    const hasUnfilledPositional =
      filled < spec.positionalCount ||
      (spec.variadic && spec.positionalCount > 0);
    if (hasUnfilledPositional) {
      shield(token);
      filled++;
    } else {
      result.push(token);
    }
  }

  const restore = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return literals.get(value) ?? value;
    }
    if (Array.isArray(value)) {
      return value.map(restore);
    }
    return value;
  };

  return {argv: result, restore};
}
