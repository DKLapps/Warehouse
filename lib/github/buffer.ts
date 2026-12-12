/**
 * The webhook buffer. A delivery the service wants is not written to the database when it arrives:
 * GitHub keeps every delivery with its payload and the status the service answered (for three
 * days), so that log is the buffer. The status says what became of a delivery:
 *
 * - 202: buffered, still waits in GitHub's log;
 * - 201: written at once, and the buffer was drained after it (at most once an hour);
 * - 200: ignored, or already written.
 *
 * So the database wakes for GitHub at most once an hour however busy the repositories are, and the
 * buffered deliveries reach it with the next drain: the next 201, an open page, or a tick.
 */
export const BUFFERED = 202;
export const FLUSHED = 201;
/** How often a delivery may wake the database to drain the buffer. */
export const FLUSH_EVERY_MIN = 60;

/** A buffered delivery, read back from GitHub's log. */
export interface BufferedDelivery {
  guid: string;
  event: string;
  deliveredAt: Date;
  payload: unknown;
}
