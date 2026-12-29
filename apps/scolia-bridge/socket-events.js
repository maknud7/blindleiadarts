// EventEmitter does not await async listeners. Catch every rejected handler
// so one failed durable spool write cannot crash the whole Scolia bridge.
export function bindAsyncSocketEvents(socket, handlers, onFailure) {
  for (const [phase, handler] of Object.entries(handlers)) {
    socket.on(phase, (...args) => {
      void Promise.resolve()
        .then(() => handler(...args))
        .catch((error) => {
          try {
            onFailure(phase, error);
          } catch (failureHandlerError) {
            // Never allow the recovery path to turn a handled rejection into a
            // second unhandled rejection.
            console.error("Scolia socket error recovery failed:", failureHandlerError?.name || "error");
          }
        });
    });
  }
}
