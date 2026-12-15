import { expect, it } from "vitest";
import { getMessageText } from "../messages.js";
import { createMockAssistant } from "./mockAssistant.js";

it("runs a real assistant against the fake server", async () => {
  const { assistant, server, events } = createMockAssistant({
    respond: () => [{ type: "text", text: "Hello from the fake server." }],
    prepareTurn: () => ({ instructions: "Be brief." }),
  });

  await assistant.sendMessage("Hi");

  expect(getMessageText(assistant.getSnapshot().messages[1])).toBe(
    "Hello from the fake server."
  );
  expect(server.responseBodies()[0].instructions).toBe("Be brief.");
  expect(events.at(-1)?.name).toBe("Assistant Response Generated");
});
