import type { Middleware, MiddlewareContext } from './types.js';

/**
 * Executes a list of middlewares sequentially before invoking the terminal handler.
 */
export async function runMiddlewarePipeline(
  middlewares: readonly Middleware[],
  ctx: MiddlewareContext,
  terminal: () => Promise<void>,
): Promise<void> {
  let index = -1;

  const dispatch = async (nextIndex: number): Promise<void> => {
    if (nextIndex <= index) {
      throw new Error('Middleware called next() multiple times');
    }
    index = nextIndex;

    if (nextIndex >= middlewares.length) {
      await terminal();
      return;
    }

    const middleware = middlewares[nextIndex];
    if (!middleware) {
      await terminal();
      return;
    }

    await middleware(ctx, () => dispatch(nextIndex + 1));
  };

  await dispatch(0);
}
