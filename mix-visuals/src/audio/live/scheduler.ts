/**
 * Places incoming audio blocks on the AudioContext clock.
 *
 * Every block has a start time on its own timeline (seconds). It plays at
 * `origin + start + delay`. A block that would start in the past is cut at the
 * front (or dropped when nothing is left), and the delay grows so the next
 * blocks are on time again. All parts of one block share one placement, so
 * they stay in sync with each other.
 */
export interface Placement {
  /** AudioContext time to start. */
  when: number
  /** Seconds to skip at the start of the block. */
  offset: number
  /** Seconds that will play. */
  duration: number
}

export class PlayoutScheduler {
  lateBlocks = 0
  lateSeconds = 0
  droppedBlocks = 0
  placed = 0

  constructor(
    public delay: number,
    private readonly maxDelay: number,
    /** Extra delay added after a late block, so one hiccup does not cause a series of cuts. */
    private readonly slack: number,
    /** Minimum time between scheduling and playing. */
    private readonly lead = 0.025,
  ) {}

  place(origin: number, start: number, duration: number, now: number): Placement | null {
    const when = origin + start + this.delay
    const earliest = now + this.lead
    if (when >= earliest) {
      this.placed++
      return { when, offset: 0, duration }
    }
    const late = earliest - when
    this.lateBlocks++
    this.lateSeconds += Math.min(late, duration)
    this.delay = Math.min(this.maxDelay, this.delay + late + this.slack)
    if (late >= duration) {
      this.droppedBlocks++
      return null
    }
    this.placed++
    return { when: earliest, offset: late, duration: duration - late }
  }
}
