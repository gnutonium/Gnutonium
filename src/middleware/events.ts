import { errMsg, ts } from "../shared";
import type { GnutellaEvent, GnutellaEventListener } from "../types";

function checkListener(listener: unknown) {
  if (typeof listener !== "function")
    throw new TypeError("Expected an event listener");
}

/** Deliver observations independently of policy decisions and protocol execution. */
export class EventBus {
  private readonly listeners = new Map<
    GnutellaEventListener,
    GnutellaEvent["type"] | undefined
  >();

  subscribe(listener: GnutellaEventListener): () => void {
    checkListener(listener);
    this.listeners.set(listener, undefined);
    return () => this.listeners.delete(listener);
  }

  on<T extends GnutellaEvent["type"]>(
    type: T,
    listener: (event: Extract<GnutellaEvent, { type: T }>) => void,
  ): () => void {
    checkListener(listener);
    const handler: GnutellaEventListener = (event) =>
      listener(event as Extract<GnutellaEvent, { type: T }>);
    this.listeners.set(handler, type);
    return () => this.listeners.delete(handler);
  }

  emit(event: GnutellaEvent): void {
    for (const [listener, type] of [...this.listeners]) {
      if (type && type !== event.type) continue;
      try {
        const result: unknown = listener(structuredClone(event));
        if (result instanceof Promise)
          void result.catch((error) => this.failed(event.type, error));
      } catch (error) {
        this.failed(event.type, error);
      }
    }
  }

  private failed(eventType: GnutellaEvent["type"], error: unknown) {
    if (eventType !== "LISTENER_ERROR")
      this.emit({
        type: "LISTENER_ERROR",
        at: ts(),
        eventType,
        message: errMsg(error),
      });
  }
}
