// Copyright 2025 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

type CSSInJS = string & {_tag: 'CSS-in-JS'};
declare module '*.css.js' {
  const styles: CSSInJS;
  export default styles;
}

declare module '*.skill.js' {
  interface Skill {
    name:
      | 'styling'
      | 'network'
      | 'performance'
      | 'storage'
      | 'sources'
      | 'lighthouse';
    description: string;
    allowedTools: string[];
    instructions: string;
  }
  const skill: Skill;
  export {skill};
  export default skill;
}
