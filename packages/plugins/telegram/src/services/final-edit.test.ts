import { describe, it, expect, vi } from "vitest";
import { editFinal } from "./final-edit.js";

const err = (d: string) => new Error(`Telegram API error (editMessageText): ${d}`);
const sleep = () => vi.fn(async () => {});

describe("editFinal", () => {
  it("edits once when Telegram accepts it", async () => {
    const edit = vi.fn(async () => {});
    expect(await editFinal(edit, "<b>hi</b>", sleep())).toBe(true);
    expect(edit.mock.calls).toEqual([["<b>hi</b>", { parse_mode: "HTML" }]]);
  });

  it("waits as long as asked when the rate is limited, then retries", async () => {
    const edit = vi.fn().mockRejectedValueOnce(err("Too Many Requests: retry after 7")).mockResolvedValue(undefined);
    const wait = sleep();
    expect(await editFinal(edit, "hi", wait)).toBe(true);
    expect(wait).toHaveBeenCalledWith(7000);
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it("falls back to plain text when the HTML is rejected", async () => {
    const edit = vi.fn().mockRejectedValueOnce(err("Bad Request: can't parse entities")).mockResolvedValue(undefined);
    expect(await editFinal(edit, "<b>hi</b>", sleep())).toBe(true);
    expect(edit.mock.calls[1]).toEqual(["hi"]);
  });

  it("counts an unchanged message as done", async () => {
    const edit = vi.fn().mockRejectedValue(err("Bad Request: message is not modified"));
    expect(await editFinal(edit, "hi", sleep())).toBe(true);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("reports failure when no edit goes through", async () => {
    expect(await editFinal(vi.fn().mockRejectedValue(err("Bad Request: message to edit not found")), "hi", sleep())).toBe(false);
  });
});
