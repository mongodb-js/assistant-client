import { describe, expect, it } from "vitest";
import type { InputItem } from "@mongodb-js/assistant-protocol";
import { createInputLedger } from "./inputLedger.js";

const TOO_MANY_ITEMS_RE = /more than 50 input items/;

const userMessage = (content: string): InputItem => ({
  role: "user",
  content,
});
const call = (callId: string): InputItem => ({
  type: "function_call",
  call_id: callId,
  name: "tool",
  arguments: "{}",
});
const output = (callId: string, value: string): InputItem => ({
  type: "function_call_output",
  call_id: callId,
  output: value,
});

describe("createInputLedger", () => {
  it("owes a stored call once the server keeps its response", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);

    expect(ledger.beginRound([userMessage("Again")]).input).toEqual([
      output("c1", "cancelled"),
      userMessage("Again"),
    ]);
  });

  it("owes a stored call when the client stops reading a response the server keeps", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.abandon({ isSaved: true });

    expect(ledger.beginRound([userMessage("Again")]).input).toEqual([
      output("c1", "cancelled"),
      userMessage("Again"),
    ]);
  });

  it("forgets calls from a stored response the server failed and still owes the outputs it carried", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);
    ledger.fulfil("c1", output("c1", "done"));
    const failed = ledger.beginRound([]);
    failed.sawCall("c2", output("c2", "cancelled"));
    failed.abandon({ isSaved: false });

    expect(ledger.beginRound([userMessage("Again")]).input).toEqual([
      output("c1", "done"),
      userMessage("Again"),
    ]);
  });

  it("exports a streaming stored round as the server will keep it", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);
    ledger.fulfil("c1", output("c1", "done"));
    const streaming = ledger.beginRound([]);
    streaming.sawCall("c2", output("c2", "cancelled"));

    expect(streaming.exportKept().owed).toEqual([
      ["c2", { fallback: output("c2", "cancelled") }],
    ]);
    expect(ledger.exportState().owed).toEqual([
      [
        "c1",
        { fallback: output("c1", "cancelled"), output: output("c1", "done") },
      ],
    ]);
  });

  it("keeps a turn-scoped output out of exports and later turns", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);
    ledger.fulfil("c1", output("c1", "secret"), { isTurnScoped: true });

    expect(ledger.exportState().owed).toEqual([
      ["c1", { fallback: output("c1", "cancelled") }],
    ]);
    ledger.endTurn();
    expect(ledger.beginRound([userMessage("Again")]).input).toEqual([
      output("c1", "cancelled"),
      userMessage("Again"),
    ]);
  });

  it("withholds a sent turn-scoped output from later stateless turns", () => {
    const ledger = createInputLedger({ store: false });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([call("c1")]);
    ledger.fulfil("c1", output("c1", "secret"), { isTurnScoped: true });
    const continuation = ledger.beginRound([]);
    continuation.commit([]);

    expect(JSON.stringify(ledger.exportState())).not.toContain("secret");
    expect(ledger.beginRound([]).input).toContainEqual(output("c1", "secret"));
    ledger.endTurn();
    expect(JSON.stringify(ledger.beginRound([]).input)).not.toContain("secret");
  });

  it("replays only committed rounds when stateless", () => {
    const ledger = createInputLedger({ store: false });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([call("c1")]);
    ledger.fulfil("c1", output("c1", "done"));
    const failed = ledger.beginRound([]);
    failed.sawCall("c2", output("c2", "cancelled"));
    failed.abandon({ isSaved: true });

    expect(ledger.beginRound([userMessage("Next")]).input).toEqual([
      userMessage("Hi"),
      call("c1"),
      output("c1", "done"),
      userMessage("Next"),
    ]);
  });

  it("rewinds stateless history to a checkpoint", () => {
    const ledger = createInputLedger({ store: false });
    ledger.beginRound([userMessage("One")]).commit([]);
    const checkpoint = ledger.exportState();
    ledger.beginRound([userMessage("Two")]).commit([]);

    ledger.rewind(checkpoint);

    expect(ledger.beginRound([userMessage("Two again")]).input).toEqual([
      userMessage("One"),
      userMessage("Two again"),
    ]);
  });

  it("restores exported state", () => {
    const ledger = createInputLedger({ store: true });
    const round = ledger.beginRound([userMessage("Hi")]);
    round.sawCall("c1", output("c1", "cancelled"));
    round.commit([]);
    ledger.fulfil("c1", output("c1", "done"));

    const restored = createInputLedger({
      store: true,
      initialState: JSON.parse(JSON.stringify(ledger.exportState())),
    });

    expect(restored.beginRound([userMessage("Next")]).input).toEqual([
      output("c1", "done"),
      userMessage("Next"),
    ]);
  });

  it("ignores an output that arrives while its fallback is being sent", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);
    const second = ledger.beginRound([userMessage("Next")]);

    expect(ledger.fulfil("c1", output("c1", "late"))).toBe(false);

    expect(second.input).toEqual([
      output("c1", "cancelled"),
      userMessage("Next"),
    ]);
  });

  it("ignores a late output for a call that was already answered", () => {
    const ledger = createInputLedger({ store: true });
    const first = ledger.beginRound([userMessage("Hi")]);
    first.sawCall("c1", output("c1", "cancelled"));
    first.commit([]);
    ledger.beginRound([userMessage("Next")]).commit([]);

    expect(ledger.fulfil("c1", output("c1", "late"))).toBe(false);

    expect(ledger.beginRound([userMessage("Again")]).input).toEqual([
      userMessage("Again"),
    ]);
  });

  it("keeps the latest context when stateless history is truncated", () => {
    const ledger = createInputLedger({ store: false });
    const context: InputItem = { role: "developer", content: "On page A" };
    ledger.beginRound([context, userMessage("Turn 0")]).commit([]);
    for (let turn = 1; turn < 60; turn++) {
      ledger.beginRound([userMessage(`Turn ${turn}`)]).commit([]);
    }

    const { input } = ledger.beginRound([userMessage("Latest")]);

    expect(input).toHaveLength(50);
    expect(input[0]).toEqual(context);
    expect(input.at(-1)).toEqual(userMessage("Latest"));
    expect(input[1]).toEqual(userMessage("Turn 12"));
  });

  it("bounds the committed stateless history", () => {
    const ledger = createInputLedger({ store: false });
    const context: InputItem = { role: "developer", content: "On page A" };
    ledger.beginRound([context, userMessage("Turn 0")]).commit([]);
    for (let turn = 1; turn < 60; turn++) {
      ledger.beginRound([userMessage(`Turn ${turn}`)]).commit([]);
    }

    const { history } = ledger.exportState();

    expect(history).toHaveLength(50);
    expect(history[0]).toEqual(context);
    expect(history.at(-1)).toEqual(userMessage("Turn 59"));
  });

  it("keeps only the newest context when several were sent", () => {
    const ledger = createInputLedger({ store: false });
    ledger
      .beginRound([{ role: "developer", content: "Old" }, userMessage("0")])
      .commit([]);
    ledger
      .beginRound([{ role: "developer", content: "New" }, userMessage("1")])
      .commit([]);
    for (let turn = 2; turn < 60; turn++) {
      ledger.beginRound([userMessage(`${turn}`)]).commit([]);
    }

    const { input } = ledger.beginRound([userMessage("Latest")]);

    expect(
      input.filter((item) => "role" in item && item.role === "developer")
    ).toEqual([{ role: "developer", content: "New" }]);
  });

  it("starts a stateless window after an output whose call it drops", () => {
    const ledger = createInputLedger({ store: false });
    const round = ledger.beginRound([userMessage("Find it")]);
    round.sawCall("c0", output("c0", "cancelled"));
    round.commit([call("c0")]);
    ledger.fulfil("c0", output("c0", "found"));
    const replies = Array.from(
      { length: 49 },
      (_, index): InputItem => ({ role: "assistant", content: `${index}` })
    );
    ledger.beginRound([]).commit(replies);

    const { input } = ledger.beginRound([]);

    expect(input).toEqual(replies);
  });

  it("explains when a stateless turn cannot fit in one request", () => {
    const ledger = createInputLedger({ store: false });
    const callIds = Array.from({ length: 26 }, (_, index) => `c${index}`);
    const round = ledger.beginRound([userMessage("Run them all")]);
    callIds.forEach((callId) => round.sawCall(callId, output(callId, "x")));
    round.commit(callIds.map(call));

    let error: unknown;
    try {
      ledger.beginRound([]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: "input-item-limit",
      message: expect.stringMatching(TOO_MANY_ITEMS_RE),
    });
  });

  it("still accepts an output after a stateless round fails to fit", () => {
    const ledger = createInputLedger({ store: false });
    const callIds = Array.from({ length: 26 }, (_, index) => `c${index}`);
    const round = ledger.beginRound([userMessage("Run them all")]);
    callIds.forEach((callId) => round.sawCall(callId, output(callId, "x")));
    round.commit(callIds.map(call));
    expect(() => ledger.beginRound([])).toThrow(TOO_MANY_ITEMS_RE);

    expect(ledger.fulfil("c0", output("c0", "late"))).toBe(true);
  });
});
