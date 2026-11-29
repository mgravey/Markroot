/// <reference lib="webworker" />

// Background tabs throttle page timers to about once a minute; dedicated worker timers keep running, so the agent
// channel still answers while the person works in another window.
let timer: ReturnType<typeof setInterval> | undefined;

self.addEventListener('message', (event: MessageEvent<number>) => {
  if (timer !== undefined) clearInterval(timer);
  timer = event.data > 0 ? setInterval(() => self.postMessage('tick'), event.data) : undefined;
});
