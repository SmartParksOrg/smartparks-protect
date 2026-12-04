/** Run one request per id, a few at a time, and count the ones that failed. */
export async function saveEach(
  ids: string[],
  request: (id: string) => Promise<unknown>,
): Promise<number> {
  let refused = 0;
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift())
        await request(id).catch(() => {
          refused += 1;
        });
    }),
  );
  return refused;
}
