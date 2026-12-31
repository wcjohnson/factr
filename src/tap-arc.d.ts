declare module 'tap-arc/src/tap-arc.js' {
  import type { EventEmitter } from 'node:events';

  export default function tapArc(
    input: NodeJS.ReadableStream,
    output: NodeJS.WritableStream,
    options?: {
      color?: boolean;
      showDiff?: boolean;
      verbose?: boolean;
    },
  ): EventEmitter;
}
