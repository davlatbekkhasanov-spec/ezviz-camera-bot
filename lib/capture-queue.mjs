/** EZVIZ snapshot so‘rovlari ketma-ket — parallel urinishlar 401/limmit bermasin. */

let tail = Promise.resolve();

export function runCaptureQueued(task) {
  const run = tail.then(() => task());
  tail = run.then(
    () => {},
    () => {},
  );
  return run;
}