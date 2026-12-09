/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';

export function zodTransform<Input, Output>(
  transform: (arg: Input) => Output,
): (arg: Input, ctx: zod.RefinementCtx) => Output {
  return (arg: Input, ctx: zod.RefinementCtx): Output => {
    try {
      return transform(arg);
    } catch (error) {
      if (error instanceof zod.ZodError) {
        for (const issue of error.issues) {
          ctx.addIssue({
            code: 'custom',
            message: issue.message,
            path: issue.path,
          });
        }
      } else {
        ctx.addIssue({
          code: 'custom',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return zod.NEVER;
    }
  };
}
