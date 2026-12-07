/**
 * Minimal types for react-test-renderer (installed with jest-expo), covering
 * only the API used by the unit tests. Avoids adding a new dependency for
 * @types/react-test-renderer.
 */
declare module 'react-test-renderer' {
  import type { ReactElement } from 'react';

  export interface ReactTestInstance {
    type: unknown;
    props: Record<string, any>;
    children: (ReactTestInstance | string)[];
    find(predicate: (node: ReactTestInstance) => boolean): ReactTestInstance;
    findAll(
      predicate: (node: ReactTestInstance) => boolean
    ): ReactTestInstance[];
    findAllByType(type: unknown): ReactTestInstance[];
  }

  export interface ReactTestRenderer {
    root: ReactTestInstance;
    unmount(): void;
    update(element: ReactElement): void;
  }

  export function create(element: ReactElement): ReactTestRenderer;
  export function act(callback: () => Promise<unknown>): Promise<void>;
  export function act(callback: () => void): void;

  const renderer: { create: typeof create; act: typeof act };
  export default renderer;
}
