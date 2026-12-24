/**
 * Turns the SDK's two views of a reply, stream deltas and then the finished
 * text blocks, into one stream where each piece of text appears once.
 *
 * Message ids are not used: some providers omit or reuse them. A finished block
 * is matched to the oldest streamed block still waiting for its finished copy.
 *
 * When a stream breaks midway the SDK asks again, and what was already sent
 * cannot be taken back. The new text is compared with it: a repeated beginning
 * is skipped, anything else starts a new paragraph.
 */
export class ReplyText {
  /** Streamed blocks whose finished copy has not arrived. */
  private blocks: string[] = [];
  private open = false;
  /** Text already sent by a broken attempt, which the retry may repeat. */
  private sent = "";
  /** The retry's text so far, held while it only repeats `sent`. */
  private held = "";

  constructor(private readonly write: (text: string, partial: boolean) => void) {}

  messageStart(): void {
    this.retryAfter(this.blocks.join(""));
  }

  blockStart(): void {
    this.open = false;
  }

  delta(text: string): void {
    if (!this.open) {
      this.blocks.push("");
      this.open = true;
    }
    this.blocks[this.blocks.length - 1] += text;
    this.push(text, true);
  }

  /** A finished text block. */
  finished(text: string): void {
    // The SDK leaves blank blocks out of the finished message.
    while (this.blocks.length > 0 && !this.blocks[0].trim() && text.trim()) this.blocks.shift();
    const streamed = this.blocks.shift();
    if (this.blocks.length === 0) this.open = false;
    if (streamed === undefined) {
      this.push(text, false);
    } else if (streamed.trim() !== text.trim()) {
      // The stream broke and this is the whole reply, fetched again.
      this.retryAfter(streamed);
      this.push(text, false);
    }
    this.settled();
  }

  /** The message went through: nothing sent before it will be repeated. */
  settled(): void {
    this.sent = "";
    this.held = "";
  }

  private retryAfter(attempt: string): void {
    // An attempt that only repeated part of `sent` showed nothing new.
    if (attempt.trim() && !this.sent.startsWith(attempt)) this.sent = attempt;
    this.blocks = [];
    this.open = false;
    this.held = "";
  }

  private push(text: string, partial: boolean): void {
    if (!this.sent) {
      this.write(text, partial);
      return;
    }
    this.held += text;
    if (this.sent.startsWith(this.held)) return;
    const rest = this.held.startsWith(this.sent) ? this.held.slice(this.sent.length) : `\n\n${this.held}`;
    this.settled();
    this.write(rest, partial);
  }
}
