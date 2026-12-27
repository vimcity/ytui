import { NoteQueueBusyError, NoteQueueNeedsResumeError } from "./noteQueue.js";

export async function retryNoteQueue<T>(operation: () => T): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (error) {
      if (
        !(error instanceof NoteQueueBusyError || error instanceof NoteQueueNeedsResumeError) ||
        attempt >= 100
      )
        throw error;
    }
    await Bun.sleep(10);
  }
}
