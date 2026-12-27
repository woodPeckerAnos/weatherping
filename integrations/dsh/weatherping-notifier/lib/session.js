/**
 * DSH 0.4 requires an AbortSignal, while 0.3 accepted the request alone.
 * Keep the legacy call shape unless the installed callable declares a signal.
 */
export async function promptSession(sessionController, request, signal) {
  if (sessionController.prompt.length >= 2) {
    return sessionController.prompt(request, signal);
  }
  return sessionController.prompt(request);
}
