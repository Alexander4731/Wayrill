/** Recheck after each await. A native request can outlive its React effect. */
export function effectLifetime() {
  let disposed = false;
  return {
    active: () => !disposed,
    dispose: () => {
      disposed = true;
    },
  };
}
